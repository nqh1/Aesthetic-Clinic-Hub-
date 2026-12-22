import { CLINIC_STATUSES, districtName, PRICE_RANGES, ROLES } from '../constants/domain.js';
import { Appointment, Clinic, ClinicService, Doctor, DoctorLeave, DoctorSchedule, Review, Treatment, User } from '../models/index.js';
import { newId } from '../models/helpers.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/ApiError.js';
import { now as clockNow } from '../utils/clock.js';
import { paginateArray } from '../utils/pagination.js';
import { hashPassword } from '../utils/password.js';
import { escapeRegExp } from '../utils/text.js';
import { addDays, dayBounds, dayOfWeek, fromScheduledAt, minutesOfDay, slotToMinutes, todayKey } from '../utils/time.js';
import { blockingAppointments, describeBlockingAppointments } from './appointmentRules.js';
import { appointmentViews } from './appointmentViews.js';
import { nextAvailableByClinic } from './availability.service.js';
import { ratingStatsBy } from './ratings.js';
import { reviewViews } from './review.service.js';
import { clinicServiceView, clinicSummary, doctorSummary, plain, reviewView } from './views.js';

/**
 * Clinics: discovery (FR-4), profiles, verification (FR-3) and the clinic
 * portal (menu, profile, dashboard). Business rule: only verified clinics are
 * public — in search, stats, profiles and booking.
 */

const LISTED = { isAvailable: true, isArchived: false };
const raw = (doc) => doc.toObject({ transform: false, virtuals: false, versionKey: false });

/** Batched lookups for clinic summaries (listings, treatments, doctor counts, ratings, next free time). */
async function summariesFor(clinics, { withNextSlot = false } = {}) {
  const ids = clinics.map((clinic) => clinic._id);
  const [services, doctorCounts, stats, nextSlots] = await Promise.all([
    ClinicService.find({ clinicId: { $in: ids }, ...LISTED }).sort(LISTING_ORDER).lean(),
    Doctor.aggregate([{ $match: { clinicIds: { $in: ids }, status: 'active' } }, { $unwind: '$clinicIds' }, { $match: { clinicIds: { $in: ids } } }, { $group: { _id: '$clinicIds', count: { $sum: 1 } } }]),
    ratingStatsBy('clinicId', ids),
    withNextSlot ? nextAvailableByClinic(clinics) : new Map(),
  ]);
  const treatments = await Treatment.find({ _id: { $in: [...new Set(services.map((service) => service.treatmentId))] } }).select('specialtyId').lean();
  const treatmentsById = new Map(treatments.map((treatment) => [treatment._id, treatment]));
  const countsById = new Map(doctorCounts.map((row) => [row._id, row.count]));
  return clinics.map((clinic) =>
    clinicSummary(clinic, {
      services: services.filter((service) => service.clinicId === clinic._id),
      treatmentsById,
      doctorCount: countsById.get(clinic._id) ?? 0,
      stats: stats.get(clinic._id),
      nextAvailable: nextSlots.get(clinic._id) ?? null,
    }),
  );
}

/** Discovery-card summaries for any clinics (no next-slot lookup). */
export const clinicSummaries = (clinics) => summariesFor(clinics);
/** Discovery-card summaries including the next free time (treatment price comparison). */
export const publicClinicSummaries = (clinics) => summariesFor(clinics, { withNextSlot: true });

/** Clinic ids whose menu matches a keyword (listing title or catalog treatment name). */
async function clinicIdsMatchingMenu(pattern) {
  const treatments = await Treatment.find({ name: pattern }).select('_id').lean();
  const services = await ClinicService.find({ isArchived: false, $or: [{ title: pattern }, { treatmentId: { $in: treatments.map((item) => item._id) } }] })
    .select('clinicId')
    .lean();
  return [...new Set(services.map((service) => service.clinicId))];
}

const SORTERS = {
  recommended: (a, b) => b.rating * Math.log10(b.reviewCount + 10) - a.rating * Math.log10(a.reviewCount + 10),
  rating: (a, b) => b.rating - a.rating,
  price: (a, b) => a.startingPrice - b.startingPrice,
  reviews: (a, b) => b.reviewCount - a.reviewCount,
};
/** Ties: longest-listed clinic first, then id — the same order as the frontend mock, and stable across pages. */
const byListing = (a, b) => new Date(a.createdAt) - new Date(b.createdAt) || a.id.localeCompare(b.id);
/** Menus and teams in the order the clinic listed them. */
const LISTING_ORDER = { createdAt: 1, _id: 1 };

/** Availability filter on the next free time, with the mock's semantics. */
const AVAILABILITY = {
  soon: (clinic) => clinic.nextAvailable.dayOffset <= 1,
  week: (clinic) => clinic.nextAvailable.dayOffset <= 7,
  weekend: (clinic) => clinic.features.weekend,
};

/**
 * GET /clinics — same filters and result shape as the frontend searchClinics().
 * Database-level filters narrow the candidates; rating, specialty, treatment
 * and availability filters use the derived summaries.
 */
export async function searchClinics({ q, district, specialty, treatment, price, minRating, features, instantOnly, availability, sort, page, pageSize }) {
  const filter = { verificationStatus: 'verified' };
  if (district !== 'all') filter.districtId = district;
  const band = PRICE_RANGES.find((range) => range.id === price) ?? PRICE_RANGES[0];
  filter.startingPrice = { $gte: band.min, ...(Number.isFinite(band.max) ? { $lte: band.max } : {}) };
  features.forEach((feature) => {
    filter[`features.${feature}`] = true;
  });
  if (instantOnly) filter['features.instantConfirmation'] = true;
  if (q) {
    const pattern = new RegExp(escapeRegExp(q), 'i');
    const menuMatches = await clinicIdsMatchingMenu(pattern);
    filter.$or = [{ name: pattern }, { districtLabel: pattern }, { category: pattern }, { shortDescription: pattern }, { signatureTreatments: pattern }, { _id: { $in: menuMatches } }];
  }

  const clinics = await Clinic.find(filter).lean();
  const summaries = (await summariesFor(clinics, { withNextSlot: true }))
    .filter((clinic) => clinic.rating >= minRating)
    .filter((clinic) => specialty === 'all' || clinic.specialtyIds.includes(specialty))
    .filter((clinic) => !treatment || clinic.treatmentIds.includes(treatment))
    .filter((clinic) => availability === 'any' || (clinic.nextAvailable && AVAILABILITY[availability](clinic)))
    .sort((a, b) => (SORTERS[sort] ?? SORTERS.recommended)(a, b) || byListing(a, b));
  return paginateArray(summaries, { page, pageSize });
}

/** GET /clinics/stats — directory headline figures (review-weighted average rating). */
export async function getDirectoryStats() {
  const ids = (await Clinic.find({ verificationStatus: 'verified' }).select('_id').lean()).map((clinic) => clinic._id);
  const stats = [...(await ratingStatsBy('clinicId', ids)).values()];
  const reviewCount = stats.reduce((sum, item) => sum + item.reviewCount, 0);
  const ratingTotal = stats.reduce((sum, item) => sum + item.rating * item.reviewCount, 0);
  return { verifiedClinics: ids.length, reviewCount, averageRating: reviewCount ? Math.round((ratingTotal / reviewCount) * 100) / 100 : 0 };
}

/** GET /clinics/featured — the home page row (Clinic.featuredRank), verified clinics only. */
export async function featuredClinics({ limit }) {
  const clinics = await Clinic.find({ verificationStatus: 'verified', featuredRank: { $ne: null } }).sort({ featuredRank: 1 }).limit(limit).lean();
  return summariesFor(clinics);
}

/** May this user see a clinic that is not verified yet? (admins; the clinic's own staff) */
const canSeeUnlisted = (viewer, clinic) => viewer && (viewer.role === ROLES.ADMIN || ([ROLES.CLINIC, ROLES.DOCTOR].includes(viewer.role) && viewer.clinicId === clinic._id));
/** Verification records (documents, decisions, owner account) are for admins and the clinic's own manager only. */
const canSeeVerification = (viewer, clinic) => viewer && (viewer.role === ROLES.ADMIN || (viewer.role === ROLES.CLINIC && viewer.clinicId === clinic._id));
const VERIFICATION_FIELDS = ['ownerId', 'documents', 'submittedAt', 'verifiedByAdminId', 'rejectionReason'];

/** The clinic's own manager (clinic role); admins pass when `allowAdmin`. */
function assertClinicManager(user, clinicId, { allowAdmin = false } = {}) {
  if (user?.role === ROLES.CLINIC && user.clinicId === clinicId) return;
  if (allowAdmin && user?.role === ROLES.ADMIN) return;
  throw forbidden('Only this clinic’s team can do that.');
}

/** GET /clinics/:id — profile with menu, specialists, published reviews and the next free time. */
export async function getClinicById(id, { viewer } = {}) {
  const clinic = await Clinic.findById(id).lean();
  if (!clinic || (clinic.verificationStatus !== 'verified' && !canSeeUnlisted(viewer, clinic))) throw notFound('Clinic');

  const [[summary], services, doctors, reviews, nextSlots] = await Promise.all([
    summariesFor([clinic]),
    ClinicService.find({ clinicId: id, ...LISTED }).sort(LISTING_ORDER).lean(),
    Doctor.find({ clinicIds: id, status: 'active' }).sort(LISTING_ORDER).lean(),
    Review.find({ clinicId: id, status: 'approved' }).sort({ createdAt: -1 }).lean(),
    nextAvailableByClinic([clinic]),
  ]);
  const [treatments, doctorStats, authors] = await Promise.all([
    Treatment.find({ _id: { $in: services.map((service) => service.treatmentId) } }).lean(),
    ratingStatsBy('doctorId', doctors.map((doctor) => doctor._id)),
    User.find({ _id: { $in: reviews.map((review) => review.userId) } }).select('name avatar district').lean(),
  ]);
  const treatmentsById = new Map(treatments.map((treatment) => [treatment._id, treatment]));
  const authorsById = new Map(authors.map((author) => [author._id, author]));
  const doctorsById = new Map(doctors.map((doctor) => [doctor._id, doctor]));
  const profile = plain(clinic);
  if (!canSeeVerification(viewer, clinic)) VERIFICATION_FIELDS.forEach((field) => delete profile[field]);

  return {
    ...profile,
    // Summary last: its derived values (ratings, counts) win over stored fields.
    ...summary,
    services: services.map((service) => clinicServiceView(service, treatmentsById.get(service.treatmentId))),
    doctors: doctors.map((doctor) => doctorSummary(doctor, { stats: doctorStats.get(doctor._id), clinic })),
    reviews: reviews.map((review) => reviewView(review, { author: authorsById.get(review.userId), doctor: doctorsById.get(review.doctorId), clinic })),
    nextAvailable: nextSlots.get(clinic._id) ?? null,
  };
}

// ── Menu (clinic listings) ────────────────────────────────────────────────

/** Listing view with its specialists (the clinic services page and the booking steps). */
async function serviceViewsWithDoctors(services) {
  const [treatments, doctors] = await Promise.all([
    Treatment.find({ _id: { $in: [...new Set(services.map((service) => service.treatmentId))] } }).lean(),
    Doctor.find({ _id: { $in: [...new Set(services.flatMap((service) => service.doctorIds))] } }).lean(),
  ]);
  const [stats, clinics] = await Promise.all([
    ratingStatsBy('doctorId', doctors.map((doc) => doc._id)),
    Clinic.find({ _id: { $in: [...new Set(doctors.map((doc) => doc.primaryClinicId).filter(Boolean))] } }).select('name districtLabel').lean(),
  ]);
  const treatmentsById = new Map(treatments.map((item) => [item._id, item]));
  const doctorsById = new Map(doctors.map((item) => [item._id, item]));
  const clinicsById = new Map(clinics.map((item) => [item._id, item]));
  return services.map((service) => ({
    ...clinicServiceView(service, treatmentsById.get(service.treatmentId)),
    doctors: service.doctorIds
      .map((id) => doctorsById.get(id))
      .filter(Boolean)
      .map((doc) => doctorSummary(doc, { stats: stats.get(doc._id), clinic: clinicsById.get(doc.primaryClinicId) })),
  }));
}

/** GET /clinics/:id/services — the menu; paused listings only for the clinic's own team. */
export async function getClinicServices(viewer, clinicId, { includeUnavailable }) {
  const clinic = await Clinic.findById(clinicId).select('verificationStatus').lean();
  if (!clinic || (clinic.verificationStatus !== 'verified' && !canSeeUnlisted(viewer, clinic))) throw notFound('Clinic');
  const team = canSeeUnlisted(viewer, clinic);
  const services = await ClinicService.find({ clinicId, isArchived: false, ...(includeUnavailable && team ? {} : { isAvailable: true }) }).sort(LISTING_ORDER).lean();
  return serviceViewsWithDoctors(services);
}

const SERVICE_FIELDS = ['treatmentId', 'title', 'shortTitle', 'tag', 'description', 'priceMin', 'priceMax', 'priceNote', 'durationMinutes', 'doctorIds'];

async function assertClinicDoctors(clinicId, doctorIds = []) {
  if (!doctorIds.length) return;
  const found = await Doctor.find({ _id: { $in: doctorIds }, clinicIds: clinicId }).select('_id').lean();
  if (found.length !== new Set(doctorIds).size) throw badRequest('Assign specialists from your own clinic.', { doctorIds: 'One of these specialists does not work at this clinic.' });
}

/**
 * POST /clinics/:id/services and PATCH /clinics/:id/services/:serviceId.
 * One listing per catalog treatment; prices ≥ 1 SAR with max ≥ min; the
 * assigned specialists must work at this clinic. Existing bookings keep the
 * price and duration they were booked with.
 */
export async function saveClinicService(user, clinicId, serviceId, input) {
  assertClinicManager(user, clinicId);
  const fields = Object.fromEntries(SERVICE_FIELDS.filter((key) => input[key] !== undefined).map((key) => [key, input[key]]));
  const existing = serviceId ? await ClinicService.findOne({ _id: serviceId, clinicId, isArchived: false }) : null;
  if (serviceId && !existing) throw notFound('Treatment listing');
  if (fields.treatmentId && !(await Treatment.exists({ _id: fields.treatmentId }))) throw badRequest('Choose the treatment from the catalog.', { treatmentId: 'Unknown treatment.' });
  const treatmentId = fields.treatmentId ?? existing?.treatmentId;
  if (existing && fields.treatmentId && fields.treatmentId !== existing.treatmentId && (await Appointment.exists({ clinicServiceId: serviceId }))) {
    throw conflict('This listing already has bookings, so its treatment cannot change. Add a new listing instead.');
  }
  const duplicate = await ClinicService.exists({ clinicId, treatmentId, isArchived: false, ...(serviceId ? { _id: { $ne: serviceId } } : {}) });
  if (duplicate) throw conflict('This treatment is already on your menu. Edit the existing listing instead.');
  await assertClinicDoctors(clinicId, fields.doctorIds);

  let saved;
  if (existing) {
    existing.set(fields);
    if (fields.title && !fields.shortTitle) existing.shortTitle = existing.shortTitle || fields.title;
    saved = await existing.save();
  } else {
    saved = await ClinicService.create({ highlights: [{ icon: 'zap', label: 'Doctor Performed' }], doctorIds: [], isAvailable: true, currency: 'SAR', ...fields, clinicId, shortTitle: fields.shortTitle || fields.title });
  }
  const treatment = await Treatment.findById(saved.treatmentId).lean();
  return clinicServiceView(raw(saved), treatment);
}

/** The listing and a check that `user` manages its clinic. */
async function managedService(user, serviceId) {
  const service = await ClinicService.findOne({ _id: serviceId, isArchived: false }).lean();
  if (!service || !(user.role === ROLES.CLINIC && user.clinicId === service.clinicId)) throw notFound('Treatment listing');
  return service;
}

/**
 * DELETE /clinic-services/:id — blocked while an active booking today or later
 * still needs it; listings with past visits are archived (kept for history).
 */
export async function deleteClinicService(user, serviceId) {
  const service = await managedService(user, serviceId);
  const blocking = await blockingAppointments({ clinicServiceId: serviceId });
  if (blocking.length) throw conflict(`This treatment still has ${describeBlockingAppointments(blocking)}. Pause it to stop new bookings, and remove it once those visits are finished.`);
  if (await Appointment.exists({ clinicServiceId: serviceId })) {
    await ClinicService.updateOne({ _id: service._id }, { $set: { isArchived: true, isAvailable: false, archivedAt: clockNow() } });
  } else {
    await ClinicService.deleteOne({ _id: service._id });
  }
  return { id: serviceId };
}

/** PATCH /clinic-services/:id — pause or resume new bookings (existing bookings are kept). */
export async function setServiceAvailability(user, serviceId, isAvailable) {
  const service = await managedService(user, serviceId);
  const updated = await ClinicService.findByIdAndUpdate(service._id, { $set: { isAvailable } }, { new: true, lean: true });
  return clinicServiceView(updated, await Treatment.findById(updated.treatmentId).lean());
}

// ── Clinic portal ─────────────────────────────────────────────────────────

const PROFILE_FEATURES = ['instantConfirmation', 'weekend', 'femaleDermatologists', 'vipLounge', 'valet'];

/**
 * PATCH /clinics/:id — the clinic's public profile. Verification data
 * (licences, status, documents) and the MOH badge are not editable here.
 * Opening-hour changes apply to new bookings; existing bookings are kept.
 */
export async function updateClinicProfile(user, clinicId, patch) {
  assertClinicManager(user, clinicId);
  const clinic = await Clinic.findById(clinicId);
  if (!clinic) throw notFound('Clinic');
  const { features, districtId, districtLabel, ...rest } = patch;
  clinic.set(rest);
  if (districtId) {
    const moved = districtId !== clinic.districtId;
    clinic.districtId = districtId;
    if (districtLabel) clinic.districtLabel = districtLabel;
    else if (moved) clinic.districtLabel = districtName(districtId);
  }
  if (features) PROFILE_FEATURES.forEach((key) => features[key] !== undefined && clinic.set(`features.${key}`, Boolean(features[key])));
  await clinic.save();
  return plain(raw(clinic));
}

/** "In Session (Suite 2)" / "Available (Next in 40m)" / "Off today" — the dashboard specialists panel. */
function specialistState({ session, next, works, nowMinutes }) {
  if (session) return { tone: 'primary', label: `In Session (${(session.suite ?? 'Suite').split(' (')[0]})`, action: 'Queue' };
  if (next) {
    const minutes = slotToMinutes(fromScheduledAt(next.scheduledAt).slot) - nowMinutes;
    return { tone: 'secondary', label: minutes > 0 ? `Available (Next in ${minutes >= 60 ? `${Math.round(minutes / 60)}h` : `${minutes}m`})` : 'Patient waiting', action: 'Manage' };
  }
  if (works) return { tone: 'secondary', label: 'Available for walk-ins', action: 'Manage' };
  return { tone: 'outline', label: 'Off today', action: 'Open' };
}

/**
 * Weekly suite utilisation from real bookings: for each suite and each of the
 * last six open days, booked minutes ÷ opening minutes. (The mock shows
 * illustrative figures; the API reports measured ones.)
 */
async function utilization(clinic) {
  const days = [];
  let cursor = todayKey();
  while (days.length < 6) {
    if (!(clinic.openingHours.closedDays ?? []).includes(dayOfWeek(cursor))) days.unshift(cursor);
    cursor = addDays(cursor, -1);
  }
  const openMinutes = Math.max(1, slotToMinutes(clinic.openingHours.close) - slotToMinutes(clinic.openingHours.open));
  const visits = await Appointment.find({ clinicId: clinic._id, status: { $ne: 'cancelled' }, scheduledAt: { $gte: dayBounds(days[0]).start, $lt: dayBounds(days.at(-1)).end } })
    .select('suite scheduledAt durationMinutes')
    .lean();
  const rows = (clinic.suites ?? []).map((suite) => ({
    suite,
    values: days.map((dateKey) => {
      const minutes = visits.filter((apt) => apt.suite === suite && fromScheduledAt(apt.scheduledAt).dateKey === dateKey).reduce((sum, apt) => sum + apt.durationMinutes, 0);
      return Math.min(100, Math.round((minutes / openMinutes) * 100));
    }),
  }));
  const peak = rows.reduce(
    (best, row) => {
      const average = row.values.reduce((sum, value) => sum + value, 0) / row.values.length;
      return average > best.average ? { suite: row.suite, average } : best;
    },
    { suite: null, average: 0 },
  );
  return { days, rows, insight: peak.suite ? `${peak.suite} averages ${Math.round(peak.average)}% capacity this week.` : '' };
}

/** GET /clinics/:id/dashboard — today's queue, requests, revenue, occupancy, team status, reviews. */
export async function getClinicDashboard(user, clinicId) {
  assertClinicManager(user, clinicId, { allowAdmin: true });
  const clinic = await Clinic.findById(clinicId).lean();
  if (!clinic) throw notFound('Clinic');
  const now = clockNow();
  const today = todayKey(now);
  const yesterday = addDays(today, -1);
  const onDay = (dateKey) => Appointment.find({ clinicId, status: { $ne: 'cancelled' }, scheduledAt: { $gte: dayBounds(dateKey).start, $lt: dayBounds(dateKey).end } }).sort({ scheduledAt: 1, _id: 1 }).lean();
  const [todays, yesterdays, incoming, doctors, reviews] = await Promise.all([
    onDay(today),
    onDay(yesterday),
    Appointment.find({ clinicId, status: 'pending' }).sort({ scheduledAt: 1, _id: 1 }).lean(),
    Doctor.find({ clinicIds: clinicId, status: 'active' }).sort(LISTING_ORDER).lean(),
    Review.find({ clinicId, status: 'approved' }).sort({ createdAt: -1, _id: 1 }).lean(),
  ]);
  const doctorIds = doctors.map((doc) => doc._id);
  const [schedules, leaves, doctorStats, clinicStats, nextSlots, util] = await Promise.all([
    DoctorSchedule.find({ clinicId, doctorId: { $in: doctorIds } }).lean(),
    DoctorLeave.find({ doctorId: { $in: doctorIds }, startDate: { $lte: today }, endDate: { $gte: today } }).lean(),
    ratingStatsBy('doctorId', doctorIds),
    ratingStatsBy('clinicId', [clinicId]),
    nextAvailableByClinic([clinic]),
    utilization(clinic),
  ]);
  const dow = dayOfWeek(today);
  const closedToday = (clinic.openingHours.closedDays ?? []).includes(dow);
  const blocksToday = (doctorId) => (closedToday || leaves.some((leave) => leave.doctorId === doctorId) ? [] : (schedules.find((row) => row.doctorId === doctorId)?.blocks ?? []).filter((block) => block.dayOfWeek === dow));
  const workingToday = doctors.filter((doc) => blocksToday(doc._id).length > 0);
  const capacityMinutes = Math.max(1, workingToday.reduce((sum, doc) => sum + blocksToday(doc._id).reduce((total, block) => total + slotToMinutes(block.end) - slotToMinutes(block.start), 0), 0));
  const bookedMinutes = todays.reduce((sum, apt) => sum + apt.durationMinutes, 0);
  const revenue = (list) => list.reduce((sum, apt) => sum + apt.priceCharged, 0);
  const nowMinutes = minutesOfDay(now);
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);

  const specialists = doctors.map((doc) => {
    const session = todays.find((apt) => apt.doctorId === doc._id && apt.status === 'in_session');
    const next = todays.find((apt) => apt.doctorId === doc._id && ['confirmed', 'checked_in'].includes(apt.status) && slotToMinutes(fromScheduledAt(apt.scheduledAt).slot) >= nowMinutes);
    return { ...doctorSummary(doc, { stats: doctorStats.get(doc._id), clinic }), state: specialistState({ session, next, works: workingToday.includes(doc), nowMinutes }) };
  });

  const [[summary], queue, incomingViews, reviewList] = await Promise.all([summariesFor([clinic]), appointmentViews(todays), appointmentViews(incoming), reviewViews(reviews.slice(0, 3))]);
  return {
    clinic: summary,
    date: today,
    metrics: {
      todaysAppointments: {
        total: todays.length,
        confirmed: todays.filter((apt) => ['confirmed', 'rescheduled'].includes(apt.status)).length,
        active: todays.filter((apt) => ['checked_in', 'in_session'].includes(apt.status)).length,
        done: todays.filter((apt) => apt.status === 'completed').length,
      },
      revenue: { today: revenue(todays), yesterday: revenue(yesterdays) },
      occupancy: { percent: Math.min(100, Math.round((bookedMinutes / capacityMinutes) * 100)), activeDoctors: workingToday.length, totalDoctors: doctors.length },
      satisfaction: { rating: clinicStats.get(clinicId).rating, newReviews: reviews.filter((review) => review.createdAt >= weekAgo).length },
    },
    queue,
    incoming: incomingViews,
    specialists,
    reviews: reviewList,
    utilization: util,
    nextAvailable: nextSlots.get(clinicId) ?? null,
  };
}

// ── Registration & verification (FR-3) ───────────────────────────────────

/**
 * POST /clinics/register — creates the owner account (clinic role, hashed
 * password) and a PENDING clinic that stays hidden until an admin verifies it.
 * Without multi-document transactions, the owner is removed again if the
 * clinic cannot be created. Documents are recorded as metadata (file name,
 * size); file storage is not part of this phase.
 */
export async function registerClinic(input) {
  const email = input.email.toLowerCase();
  const [emailTaken, phoneTaken, licenseTaken] = await Promise.all([
    User.exists({ email }),
    User.exists({ phone: input.mobile }),
    Clinic.exists({ licenseNumber: input.mohLicense }).collation({ locale: 'en', strength: 2 }),
  ]);
  if (emailTaken || phoneTaken || licenseTaken) {
    throw badRequest(licenseTaken && !emailTaken ? 'This MOH license is already registered on the platform.' : 'An account with this email already exists.', {
      ...(emailTaken && { email: 'This email is already registered.' }),
      ...(phoneTaken && { mobile: 'This mobile number is already registered.' }),
      ...(licenseTaken && { mohLicense: 'License number must be unique.' }),
    });
  }
  const clinicId = newId('clinic');
  const owner = await User.create({
    name: input.directorName,
    email,
    phone: input.mobile,
    passwordHash: await hashPassword(input.password),
    role: ROLES.CLINIC,
    clinicId,
    jobTitle: 'Medical Director',
  });
  try {
    const at = clockNow();
    const clinic = await Clinic.create({
      _id: clinicId,
      name: input.nameEn,
      nameAr: input.nameAr,
      category: input.specialtyLabel,
      shortDescription: `${input.specialtyLabel} clinic in ${input.districtName}, Riyadh.`,
      description: `${input.nameEn} is a ${input.specialtyLabel.toLowerCase()} clinic in ${input.districtName}, Riyadh, licensed by the Saudi Ministry of Health.`,
      philosophyTitle: `About ${input.nameEn}`,
      districtId: input.district,
      districtLabel: input.districtName,
      address: input.address,
      latitude: 24.7136,
      longitude: 46.6753,
      contactNo: input.mobile,
      whatsapp: input.mobile.replace('+', ''),
      licenseNumber: input.mohLicense,
      crNumber: input.crNumber,
      scfhsLicense: input.scfhsLicense,
      documents: input.documents,
      verificationStatus: 'pending',
      submittedAt: at,
      ownerId: owner._id,
      teamSize: 1,
      teamLabel: 'Doctors',
      startingPrice: 500,
      tags: [input.specialtyLabel],
      amenities: input.amenities,
      features: {
        mohLicensed: true,
        vipLounge: input.amenities.includes('privateLounges'),
        valet: input.amenities.includes('valet'),
        femaleDermatologists: input.amenities.includes('femaleWing'),
        weekend: false,
        instantConfirmation: false,
      },
      languages: ['Arabic', 'English'],
      openingHours: { open: '10:00', close: '22:00', closedDays: [5] },
      suites: ['Suite 1'],
      coverImage: '/media/clinics/new-clinic-placeholder.svg',
    });
    return { clinicId: clinic._id, status: clinic.verificationStatus };
  } catch (error) {
    await User.deleteOne({ _id: owner._id });
    throw error;
  }
}

/** GET /admin/clinics — applications and listed clinics, newest submission first. */
export async function adminClinics({ status, q }) {
  const filter = status === 'all' ? {} : { verificationStatus: status };
  if (q) {
    const pattern = new RegExp(escapeRegExp(q), 'i');
    filter.$or = [{ name: pattern }, { licenseNumber: pattern }, { districtLabel: pattern }];
  }
  const clinics = (await Clinic.find(filter).lean()).sort((a, b) => (b.submittedAt ?? b.createdAt) - (a.submittedAt ?? a.createdAt));
  const [summaries, owners] = await Promise.all([summariesFor(clinics), User.find({ _id: { $in: clinics.map((clinic) => clinic.ownerId) } }).select('name email').lean()]);
  const ownersById = new Map(owners.map((owner) => [owner._id, owner]));
  return clinics.map((clinic, index) => {
    const owner = ownersById.get(clinic.ownerId);
    return {
      ...summaries[index],
      crNumber: clinic.crNumber,
      contactNo: clinic.contactNo,
      documents: clinic.documents ?? [],
      submittedAt: clinic.submittedAt ?? clinic.createdAt,
      verifiedAt: clinic.verifiedAt,
      rejectionReason: clinic.rejectionReason ?? null,
      owner: owner ? { id: owner._id, name: owner.name, email: owner.email } : null,
    };
  });
}

/** PATCH /admin/clinics/:id/status — admin verification decision (FR-3). */
export async function setClinicStatus(clinicId, { status, reason }, admin) {
  if (!CLINIC_STATUSES.includes(status)) throw badRequest('Unknown verification status.', { status: 'Unknown status.' });
  const clinic = await Clinic.findById(clinicId);
  if (!clinic) throw notFound('Clinic');
  clinic.verificationStatus = status;
  clinic.rejectionReason = status === 'rejected' ? reason : null;
  if (status === 'verified') {
    clinic.verifiedAt = new Date();
    clinic.verifiedByAdminId = admin._id;
  }
  await clinic.save();
  const [summary] = await summariesFor([raw(clinic)]);
  return { ...summary, rejectionReason: clinic.rejectionReason, verifiedAt: clinic.verifiedAt };
}

