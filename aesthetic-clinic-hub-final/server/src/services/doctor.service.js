import { ROLES } from '../constants/domain.js';
import { Appointment, Clinic, ClinicService, Doctor, DoctorLeave, DoctorSchedule, Review, Treatment } from '../models/index.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/ApiError.js';
import { now as clockNow } from '../utils/clock.js';
import { pageOf, pageWindow } from '../utils/pagination.js';
import { escapeRegExp } from '../utils/text.js';
import { addDays, dayBounds, dayOfWeek, fromScheduledAt, todayKey } from '../utils/time.js';
import { blockingAppointments, describeBlockingAppointments } from './appointmentRules.js';
import { appointmentViews } from './appointmentViews.js';
import { nextAvailableForDoctor } from './availability.service.js';
import { clinicSummaries } from './clinic.service.js';
import { ratingStatsBy } from './ratings.js';
import { reviewViews } from './review.service.js';
import { clinicServiceView, doctorSummary, plain } from './views.js';

/**
 * Doctors: public directory and profiles, clinic rosters, weekly schedules
 * and leave (the inputs of the availability engine), the doctor workstation
 * and admin oversight. Only active doctors at verified clinics are public
 * or bookable.
 */

const LISTING_ORDER = { createdAt: 1, _id: 1 };
const byListing = (a, b) => new Date(a.createdAt) - new Date(b.createdAt) || a.id.localeCompare(b.id);

/** Batched summaries (ratings and primary clinic). */
async function summaries(doctors) {
  const [stats, clinics] = await Promise.all([
    ratingStatsBy('doctorId', doctors.map((doc) => doc._id)),
    Clinic.find({ _id: { $in: [...new Set(doctors.map((doc) => doc.primaryClinicId).filter(Boolean))] } }).select('name districtLabel').lean(),
  ]);
  const clinicsById = new Map(clinics.map((clinic) => [clinic._id, clinic]));
  return doctors.map((doc) => ({ ...doctorSummary(doc, { stats: stats.get(doc._id), clinic: clinicsById.get(doc.primaryClinicId) }), createdAt: doc.createdAt }));
}
const strip = ({ createdAt: _createdAt, ...summary }) => summary;
export const doctorSummaries = async (doctors) => (await summaries(doctors)).map(strip);

/** Active doctors with at least one verified clinic (the public directory). */
async function listedFilter() {
  const verified = (await Clinic.find({ verificationStatus: 'verified' }).select('_id').lean()).map((clinic) => clinic._id);
  return { status: 'active', clinicIds: { $in: verified } };
}

const SORTERS = {
  rating: (a, b) => b.rating - a.rating,
  experience: (a, b) => b.experienceYears - a.experienceYears,
  fee: (a, b) => a.consultationFee - b.consultationFee,
  name: (a, b) => a.name.localeCompare(b.name),
};

/** GET /doctors — directory search with the mock's filters and sorts. */
export async function getDoctors({ q, specialization, clinicId, gender, language, sort, page, pageSize }) {
  const filter = await listedFilter();
  if (specialization !== 'all') filter.specialization = specialization;
  if (clinicId !== 'all') filter.clinicIds = { $in: filter.clinicIds.$in.filter((id) => id === clinicId) };
  if (gender !== 'all') filter.gender = gender;
  if (language !== 'all') filter.languages = language;
  if (q) {
    const pattern = new RegExp(escapeRegExp(q), 'i');
    filter.$or = [{ name: pattern }, { title: pattern }, { specialization: pattern }, { bio: pattern }];
  }
  const list = (await summaries(await Doctor.find(filter).lean())).sort((a, b) => (SORTERS[sort] ?? SORTERS.rating)(a, b) || byListing(a, b)).map(strip);
  const window = pageWindow({ page, pageSize });
  const totalPages = Math.max(1, Math.ceil(list.length / window.pageSize));
  const current = Math.min(window.page, totalPages);
  return pageOf(list.slice((current - 1) * window.pageSize, current * window.pageSize), list.length, { page: current, pageSize: window.pageSize });
}

/** GET /doctors/specializations */
export async function getSpecializations() {
  return (await Doctor.distinct('specialization', await listedFilter())).sort();
}

/** GET /doctors/:id — public profile with clinics, treatments, published reviews and the next free time. */
export async function getDoctorById(id) {
  const doctor = await Doctor.findOne({ _id: id, ...(await listedFilter()) }).lean();
  if (!doctor) throw notFound('Specialist');
  const clinics = await Clinic.find({ _id: { $in: doctor.clinicIds }, verificationStatus: 'verified' }).lean();
  const [summary] = await doctorSummaries([doctor]);
  const [services, reviews, nextAvailable] = await Promise.all([
    ClinicService.find({ doctorIds: id, clinicId: { $in: clinics.map((clinic) => clinic._id) }, isAvailable: true, isArchived: false }).sort(LISTING_ORDER).lean(),
    Review.find({ doctorId: id, status: 'approved' }).sort({ createdAt: -1, _id: 1 }).lean(),
    nextAvailableForDoctor(id, doctor.primaryClinicId),
  ]);
  const treatments = new Map((await Treatment.find({ _id: { $in: services.map((service) => service.treatmentId) } }).lean()).map((item) => [item._id, item]));
  return {
    ...summary,
    about: doctor.about,
    credentials: doctor.credentials,
    scfhsLicense: doctor.scfhsLicense,
    clinics: await clinicSummaries(clinics),
    services: services.map((service) => clinicServiceView(service, treatments.get(service.treatmentId))),
    reviews: await reviewViews(reviews),
    nextAvailable,
  };
}

// ── Access helpers ────────────────────────────────────────────────────────

const isClinicManager = (user, clinicId) => user?.role === ROLES.CLINIC && user.clinicId === clinicId;

/** The doctor themself, or a manager of a clinic the doctor works at (admins when allowed). */
async function doctorInReach(user, doctorId, { allowAdmin = false } = {}) {
  const doctor = await Doctor.findById(doctorId).lean();
  if (!doctor) throw notFound('Specialist');
  if (user.role === ROLES.DOCTOR && user.doctorId === doctorId) return doctor;
  if (user.role === ROLES.CLINIC && doctor.clinicIds.includes(user.clinicId)) return doctor;
  if (allowAdmin && user.role === ROLES.ADMIN) return doctor;
  throw notFound('Specialist');
}

// ── Clinic roster ─────────────────────────────────────────────────────────

/** GET /clinics/:id/doctors — the clinic's roster (any status) with workload counts. */
export async function getClinicDoctors(user, clinicId) {
  if (!isClinicManager(user, clinicId) && user.role !== ROLES.ADMIN) throw forbidden('Only this clinic’s team can view its roster.');
  const doctors = await Doctor.find({ clinicIds: clinicId }).sort(LISTING_ORDER).lean();
  const ids = doctors.map((doc) => doc._id);
  const [list, services, upcoming] = await Promise.all([
    doctorSummaries(doctors),
    ClinicService.find({ clinicId, isArchived: false, doctorIds: { $in: ids } }).select('doctorIds').lean(),
    Appointment.aggregate([{ $match: { doctorId: { $in: ids }, status: { $in: ['pending', 'confirmed'] }, scheduledAt: { $gte: clockNow() } } }, { $group: { _id: '$doctorId', count: { $sum: 1 } } }]),
  ]);
  const upcomingBy = new Map(upcoming.map((row) => [row._id, row.count]));
  return doctors.map((doc, index) => ({
    ...list[index],
    clinicRole: doc.clinicRole,
    scfhsLicense: doc.scfhsLicense,
    credentials: doc.credentials,
    serviceCount: services.filter((service) => service.doctorIds.includes(doc._id)).length,
    upcomingCount: upcomingBy.get(doc._id) ?? 0,
  }));
}

const LANGUAGE_NAMES = { ar: 'Arabic', en: 'English', fr: 'French' };
const languageTag = (languages) => (languages.length ? [languages.map((code) => LANGUAGE_NAMES[code]).join(' & ')] : []);

/**
 * POST /clinics/:id/doctors and PATCH /clinics/:id/doctors/:doctorId — add or
 * edit a specialist on the roster (SCFHS licence unique). A new specialist
 * gets the default Sunday–Thursday 10:00–18:00 schedule, which the clinic
 * can edit on the schedule page.
 */
export async function saveClinicDoctor(user, clinicId, doctorId, input) {
  if (!isClinicManager(user, clinicId)) throw forbidden('Only this clinic’s team can manage its roster.');
  const fields = {
    name: input.name.startsWith('Dr.') ? input.name : `Dr. ${input.name}`,
    title: input.title,
    headline: input.title,
    specialization: input.specialization,
    gender: input.gender,
    experienceYears: input.experienceYears,
    consultationFee: input.consultationFee,
    languages: input.languages,
    bio: input.bio,
    about: input.bio,
    scfhsLicense: input.scfhsLicense,
    tags: languageTag(input.languages),
  };
  const duplicate = await Doctor.findOne({ scfhsLicense: input.scfhsLicense, ...(doctorId ? { _id: { $ne: doctorId } } : {}) })
    .collation({ locale: 'en', strength: 2 })
    .select('_id')
    .lean();
  if (duplicate) throw badRequest('A specialist with this SCFHS license already exists.', { scfhsLicense: 'SCFHS license must be unique.' });

  if (doctorId) {
    const updated = await Doctor.findOneAndUpdate({ _id: doctorId, clinicIds: clinicId }, { $set: fields }, { new: true, runValidators: true, lean: true });
    if (!updated) throw notFound('Specialist');
    return (await doctorSummaries([updated]))[0];
  }
  const doctor = await Doctor.create({ ...fields, userId: null, primaryClinicId: clinicId, clinicIds: [clinicId], clinicRole: 'doctor', credentials: [], badges: [], status: 'active' });
  try {
    await DoctorSchedule.create({ doctorId: doctor._id, clinicId, blocks: [0, 1, 2, 3, 4].map((day) => ({ dayOfWeek: day, start: '10:00', end: '18:00' })) });
  } catch (error) {
    await Doctor.deleteOne({ _id: doctor._id });
    throw error;
  }
  return (await doctorSummaries([doctor.toObject({ transform: false, virtuals: false, versionKey: false })]))[0];
}

/**
 * DELETE /clinics/:id/doctors/:doctorId — blocked while the specialist has an
 * active booking at this clinic today or later. The doctor leaves this
 * clinic's menu and schedule; with no clinic left they become inactive.
 */
export async function removeClinicDoctor(user, clinicId, doctorId) {
  if (!isClinicManager(user, clinicId)) throw forbidden('Only this clinic’s team can manage its roster.');
  const doctor = await Doctor.findOne({ _id: doctorId, clinicIds: clinicId }).lean();
  if (!doctor) throw notFound('Specialist');
  const blocking = await blockingAppointments({ doctorId, clinicId });
  if (blocking.length) throw conflict(`${doctor.name} still has ${describeBlockingAppointments(blocking)}. Reschedule or complete those visits before removing this specialist.`);
  const clinicIds = doctor.clinicIds.filter((id) => id !== clinicId);
  await Doctor.updateOne(
    { _id: doctorId },
    { $set: clinicIds.length ? { clinicIds, primaryClinicId: doctor.primaryClinicId === clinicId ? clinicIds[0] : doctor.primaryClinicId } : { clinicIds, status: 'inactive' } },
  );
  await Promise.all([ClinicService.updateMany({ clinicId, doctorIds: doctorId }, { $pull: { doctorIds: doctorId } }), DoctorSchedule.deleteOne({ doctorId, clinicId })]);
  return { id: doctorId };
}

// ── Schedules & leave ─────────────────────────────────────────────────────

/** GET /doctors/:id/schedule — weekly hours at every clinic, and leave. */
export async function getDoctorSchedule(user, doctorId) {
  const doctor = await doctorInReach(user, doctorId, { allowAdmin: true });
  const [schedules, leaves, [summary]] = await Promise.all([
    DoctorSchedule.find({ doctorId }).sort(LISTING_ORDER).lean(),
    DoctorLeave.find({ doctorId }).sort({ startDate: 1, _id: 1 }).lean(),
    doctorSummaries([doctor]),
  ]);
  const clinicNames = new Map((await Clinic.find({ _id: { $in: schedules.map((row) => row.clinicId) } }).select('name').lean()).map((clinic) => [clinic._id, clinic.name]));
  return { doctor: summary, schedules: schedules.map((row) => ({ ...plain(row), clinic: clinicNames.get(row.clinicId) })), leaves: leaves.map(plain) };
}

const SCHEDULE_COUNTED_STATUSES = ['pending', 'confirmed', 'checked_in', 'in_session', 'rescheduled', 'completed'];

/** GET /clinics/:id/schedules?days= — the clinic schedule grid (hours, leave and bookings per day). */
export async function getClinicSchedules(user, clinicId, { days }) {
  if (!isClinicManager(user, clinicId) && user.role !== ROLES.ADMIN) throw forbidden('Only this clinic’s team can view its schedules.');
  const today = todayKey();
  const dateKeys = Array.from({ length: days }, (_, index) => addDays(today, index));
  const doctors = await Doctor.find({ clinicIds: clinicId, status: 'active' }).sort(LISTING_ORDER).lean();
  const ids = doctors.map((doc) => doc._id);
  const [list, schedules, leaves, bookings] = await Promise.all([
    doctorSummaries(doctors),
    DoctorSchedule.find({ clinicId, doctorId: { $in: ids } }).lean(),
    DoctorLeave.find({ doctorId: { $in: ids }, endDate: { $gte: today } }).sort({ startDate: 1 }).lean(),
    Appointment.find({ clinicId, doctorId: { $in: ids }, status: { $in: SCHEDULE_COUNTED_STATUSES }, scheduledAt: { $gte: dayBounds(dateKeys[0]).start, $lt: dayBounds(dateKeys.at(-1)).end } })
      .select('doctorId scheduledAt')
      .lean(),
  ]);
  return doctors.map((doc, index) => {
    const blocks = schedules.find((row) => row.doctorId === doc._id)?.blocks ?? [];
    const mine = leaves.filter((leave) => leave.doctorId === doc._id).map(plain);
    return {
      doctor: list[index],
      blocks,
      leaves: mine,
      days: dateKeys.map((dateKey) => ({
        dateKey,
        block: blocks.find((block) => block.dayOfWeek === dayOfWeek(dateKey)) ?? null,
        leave: mine.find((leave) => dateKey >= leave.startDate && dateKey <= leave.endDate) ?? null,
        booked: bookings.filter((apt) => apt.doctorId === doc._id && fromScheduledAt(apt.scheduledAt).dateKey === dateKey).length,
      })),
    };
  });
}

/**
 * PUT /doctors/:id/schedule — replace the weekly blocks at one clinic (the
 * doctor, or that clinic's manager). Blocks must end after they start and
 * must not overlap on the same day. Existing bookings are kept; new bookings
 * follow the new hours.
 */
export async function updateDoctorSchedule(user, doctorId, { clinicId, blocks }) {
  const doctor = await doctorInReach(user, doctorId);
  if (!doctor.clinicIds.includes(clinicId) || (user.role === ROLES.CLINIC && user.clinicId !== clinicId)) throw forbidden('You can only edit hours at your own clinic.');
  const errors = {};
  blocks.forEach((block, index) => {
    if (block.end <= block.start) errors[`blocks.${index}.end`] = 'Each working block must end after it starts.';
  });
  const sorted = [...blocks].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.start.localeCompare(b.start));
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].dayOfWeek === sorted[i - 1].dayOfWeek && sorted[i].start < sorted[i - 1].end) errors.blocks = 'Working blocks on the same day cannot overlap.';
  }
  if (Object.keys(errors).length) throw badRequest(errors.blocks ?? 'Each working block must end after it starts.', errors);
  const saved = await DoctorSchedule.findOneAndUpdate({ doctorId, clinicId }, { $set: { blocks }, $setOnInsert: { doctorId, clinicId } }, { new: true, upsert: true, runValidators: true, lean: true });
  return plain(saved);
}

/**
 * POST /doctors/:id/leave — not in the past, not overlapping other leave, and
 * not over active bookings (those must be moved or cancelled first, so no
 * patient arrives to find their doctor away).
 */
export async function addDoctorLeave(user, doctorId, { startDate, endDate, reason }) {
  await doctorInReach(user, doctorId);
  if (startDate < todayKey()) throw badRequest('Leave cannot start in the past.', { startDate: 'Leave cannot start in the past.' });
  if (endDate < startDate) throw badRequest('Leave end date must be on or after the start date.', { endDate: 'Leave end date must be on or after the start date.' });
  if (await DoctorLeave.exists({ doctorId, startDate: { $lte: endDate }, endDate: { $gte: startDate } })) throw badRequest('This leave overlaps an existing leave period.');
  const booked = await Appointment.countDocuments({ doctorId, holdsSlot: true, scheduledAt: { $gte: dayBounds(startDate).start, $lt: dayBounds(endDate).end } });
  if (booked) throw conflict(`There ${booked === 1 ? 'is 1 active booking' : `are ${booked} active bookings`} during this leave. Reschedule or cancel ${booked === 1 ? 'it' : 'them'} first.`);
  const leave = await DoctorLeave.create({ doctorId, startDate, endDate, reason });
  return plain(leave.toObject({ transform: false, virtuals: false, versionKey: false }));
}

/** DELETE /doctor-leave/:id */
export async function removeDoctorLeave(user, leaveId) {
  const leave = await DoctorLeave.findById(leaveId).lean();
  if (!leave) throw notFound('Leave');
  await doctorInReach(user, leave.doctorId);
  await DoctorLeave.deleteOne({ _id: leaveId });
  return { id: leaveId };
}

// ── Doctor workstation ────────────────────────────────────────────────────

/** GET /doctors/:id/dashboard — today's queue, the week ahead and recent reviews. */
export async function getDoctorDashboard(user, doctorId) {
  if (!(user.role === ROLES.DOCTOR && user.doctorId === doctorId) && user.role !== ROLES.ADMIN) throw forbidden('This is another specialist’s workstation.');
  const doctor = await Doctor.findById(doctorId).lean();
  if (!doctor) throw notFound('Specialist');
  const today = todayKey();
  const { start: todayStart, end: todayEnd } = dayBounds(today);
  const weekEnd = dayBounds(addDays(today, 7)).end;
  const [todays, week, pending, reviews, stats, [summary]] = await Promise.all([
    Appointment.find({ doctorId, status: { $ne: 'cancelled' }, scheduledAt: { $gte: todayStart, $lt: todayEnd } }).sort({ scheduledAt: 1, _id: 1 }).lean(),
    Appointment.find({ doctorId, status: { $in: ['confirmed', 'pending', 'rescheduled'] }, scheduledAt: { $gte: todayEnd, $lt: weekEnd } }).sort({ scheduledAt: 1, _id: 1 }).lean(),
    Appointment.countDocuments({ doctorId, status: 'pending' }),
    Review.find({ doctorId, status: 'approved' }).sort({ createdAt: -1, _id: 1 }).limit(3).lean(),
    ratingStatsBy('doctorId', [doctorId]),
    doctorSummaries([doctor]),
  ]);
  const { rating, reviewCount } = stats.get(doctorId);
  const [queue, upcoming, reviewList] = await Promise.all([appointmentViews(todays), appointmentViews(week.slice(0, 5)), reviewViews(reviews)]);
  return {
    doctor: summary,
    metrics: { today: todays.length, completedToday: todays.filter((apt) => apt.status === 'completed').length, week: week.length, pending, rating, reviewCount },
    queue,
    upcoming,
    reviews: reviewList,
  };
}

const PROFILE_FIELDS = ['title', 'headline', 'bio', 'about', 'languages', 'experienceYears', 'consultationFee', 'tags'];

/** PATCH /doctors/:id — the doctor's own public profile (licence, status and clinics are not editable here). */
export async function updateDoctorProfile(user, doctorId, patch) {
  if (!(user.role === ROLES.DOCTOR && user.doctorId === doctorId)) throw forbidden('You can only edit your own profile.');
  const set = Object.fromEntries(PROFILE_FIELDS.filter((key) => patch[key] !== undefined).map((key) => [key, patch[key]]));
  const updated = await Doctor.findByIdAndUpdate(doctorId, { $set: set }, { new: true, runValidators: true, lean: true });
  if (!updated) throw notFound('Specialist');
  return (await doctorSummaries([updated]))[0];
}

// ── Admin ─────────────────────────────────────────────────────────────────

/** GET /admin/doctors */
export async function getAdminDoctors({ q, status }) {
  const filter = status === 'all' ? {} : { status };
  if (q) {
    const pattern = new RegExp(escapeRegExp(q), 'i');
    filter.$or = [{ name: pattern }, { specialization: pattern }, { scfhsLicense: pattern }];
  }
  const doctors = await Doctor.find(filter).sort(LISTING_ORDER).lean();
  const list = await doctorSummaries(doctors);
  return doctors.map((doc, index) => ({ ...list[index], scfhsLicense: doc.scfhsLicense, clinicRole: doc.clinicRole }));
}

/** PATCH /admin/doctors/:id/status — inactive or suspended doctors stop being listed and bookable; existing bookings are kept. */
export async function setDoctorStatus(doctorId, status) {
  const updated = await Doctor.findByIdAndUpdate(doctorId, { $set: { status } }, { new: true, runValidators: true, lean: true });
  if (!updated) throw notFound('Specialist');
  return (await doctorSummaries([updated]))[0];
}
