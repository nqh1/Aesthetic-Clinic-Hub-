import { ACTIVE_APPOINTMENT_STATUSES, APPOINTMENT_TRANSITIONS, ROLES, UPCOMING_APPOINTMENT_STATUSES } from '../constants/domain.js';
import { Appointment, Clinic, ClinicService, Doctor, statusFields, User } from '../models/index.js';
import { newId } from '../models/helpers.js';
import { badRequest, conflict, forbidden, notFound, slotTaken, staleUpdate } from '../utils/ApiError.js';
import { now as clockNow } from '../utils/clock.js';
import { includedVat } from '../utils/money.js';
import { pageOf, pageWindow } from '../utils/pagination.js';
import { escapeRegExp } from '../utils/text.js';
import { addDays, dayBounds, fromScheduledAt, todayKey, toScheduledAt } from '../utils/time.js';
import { appointmentView, appointmentViews } from './appointmentViews.js';
import { bookingContext, doctorDaySlots, isDoctorSlotAvailable, loadDoctorCalendars, rescheduleSlots as engineRescheduleSlots } from './availability.service.js';
import { clinicRecipients, notify } from './notification.service.js';
import { claim, release } from './slotLock.js';

/**
 * Appointment booking (FR-5) and management (FR-6).
 *
 * Every rule is enforced here against the database, whatever the browser
 * sent: who the patient is (the session), whether the clinic is verified,
 * whether the doctor performs the treatment, whether the time is free, and the
 * price, duration and status of the booking.
 *
 * Concurrency:
 * - time ranges are claimed in the slot lock (services/slotLock.js) before an
 *   appointment is written, and released after it stops holding the time;
 * - every change is a compare-and-set on `revision`, so two people acting on
 *   one appointment at once cannot overwrite each other (the loser gets 409).
 */

const MINUTE = 60_000;
const endOf = (start, durationMinutes) => new Date(start.getTime() + durationMinutes * MINUTE);
const holdsSlot = (status) => ACTIVE_APPOINTMENT_STATUSES.includes(status);
const label = (status) => status.replace('_', ' ');

// ── Access ────────────────────────────────────────────────────────────────

/** Appointments a user may see: their own (patient), their clinic's (staff), their own visits (doctor), all (admin). */
function visibleTo(user) {
  if (user.role === ROLES.ADMIN) return {};
  if (user.role === ROLES.CLINIC) return { clinicId: user.clinicId ?? '__none__' };
  if (user.role === ROLES.DOCTOR) return { doctorId: user.doctorId ?? '__none__' };
  return { userId: user._id };
}

/** Loads an appointment the user may see. Other people's records are reported as not found (no existence leak). */
async function loadVisible(user, id) {
  const appointment = await Appointment.findOne({ _id: id, ...visibleTo(user) }).lean();
  if (!appointment) throw notFound('Appointment');
  return appointment;
}

/** Clinic staff manage their clinic's bookings; doctors manage their own visits. Admins only oversee. */
async function loadManageable(user, id) {
  if (![ROLES.CLINIC, ROLES.DOCTOR].includes(user.role)) throw forbidden('Only the clinic team can manage this appointment.');
  return loadVisible(user, id);
}

async function loadOwn(user, id) {
  if (user.role !== ROLES.PATIENT) throw forbidden('Only the patient can change this booking.');
  return loadVisible(user, id);
}

/**
 * Compare-and-set update: applies `set` only if the appointment is still at
 * the revision (and time) the caller read. Returns the updated document, or
 * throws 409 STALE_UPDATE when someone else changed it first.
 */
async function applyChange(appointment, set, { extraFilter = {} } = {}) {
  const updated = await Appointment.findOneAndUpdate(
    { _id: appointment._id, revision: appointment.revision, ...extraFilter },
    { $set: set, $inc: { revision: 1 } },
    { new: true, runValidators: true, lean: true },
  );
  if (!updated) throw staleUpdate();
  return updated;
}

// ── Notifications ─────────────────────────────────────────────────────────

const whenText = (date) => {
  const { dateKey, slot } = fromScheduledAt(date);
  const day = new Date(`${dateKey}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const [h, m] = slot.split(':').map(Number);
  return `${day} at ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

async function describe(appointment) {
  const [service, clinic, patient] = await Promise.all([
    ClinicService.findById(appointment.clinicServiceId).select('shortTitle title').lean(),
    Clinic.findById(appointment.clinicId).select('name').lean(),
    User.findById(appointment.userId).select('name').lean(),
  ]);
  return { treatment: service?.shortTitle ?? service?.title ?? 'your appointment', clinicName: clinic?.name ?? 'the clinic', patientName: patient?.name ?? 'The patient' };
}

const patientLink = (appointment) => `/patient/appointments/${appointment._id}`;

/** Notifies the patient. */
async function notifyPatient(appointment, event, title, body) {
  await notify([{ userId: appointment.userId, event, title, body, link: patientLink(appointment), appointmentId: appointment._id, revision: appointment.revision }]);
}

/** Notifies the clinic team: staff accounts and the treating doctor. */
async function notifyClinic(appointment, event, title, body, { staffTab = 'all', doctorTab = 'upcoming' } = {}) {
  const { staffIds, doctorUserId } = await clinicRecipients({ clinicId: appointment.clinicId, doctorId: appointment.doctorId });
  const base = { event, title, body, appointmentId: appointment._id, revision: appointment.revision };
  await notify([
    ...staffIds.map((userId) => ({ ...base, userId, link: `/clinic/appointments?tab=${staffTab}` })),
    { ...base, userId: doctorUserId, link: `/doctor/appointments?tab=${doctorTab}` },
  ]);
}

// ── Booking (FR-5) ────────────────────────────────────────────────────────

function assertBookableDate(dateKey) {
  if (dateKey < todayKey()) throw badRequest('Please choose a future date.', { dateKey: 'This date has passed.' });
}

/** Doctors (in preference order) for whom this exact time is free right now. */
async function freeDoctors({ clinic, doctors, dateKey, slot, durationMinutes }) {
  if (doctors.length === 0) return [];
  const calendar = await loadDoctorCalendars({ doctorIds: doctors.map((doc) => doc._id), clinicIds: [clinic._id], fromKey: dateKey, toKey: dateKey });
  return doctors.filter((doc) => doctorDaySlots({ clinic, doctorId: doc._id, dateKey, durationMinutes, calendar }).some((item) => item.slot === slot && item.status === 'available'));
}

/** A retried submission (same patient + idempotency key) returns the booking it already created. */
async function replayIfDuplicate({ patientId, idempotencyKey, clinicId, clinicServiceId, scheduledAt }) {
  const existing = await Appointment.findOne({ userId: patientId, idempotencyKey }).lean();
  if (!existing) return null;
  const same = existing.clinicId === clinicId && existing.clinicServiceId === clinicServiceId && existing.scheduledAt.getTime() === scheduledAt.getTime();
  if (!same) throw conflict('This booking request was already submitted with different details. Check My Appointments before booking again.');
  return existing;
}

/**
 * POST /appointments.
 * - Patients book for themselves; the booking starts Pending (GP1 FR-5) until
 *   the clinic accepts or declines it (FR-6).
 * - Clinic staff can book for a registered patient (phone / walk-in); the
 *   clinic is making the decision itself, so that booking starts Confirmed.
 * Returns { appointment, replayed }.
 */
export async function createAppointment(user, input) {
  let patientId;
  let source;
  if (user.role === ROLES.PATIENT) {
    patientId = user._id;
    source = 'patient';
  } else if (user.role === ROLES.CLINIC) {
    if (input.clinicId !== user.clinicId) throw forbidden('You can only book appointments at your own clinic.');
    const patient = input.userId ? await User.findOne({ _id: input.userId, role: ROLES.PATIENT, status: 'active' }).select('_id').lean() : null;
    if (!patient) throw badRequest('Choose a registered patient.', { userId: 'Choose a registered patient.' });
    patientId = patient._id;
    source = 'clinic';
  } else {
    throw forbidden('Bookings are made by patients, or by clinic staff for a patient.');
  }

  const { clinicId, clinicServiceId, dateKey, slot, idempotencyKey } = input;
  const scheduledAt = toScheduledAt(dateKey, slot);
  const replay = await replayIfDuplicate({ patientId, idempotencyKey, clinicId, clinicServiceId, scheduledAt });
  if (replay) return { appointment: await appointmentView(replay), replayed: true };

  /**
   * The time is not free. If that is because an identical submission (same
   * patient + key) just took it, return that booking; otherwise 409.
   */
  const unavailable = async () => {
    for (const delay of [0, 100, 250]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const winner = await replayIfDuplicate({ patientId, idempotencyKey, clinicId, clinicServiceId, scheduledAt });
      if (winner) return { appointment: await appointmentView(winner), replayed: true };
    }
    throw slotTaken();
  };

  assertBookableDate(dateKey);
  const { clinic, service, doctors } = await bookingContext({ clinicId, clinicServiceId, doctorId: input.doctorId });
  const durationMinutes = service.durationMinutes;
  const candidates = await freeDoctors({ clinic, doctors, dateKey, slot, durationMinutes });
  if (candidates.length === 0) return unavailable();

  const appointmentId = newId('apt');
  const end = endOf(scheduledAt, durationMinutes);
  let doctorId = null;
  for (const doc of candidates) {
    try {
      await claim({ doctorId: doc._id, appointmentId, start: scheduledAt, end });
      doctorId = doc._id;
      break;
    } catch (error) {
      if (error.code !== 'SLOT_TAKEN') throw error;
    }
  }
  // Lost the claim: possibly to an identical submission racing this one.
  if (!doctorId) return unavailable();

  const at = clockNow();
  const status = source === 'clinic' ? 'confirmed' : 'pending';
  let appointment;
  try {
    const created = await Appointment.create({
      _id: appointmentId,
      clinicId: clinic._id,
      clinicServiceId: service._id,
      treatmentId: service.treatmentId,
      userId: patientId,
      doctorId,
      scheduledAt,
      durationMinutes,
      // Locked at booking time from the clinic's listing — never from the request.
      priceCharged: service.priceMin,
      vatAmount: includedVat(service.priceMin),
      currency: 'SAR',
      status,
      idempotencyKey,
      patientNotes: input.patientNotes ?? '',
      preferences: { privateSuite: Boolean(input.preferences?.privateSuite), femaleStaff: Boolean(input.preferences?.femaleStaff) },
      paymentMethod: input.paymentMethod ?? 'clinic',
      suite: input.preferences?.privateSuite ? 'Private VIP Suite' : null,
      source,
      createdBy: user._id,
      ...(source === 'clinic' ? { decision: 'accepted', decidedAt: at, decidedBy: user._id } : {}),
    });
    // Raw document (the schema's JSON transform would hide _id and revision).
    appointment = created.toObject({ transform: false, virtuals: false, versionKey: false });
  } catch (error) {
    await release({ doctorId, appointmentId, start: scheduledAt });
    if (error?.code === 11000) return unavailable();
    throw error;
  }

  const { treatment, clinicName, patientName } = await describe(appointment);
  const when = whenText(appointment.scheduledAt);
  if (source === 'patient') {
    await notifyPatient(appointment, 'booking_requested', 'Request sent to clinic', `${treatment} at ${clinicName}, ${when}. The clinic will confirm or decline your request.`);
    // UC-4 step 5: alert the clinic.
    await notifyClinic(appointment, 'booking_received', 'New booking request', `${patientName} requested ${treatment} on ${when}.`, { staffTab: 'pending', doctorTab: 'upcoming' });
  } else {
    await notifyPatient(appointment, 'booked_by_clinic', 'Appointment booked', `${clinicName} booked ${treatment} for you on ${when}.`);
  }
  return { appointment: await appointmentView(appointment), replayed: false };
}

// ── Lists & details ───────────────────────────────────────────────────────

const PATIENT_SCOPES = {
  upcoming: (apt, now) => UPCOMING_APPOINTMENT_STATUSES.includes(apt.status) && apt.scheduledAt >= now,
  past: (apt, now) => ['completed', 'no_show'].includes(apt.status) || (apt.scheduledAt < now && apt.status !== 'cancelled'),
  cancelled: (apt) => apt.status === 'cancelled',
  all: () => true,
};

/** GET /me/appointments?scope=upcoming|past|cancelled|all (same filters and order as the mock). */
export async function listPatientAppointments(user, { scope }) {
  const now = clockNow();
  const list = (await Appointment.find({ userId: user._id }).lean()).filter((apt) => (PATIENT_SCOPES[scope] ?? PATIENT_SCOPES.all)(apt, now));
  list.sort((a, b) => (scope === 'upcoming' ? a.scheduledAt - b.scheduledAt : b.scheduledAt - a.scheduledAt));
  return appointmentViews(list);
}

/** GET /appointments/:id */
export async function getAppointment(user, id) {
  return appointmentView(await loadVisible(user, id));
}

/** Clinic / doctor queue tabs as database filters (Riyadh days). */
function tabFilter(tab) {
  const today = todayKey();
  const { start: todayStart, end: todayEnd } = dayBounds(today);
  const tomorrowStart = dayBounds(addDays(today, 1)).start;
  return {
    today: { scheduledAt: { $gte: todayStart, $lt: todayEnd }, status: { $ne: 'cancelled' } },
    upcoming: { scheduledAt: { $gte: tomorrowStart }, status: { $in: ['confirmed', 'rescheduled'] } },
    pending: { status: 'pending' },
    completed: { status: { $in: ['completed', 'no_show'] } },
    cancelled: { status: 'cancelled' },
    all: {},
  }[tab] ?? {};
}

const TABS = ['today', 'upcoming', 'pending', 'completed', 'cancelled', 'all'];

/** Search text → patients, listings and doctors whose names match (resolved to ids, then filtered in the database). */
async function searchFilter(q, scope) {
  if (!q) return {};
  const pattern = new RegExp(escapeRegExp(q), 'i');
  const [users, services, doctors] = await Promise.all([
    User.find({ role: ROLES.PATIENT, name: pattern }).select('_id').limit(500).lean(),
    ClinicService.find({ ...(scope.clinicId ? { clinicId: scope.clinicId } : {}), $or: [{ title: pattern }, { shortTitle: pattern }] }).select('_id').lean(),
    Doctor.find({ name: pattern }).select('_id').lean(),
  ]);
  return {
    $or: [{ userId: { $in: users.map((row) => row._id) } }, { clinicServiceId: { $in: services.map((row) => row._id) } }, { doctorId: { $in: doctors.map((row) => row._id) } }],
  };
}

async function queue(scope, { tab = 'today', q = '', doctorId = 'all', page, pageSize }) {
  const base = { ...scope, ...(doctorId !== 'all' ? { doctorId } : {}) };
  const filter = { ...base, ...tabFilter(tab), ...(await searchFilter(q.trim(), scope)) };
  const window = pageWindow({ page, pageSize });
  const newestFirst = ['completed', 'cancelled', 'all'].includes(tab);
  const total = await Appointment.countDocuments(filter);
  const totalPages = Math.max(1, Math.ceil(total / window.pageSize));
  const current = Math.min(window.page, totalPages);
  const [rows, counts] = await Promise.all([
    Appointment.find(filter)
      .sort({ scheduledAt: newestFirst ? -1 : 1, _id: 1 })
      .skip((current - 1) * window.pageSize)
      .limit(window.pageSize)
      .lean(),
    Promise.all(TABS.map((key) => Appointment.countDocuments({ ...scope, ...tabFilter(key) }))).then((values) => Object.fromEntries(TABS.map((key, i) => [key, values[i]]))),
  ]);
  return { ...pageOf(await appointmentViews(rows), total, { page: current, pageSize: window.pageSize }), counts };
}

/** GET /clinics/:clinicId/appointments — the clinic's own staff (admins may also look). */
export async function listClinicAppointments(user, clinicId, params) {
  if (user.role !== ROLES.ADMIN && !(user.role === ROLES.CLINIC && user.clinicId === clinicId)) throw forbidden('You can only view your own clinic’s appointments.');
  return queue({ clinicId }, params);
}

/** GET /doctors/:doctorId/appointments — the doctor themself, or staff of a clinic they work at (that clinic's visits only). */
export async function listDoctorAppointments(user, doctorId, params) {
  if (user.role === ROLES.DOCTOR && user.doctorId === doctorId) return queue({ doctorId }, params);
  if (user.role === ROLES.CLINIC) {
    const works = await Doctor.exists({ _id: doctorId, clinicIds: user.clinicId });
    if (works) return queue({ doctorId, clinicId: user.clinicId }, params);
  }
  if (user.role === ROLES.ADMIN) return queue({ doctorId }, params);
  throw forbidden('You can only view your own appointments.');
}

/** GET /admin/appointments — oversight list with per-status counts. */
export async function listAdminAppointments({ status = 'all', clinicId = 'all', q = '', page, pageSize }) {
  const scope = clinicId !== 'all' ? { clinicId } : {};
  const filter = { ...scope, ...(status !== 'all' ? { status } : {}), ...(await searchFilter(q.trim(), scope)) };
  if (q.trim()) {
    // Admin search also matches clinic names.
    const clinics = await Clinic.find({ name: new RegExp(escapeRegExp(q.trim()), 'i') }).select('_id').lean();
    filter.$or.push({ clinicId: { $in: clinics.map((row) => row._id) } });
  }
  const window = pageWindow({ page, pageSize });
  const total = await Appointment.countDocuments(filter);
  const totalPages = Math.max(1, Math.ceil(total / window.pageSize));
  const current = Math.min(window.page, totalPages);
  const [rows, grouped] = await Promise.all([
    Appointment.find(filter).sort({ scheduledAt: -1, _id: 1 }).skip((current - 1) * window.pageSize).limit(window.pageSize).lean(),
    Appointment.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);
  const counts = Object.fromEntries(grouped.map((row) => [row._id, row.count]));
  return { ...pageOf(await appointmentViews(rows), total, { page: current, pageSize: window.pageSize }), counts };
}

// ── Patient actions ───────────────────────────────────────────────────────

const hasStarted = (appointment, now = clockNow()) => appointment.scheduledAt <= now;
const isUpcoming = (appointment) => UPCOMING_APPOINTMENT_STATUSES.includes(appointment.status) && !hasStarted(appointment);

/**
 * PATCH /appointments/:id/cancel (patient). Allowed until the visit starts.
 * GP1 defines no cancellation deadline or fee, so none is applied.
 * Repeating the request on a cancelled booking returns it unchanged.
 */
export async function cancelByPatient(user, id, { reason = '' }) {
  const appointment = await loadOwn(user, id);
  if (appointment.status === 'cancelled') return appointmentView(appointment);
  if (!isUpcoming(appointment)) throw badRequest('Only upcoming appointments can be cancelled.');
  const updated = await applyChange(appointment, { ...statusFields('cancelled', clockNow()), cancellationReason: reason || null, cancelledBy: 'patient', proposal: null });
  await release({ doctorId: appointment.doctorId, appointmentId: appointment._id, start: appointment.scheduledAt });
  const { treatment, patientName } = await describe(updated);
  await notifyClinic(updated, 'appointment_cancelled', 'Appointment cancelled by patient', `${patientName} cancelled ${treatment} on ${whenText(appointment.scheduledAt)}.${reason ? ` Reason: ${reason}` : ''}`, { staffTab: 'cancelled' });
  return appointmentView(updated);
}

/**
 * Moves an appointment to a new time: claim the new range, switch the
 * appointment (compare-and-set), then release the old range. If the switch
 * fails, the new claim is released and the old time is kept.
 */
async function moveTo(appointment, { dateKey, slot }, set) {
  const start = toScheduledAt(dateKey, slot);
  if (start.getTime() === appointment.scheduledAt.getTime()) throw badRequest('Choose a different time from the current one.', { slot: 'This is the current time.' });
  const end = endOf(start, appointment.durationMinutes);
  await claim({ doctorId: appointment.doctorId, appointmentId: appointment._id, start, end });
  let updated;
  try {
    updated = await applyChange(appointment, { ...set, scheduledAt: start, previousScheduledAt: appointment.scheduledAt, proposal: null }, { extraFilter: { scheduledAt: appointment.scheduledAt } });
  } catch (error) {
    await release({ doctorId: appointment.doctorId, appointmentId: appointment._id, start });
    throw error;
  }
  await release({ doctorId: appointment.doctorId, appointmentId: appointment._id, start: appointment.scheduledAt });
  return updated;
}

async function assertSlotFree(appointment, { dateKey, slot }, message) {
  assertBookableDate(dateKey);
  const clinic = await Clinic.findById(appointment.clinicId).lean();
  const free = await isDoctorSlotAvailable({ clinic, doctorId: appointment.doctorId, dateKey, slot, durationMinutes: appointment.durationMinutes, ignoreAppointmentId: appointment._id });
  if (!free) throw slotTaken(message);
}

/**
 * PATCH /appointments/:id/reschedule (patient), same doctor and treatment.
 * A pending request stays pending (the clinic has not decided yet); a
 * confirmed booking becomes "rescheduled" until the clinic confirms again.
 */
export async function rescheduleByPatient(user, id, { dateKey, slot }) {
  const appointment = await loadOwn(user, id);
  if (!isUpcoming(appointment)) throw badRequest('Only upcoming appointments can be rescheduled.');
  await assertSlotFree(appointment, { dateKey, slot });
  const nextStatus = appointment.status === 'pending' ? 'pending' : 'rescheduled';
  const updated = await moveTo(appointment, { dateKey, slot }, statusFields(nextStatus));
  const { treatment, patientName } = await describe(updated);
  await notifyClinic(
    updated,
    'appointment_rescheduled',
    'Appointment rescheduled by patient',
    `${patientName} moved ${treatment} from ${whenText(appointment.scheduledAt)} to ${whenText(updated.scheduledAt)}.`,
    { staffTab: nextStatus === 'pending' ? 'pending' : 'upcoming' },
  );
  return appointmentView(updated);
}

/** GET /appointments/:id/reschedule-slots?date= — the same doctor's free times, ignoring this booking's own time. */
export async function rescheduleSlotsFor(user, id, dateKey) {
  return engineRescheduleSlots(await loadVisible(user, id), dateKey);
}

/**
 * PATCH /appointments/:id/proposal (patient answers a clinic's proposed time).
 * accept → moves to the proposed time and is confirmed; decline → a pending
 * request is closed, a confirmed booking keeps its original time.
 */
export async function respondToProposal(user, id, { accept }) {
  const appointment = await loadOwn(user, id);
  const { proposal } = appointment;
  if (!proposal) throw badRequest('This proposal is no longer open. Your appointment details are up to date.');
  const { treatment, patientName } = await describe(appointment);
  if (accept) {
    await assertSlotFree(appointment, proposal, 'That proposed time is no longer available. Decline it and the clinic can suggest another time.');
    const at = clockNow();
    const updated = await moveTo(appointment, proposal, { ...statusFields('confirmed', at), ...(appointment.status === 'pending' ? { decision: 'accepted', decidedAt: at } : {}) });
    await notifyClinic(updated, 'proposal_accepted', 'Proposed time accepted', `${patientName} accepted ${whenText(updated.scheduledAt)} for ${treatment}.`, { staffTab: 'upcoming' });
    return appointmentView(updated);
  }
  const closing = appointment.status === 'pending';
  const set = closing
    ? { ...statusFields('cancelled', clockNow()), proposal: null, cancelledBy: 'patient', cancellationReason: 'Declined the proposed time' }
    : { proposal: null };
  const updated = await applyChange(appointment, set);
  if (closing) await release({ doctorId: appointment.doctorId, appointmentId: appointment._id, start: appointment.scheduledAt });
  await notifyClinic(
    updated,
    'proposal_declined',
    'Proposed time declined',
    closing ? `${patientName} declined the proposed time, so the request for ${treatment} was closed.` : `${patientName} kept the original time for ${treatment}.`,
  );
  return appointmentView(updated);
}

// ── Clinic & doctor actions (FR-6) ────────────────────────────────────────

/** Visit-day guards (the frontend's statusChangeError, enforced here). */
function statusChangeError(appointment, nextStatus, now = clockNow()) {
  const { dateKey } = fromScheduledAt(appointment.scheduledAt);
  const today = todayKey(now);
  if (nextStatus === 'checked_in' && dateKey !== today) {
    return dateKey > today ? 'Patients can only be checked in on the day of their visit.' : 'This visit date has passed. Mark it as completed or as a no-show instead.';
  }
  if (['in_session', 'completed'].includes(nextStatus) && dateKey > today) return 'A visit can only be started or completed on the day of the appointment.';
  if (nextStatus === 'no_show' && !hasStarted(appointment, now)) return 'A booking can only be marked as a no-show after its start time.';
  if (nextStatus === 'cancelled' && appointment.status !== 'pending' && hasStarted(appointment, now)) return 'This visit has already started. Mark it as completed or as a no-show instead.';
  return null;
}

/**
 * PATCH /appointments/:id/status — accept (pending → confirmed), decline
 * (pending → cancelled), cancel a confirmed booking, and the visit workflow
 * (checked_in → in_session → completed, no_show). Clinic staff for their
 * clinic; doctors for their own visits. Repeating a change returns the
 * appointment unchanged (no duplicate notifications).
 */
export async function updateStatus(user, id, { status, reason = '' }) {
  const appointment = await loadManageable(user, id);
  if (appointment.status === status) return appointmentView(appointment);
  if (!(APPOINTMENT_TRANSITIONS[appointment.status] ?? []).includes(status)) {
    throw badRequest(`An appointment that is ${label(appointment.status)} cannot be moved to ${label(status)}.`);
  }
  const dateError = statusChangeError(appointment, status);
  if (dateError) throw badRequest(dateError);

  const at = clockNow();
  const wasPending = appointment.status === 'pending';
  const set = { ...statusFields(status, at), proposal: null };
  if (status === 'confirmed' && wasPending) Object.assign(set, { decision: 'accepted', decidedAt: at, decidedBy: user._id });
  if (status === 'cancelled') {
    Object.assign(set, { cancellationReason: reason || null, cancelledBy: 'clinic' });
    if (wasPending) Object.assign(set, { decision: 'declined', decidedAt: at, decidedBy: user._id });
  }
  const updated = await applyChange(appointment, set);
  if (holdsSlot(appointment.status) && !holdsSlot(status)) await release({ doctorId: appointment.doctorId, appointmentId: appointment._id, start: appointment.scheduledAt });

  const { treatment, clinicName } = await describe(updated);
  const details = `${treatment} at ${clinicName}, ${whenText(updated.scheduledAt)}.`;
  if (status === 'confirmed') await notifyPatient(updated, 'appointment_confirmed', 'Appointment confirmed', details);
  if (status === 'cancelled' && wasPending) await notifyPatient(updated, 'appointment_declined', 'Appointment declined', reason || `${clinicName} could not accept your request for ${treatment}. Please choose another time.`);
  if (status === 'cancelled' && !wasPending) await notifyPatient(updated, 'appointment_cancelled', 'Appointment cancelled by the clinic', reason || details);
  if (status === 'completed') await notifyPatient(updated, 'visit_completed', 'Visit completed — share your experience', `${treatment} at ${clinicName}. You can now leave a verified review.`);
  return appointmentView(updated);
}

/**
 * PATCH /appointments/:id/propose — the clinic suggests another time (FR-6
 * reschedule). The booking keeps its status and time until the patient
 * answers; the proposed time is checked now and again when accepted.
 */
export async function proposeTime(user, id, { dateKey, slot }) {
  const appointment = await loadManageable(user, id);
  if (!isUpcoming(appointment)) throw badRequest('Only pending or confirmed bookings can be moved to another time.');
  if (toScheduledAt(dateKey, slot).getTime() === appointment.scheduledAt.getTime()) throw badRequest('Choose a different time from the current one.', { slot: 'This is the current time.' });
  await assertSlotFree(appointment, { dateKey, slot });
  const updated = await applyChange(appointment, { proposal: { dateKey, slot, scheduledAt: toScheduledAt(dateKey, slot), proposedAt: clockNow() } });
  const { treatment, clinicName } = await describe(updated);
  await notifyPatient(updated, 'time_proposed', 'New time proposed', `${clinicName} proposed ${whenText(updated.proposal.scheduledAt)} for your ${treatment}. Accept or decline it in My Appointments.`);
  return appointmentView(updated);
}

/**
 * GET /clinics/:clinicId/patients — registered, active patients the clinic
 * team can book for (phone or walk-in bookings). Contact fields only.
 */
export async function bookablePatients(user, clinicId) {
  if (!(user.role === ROLES.CLINIC && user.clinicId === clinicId)) throw forbidden('You can only book for your own clinic.');
  const rows = await User.find({ role: ROLES.PATIENT, status: 'active' }).sort({ name: 1, _id: 1 }).limit(100).select('name phone email').lean();
  return { items: rows.map((row) => ({ id: row._id, name: row.name, phone: row.phone ?? null, email: row.email })) };
}
