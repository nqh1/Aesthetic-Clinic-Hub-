import { BOOKING_RULES } from '../constants/domain.js';
import { Appointment, Clinic, ClinicService, Doctor, DoctorLeave, DoctorSchedule } from '../models/index.js';
import { badRequest, notFound } from '../utils/ApiError.js';
import { now as clockNow } from '../utils/clock.js';
import { addDays, dayBounds, dayOfWeek, minutesOfDay, monthMatrix, slotToMinutes, todayKey } from '../utils/time.js';

/**
 * Availability engine (FR-5 "time slot must be available"), computed from
 * database records only:
 *
 *   offered   = a Stitch grid start time where the whole visit fits inside one
 *               of the doctor's weekly working blocks at this clinic AND the
 *               clinic's opening hours, on a day the clinic is open and the
 *               doctor is not on leave, and not in the past;
 *   available = offered, starting more than BOOKING_RULES.minLeadMinutes after
 *               now (same day), and not overlapping any active appointment of
 *               that doctor (at any clinic);
 *   reserved  = overlaps only pending requests (held while the clinic decides);
 *   booked    = overlaps a confirmed / in-progress visit, or too soon to book.
 *
 * Unlike the frontend mock, no slots are marked as taken at random — every
 * status comes from real data. Durations come from the clinic's listing.
 */

const { slotStartTimes, minLeadMinutes, nextAvailableDays } = BOOKING_RULES;
const MINUTE = 60_000;

/** Weekly blocks, leave and busy ranges for some doctors over a range of Riyadh days. */
export async function loadDoctorCalendars({ doctorIds, clinicIds, fromKey, toKey }) {
  const range = { start: dayBounds(fromKey).start, end: dayBounds(toKey).end };
  const [schedules, leaves, appointments] = await Promise.all([
    DoctorSchedule.find({ doctorId: { $in: doctorIds }, clinicId: { $in: clinicIds } }).lean(),
    DoctorLeave.find({ doctorId: { $in: doctorIds }, startDate: { $lte: toKey }, endDate: { $gte: fromKey } }).lean(),
    // A doctor's time is shared across clinics, so busy ranges include every clinic.
    Appointment.find({ doctorId: { $in: doctorIds }, holdsSlot: true, scheduledAt: { $gte: range.start, $lt: range.end } })
      .select('doctorId scheduledAt durationMinutes status')
      .lean(),
  ]);
  return {
    blocks: (doctorId, clinicId) => schedules.find((row) => row.doctorId === doctorId && row.clinicId === clinicId)?.blocks ?? [],
    onLeave: (doctorId, dateKey) => leaves.some((leave) => leave.doctorId === doctorId && dateKey >= leave.startDate && dateKey <= leave.endDate),
    busy: (doctorId) => appointments.filter((apt) => apt.doctorId === doctorId),
  };
}

/**
 * One doctor's slots on one day: [{ slot, status }], or [] when nothing can be
 * offered that day (past date, clinic closed, doctor off or on leave).
 */
export function doctorDaySlots({ clinic, doctorId, dateKey, durationMinutes, calendar, ignoreAppointmentId = null, now = clockNow() }) {
  const today = todayKey(now);
  if (dateKey < today) return [];
  const dow = dayOfWeek(dateKey);
  const hours = clinic.openingHours;
  if (!hours || (hours.closedDays ?? []).includes(dow)) return [];
  if (calendar.onLeave(doctorId, dateKey)) return [];
  const blocks = calendar.blocks(doctorId, clinic._id).filter((block) => block.dayOfWeek === dow);
  if (blocks.length === 0) return [];

  const open = slotToMinutes(hours.open);
  const close = slotToMinutes(hours.close);
  const nowMinutes = dateKey === today ? minutesOfDay(now) : null;
  const dayStart = dayBounds(dateKey).start.getTime();
  const busy = calendar
    .busy(doctorId)
    .filter((apt) => apt._id !== ignoreAppointmentId)
    .map((apt) => {
      const start = (apt.scheduledAt.getTime() - dayStart) / MINUTE;
      return { start, end: start + apt.durationMinutes, pending: apt.status === 'pending' };
    });

  return slotStartTimes.flatMap((slot) => {
    const start = slotToMinutes(slot);
    const end = start + durationMinutes;
    const fitsBlock = blocks.some((block) => start >= slotToMinutes(block.start) && end <= slotToMinutes(block.end));
    if (!fitsBlock || start < open || end > close) return [];
    if (nowMinutes !== null && start <= nowMinutes + minLeadMinutes) return [{ slot, status: 'booked' }];
    const clashes = busy.filter((range) => start < range.end && end > range.start);
    if (clashes.length === 0) return [{ slot, status: 'available' }];
    return [{ slot, status: clashes.every((range) => range.pending) ? 'reserved' : 'booked' }];
  });
}

/**
 * Merges several doctors' slots ("Next available specialist"): a time is
 * available when any doctor is free, and carries that doctor's id.
 */
export function mergeSlots(perDoctor) {
  const bySlot = new Map();
  perDoctor.forEach(({ doctorId, slots }) => {
    slots.forEach(({ slot, status }) => {
      const current = bySlot.get(slot);
      if (!current) bySlot.set(slot, status === 'available' ? { slot, status, doctorId } : { slot, status });
      else if (status === 'available' && current.status !== 'available') bySlot.set(slot, { slot, status, doctorId });
    });
  });
  return slotStartTimes.filter((slot) => bySlot.has(slot)).map((slot) => bySlot.get(slot));
}

const dayStatus = (merged) => {
  if (merged.length === 0) return 'closed';
  return merged.some((item) => item.status === 'available') ? 'available' : 'full';
};

// ── Booking context ───────────────────────────────────────────────────────

/** Active doctors who perform this listing at its clinic (service.doctorIds is the source of truth). */
export async function eligibleDoctors(service) {
  return Doctor.find({ _id: { $in: service.doctorIds }, clinicIds: service.clinicId, status: 'active' }).lean().then((docs) =>
    // Keep the listing's order, so "any specialist" prefers the same doctor as the mock.
    service.doctorIds.map((id) => docs.find((doc) => doc._id === id)).filter(Boolean),
  );
}

/**
 * Validates a clinic / listing / doctor combination against the database
 * (never against what the browser sent) and returns the bookable doctors.
 */
export async function bookingContext({ clinicId, clinicServiceId, doctorId }) {
  const [clinic, service] = await Promise.all([Clinic.findById(clinicId).lean(), ClinicService.findById(clinicServiceId).lean()]);
  // FR-3: only verified clinics take bookings.
  if (!clinic || clinic.verificationStatus !== 'verified') throw notFound('Clinic');
  if (!service || service.clinicId !== clinic._id || service.isArchived) throw notFound('Treatment');
  if (!service.isAvailable) throw badRequest('This treatment is no longer available.', { clinicServiceId: 'This treatment is paused by the clinic.' });
  const eligible = await eligibleDoctors(service);
  if (doctorId && doctorId !== 'any') {
    const chosen = eligible.find((doc) => doc._id === doctorId);
    if (!chosen) {
      const doctor = await Doctor.findById(doctorId).select('name').lean();
      throw badRequest(`${doctor?.name ?? 'This specialist'} does not perform ${service.shortTitle ?? service.title} at this clinic. Please choose another specialist.`, {
        doctorId: 'This specialist does not perform the selected treatment.',
      });
    }
    return { clinic, service, doctors: [chosen] };
  }
  return { clinic, service, doctors: eligible };
}

async function slotsForDays({ clinic, doctors, durationMinutes, dateKeys, ignoreAppointmentId, now }) {
  if (doctors.length === 0 || dateKeys.length === 0) return new Map(dateKeys.map((key) => [key, []]));
  const calendar = await loadDoctorCalendars({ doctorIds: doctors.map((doc) => doc._id), clinicIds: [clinic._id], fromKey: dateKeys[0], toKey: dateKeys.at(-1) });
  return new Map(
    dateKeys.map((dateKey) => [
      dateKey,
      mergeSlots(doctors.map((doc) => ({ doctorId: doc._id, slots: doctorDaySlots({ clinic, doctorId: doc._id, dateKey, durationMinutes, calendar, ignoreAppointmentId, now }) }))),
    ]),
  );
}

// ── Public operations ─────────────────────────────────────────────────────

/** GET /availability — calendar month: [{ key, day, inMonth, status: 'available' | 'full' | 'closed' }]. */
export async function monthAvailability({ clinicId, clinicServiceId, doctorId, year, month }) {
  const { clinic, service, doctors } = await bookingContext({ clinicId, clinicServiceId, doctorId });
  const now = clockNow();
  const cells = monthMatrix(year, month);
  const keys = cells.filter((cell) => cell.inMonth).map((cell) => cell.key);
  const byDay = await slotsForDays({ clinic, doctors, durationMinutes: service.durationMinutes, dateKeys: keys, now });
  return cells.map((cell) => ({ ...cell, status: cell.inMonth ? dayStatus(byDay.get(cell.key)) : 'closed' }));
}

/** GET /availability/slots — one day: [{ slot, status, doctorId? }] (empty when nothing can be offered). */
export async function daySlots({ clinicId, clinicServiceId, doctorId, dateKey }) {
  const { clinic, service, doctors } = await bookingContext({ clinicId, clinicServiceId, doctorId });
  const byDay = await slotsForDays({ clinic, doctors, durationMinutes: service.durationMinutes, dateKeys: [dateKey], now: clockNow() });
  return byDay.get(dateKey);
}

/** Slots for moving an existing appointment (same doctor, clinic and duration; its own time does not block). */
export async function rescheduleSlots(appointment, dateKey) {
  const clinic = await Clinic.findById(appointment.clinicId).lean();
  if (!clinic) throw notFound('Clinic');
  const calendar = await loadDoctorCalendars({ doctorIds: [appointment.doctorId], clinicIds: [clinic._id], fromKey: dateKey, toKey: dateKey });
  return doctorDaySlots({ clinic, doctorId: appointment.doctorId, dateKey, durationMinutes: appointment.durationMinutes, calendar, ignoreAppointmentId: appointment._id });
}

/** Is this exact time bookable for this doctor right now (fresh read)? */
export async function isDoctorSlotAvailable({ clinic, doctorId, dateKey, slot, durationMinutes, ignoreAppointmentId = null }) {
  const calendar = await loadDoctorCalendars({ doctorIds: [doctorId], clinicIds: [clinic._id], fromKey: dateKey, toKey: dateKey });
  return doctorDaySlots({ clinic, doctorId, dateKey, durationMinutes, calendar, ignoreAppointmentId }).some((item) => item.slot === slot && item.status === 'available');
}

/**
 * Next bookable time per clinic within BOOKING_RULES.nextAvailableDays:
 * Map(clinicId → { dateKey, slot, dayOffset } | null). Each doctor is tried
 * with the shortest treatment they perform there, so the answer is a time a
 * patient could really book. Batched: a fixed number of queries for any
 * number of clinics.
 */
export async function nextAvailableByClinic(clinics, { doctorFilter = null } = {}) {
  const result = new Map(clinics.map((clinic) => [clinic._id, null]));
  const bookable = clinics.filter((clinic) => clinic.verificationStatus === 'verified');
  if (bookable.length === 0) return result;
  const clinicIds = bookable.map((clinic) => clinic._id);
  const [doctors, services] = await Promise.all([
    Doctor.find({ clinicIds: { $in: clinicIds }, status: 'active', ...(doctorFilter ? { _id: doctorFilter } : {}) }).select('clinicIds').lean(),
    ClinicService.find({ clinicId: { $in: clinicIds }, isAvailable: true, isArchived: false }).select('clinicId doctorIds durationMinutes').lean(),
  ]);
  if (doctors.length === 0) return result;
  const now = clockNow();
  const today = todayKey(now);
  const keys = Array.from({ length: nextAvailableDays }, (_, offset) => addDays(today, offset));
  const calendar = await loadDoctorCalendars({ doctorIds: doctors.map((doc) => doc._id), clinicIds, fromKey: keys[0], toKey: keys.at(-1) });

  for (const clinic of bookable) {
    const team = doctors
      .filter((doc) => doc.clinicIds.includes(clinic._id))
      .map((doc) => {
        const durations = services.filter((service) => service.clinicId === clinic._id && service.doctorIds.includes(doc._id)).map((service) => service.durationMinutes);
        return { doctorId: doc._id, durationMinutes: durations.length ? Math.min(...durations) : null };
      })
      .filter((member) => member.durationMinutes);
    for (let offset = 0; offset < keys.length && team.length; offset += 1) {
      const dateKey = keys[offset];
      const merged = mergeSlots(team.map((member) => ({ doctorId: member.doctorId, slots: doctorDaySlots({ clinic, doctorId: member.doctorId, dateKey, durationMinutes: member.durationMinutes, calendar, now }) })));
      const first = merged.find((item) => item.status === 'available');
      if (first) {
        result.set(clinic._id, { dateKey, slot: first.slot, dayOffset: offset });
        break;
      }
    }
  }
  return result;
}

/** A doctor's next bookable time at one clinic (doctor profile "Next available"). */
export async function nextAvailableForDoctor(doctorId, clinicId) {
  if (!clinicId) return null;
  const clinic = await Clinic.findById(clinicId).lean();
  if (!clinic) return null;
  return (await nextAvailableByClinic([clinic], { doctorFilter: doctorId })).get(clinic._id);
}
