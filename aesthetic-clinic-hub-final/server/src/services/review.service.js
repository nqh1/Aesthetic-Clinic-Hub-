import { REVIEW_STATUSES, ROLES } from '../constants/domain.js';
import { Appointment, Clinic, ClinicService, Doctor, Review, User } from '../models/index.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/ApiError.js';
import { paginateArray } from '../utils/pagination.js';
import { reviewView } from './views.js';

/**
 * Reviews & ratings (FR-8). A review needs the patient's own COMPLETED
 * appointment (one review per visit, unique index), is published only after
 * moderation, and ratings are always derived from approved reviews
 * (services/ratings.js) — moderating a review updates every rating at once.
 */

const byId = (rows) => new Map(rows.map((row) => [row._id, row]));
const newest = { createdAt: -1, _id: 1 };

/** Batched presenter (author, doctor and clinic summaries). */
export async function reviewViews(reviews) {
  if (reviews.length === 0) return [];
  const [users, doctors, clinics] = await Promise.all([
    User.find({ _id: { $in: [...new Set(reviews.map((r) => r.userId))] } }).select('name avatar district').lean(),
    Doctor.find({ _id: { $in: [...new Set(reviews.map((r) => r.doctorId).filter(Boolean))] } }).select('name').lean(),
    Clinic.find({ _id: { $in: [...new Set(reviews.map((r) => r.clinicId))] } }).select('name districtLabel').lean(),
  ]);
  const maps = { users: byId(users), doctors: byId(doctors), clinics: byId(clinics) };
  return reviews.map((review) => reviewView(review, { author: maps.users.get(review.userId), doctor: maps.doctors.get(review.doctorId), clinic: maps.clinics.get(review.clinicId) }));
}

/** GET /reviews/featured — curated, published reviews for the home page, newest first. */
export async function featuredReviews({ limit }) {
  return reviewViews(await Review.find({ featured: true, status: 'approved' }).sort(newest).limit(limit).lean());
}

const isClinicTeam = (user, clinicId) => user && ((user.role === ROLES.CLINIC && user.clinicId === clinicId) || user.role === ROLES.ADMIN);

/**
 * GET /clinics/:id/reviews — published reviews for everyone; the clinic's
 * own staff (and admins) may also list reviews still in moderation.
 */
export async function clinicReviews(viewer, clinicId, { status, rating, page, pageSize }) {
  const effectiveStatus = isClinicTeam(viewer, clinicId) ? status : 'approved';
  const filter = { clinicId, ...(effectiveStatus !== 'all' ? { status: effectiveStatus } : {}), ...(rating !== 'all' ? { rating: Number(rating) } : {}) };
  const [rows, approved] = await Promise.all([Review.find(filter).sort(newest).lean(), Review.find({ clinicId, status: 'approved' }).select('rating reply').lean()]);
  const distribution = [5, 4, 3, 2, 1].map((stars) => ({ stars, count: approved.filter((review) => review.rating === stars).length }));
  return { ...paginateArray(await reviewViews(rows), { page, pageSize }), distribution, awaitingReply: approved.filter((review) => !review.reply).length };
}

/** GET /me/reviews */
export async function patientReviews(user) {
  return reviewViews(await Review.find({ userId: user._id }).sort(newest).lean());
}

/** GET /me/reviewable-appointments — completed visits without a review yet (FR-8 precondition). */
export async function reviewableAppointments(user) {
  const reviewed = (await Review.find({ userId: user._id }).select('appointmentId').lean()).map((review) => review.appointmentId);
  const appointments = await Appointment.find({ userId: user._id, status: 'completed', _id: { $nin: reviewed } }).sort({ scheduledAt: -1 }).lean();
  const [clinics, services, doctors] = await Promise.all([
    Clinic.find({ _id: { $in: appointments.map((a) => a.clinicId) } }).select('name').lean(),
    ClinicService.find({ _id: { $in: appointments.map((a) => a.clinicServiceId) } }).select('shortTitle title').lean(),
    Doctor.find({ _id: { $in: appointments.map((a) => a.doctorId) } }).select('name').lean(),
  ]);
  const maps = { clinics: byId(clinics), services: byId(services), doctors: byId(doctors) };
  return appointments.map((apt) => ({
    id: apt._id,
    scheduledAt: apt.scheduledAt,
    clinicName: maps.clinics.get(apt.clinicId)?.name,
    serviceTitle: maps.services.get(apt.clinicServiceId)?.shortTitle ?? maps.services.get(apt.clinicServiceId)?.title,
    doctorName: maps.doctors.get(apt.doctorId)?.name,
  }));
}

/** POST /reviews — the patient's own completed visit, once. Starts "pending" (moderated before it is public). */
export async function createReview(user, { appointmentId, rating, subRatings, description }) {
  if (user.role !== ROLES.PATIENT) throw forbidden('Only patients can review their visits.');
  const appointment = await Appointment.findOne({ _id: appointmentId, userId: user._id }).lean();
  if (!appointment) throw notFound('Appointment');
  if (appointment.status !== 'completed') throw badRequest('Reviews open once your appointment is completed.');
  if (await Review.exists({ appointmentId, userId: user._id })) throw conflict('You have already reviewed this visit.');
  const service = await ClinicService.findById(appointment.clinicServiceId).select('shortTitle title').lean();
  try {
    const review = await Review.create({
      appointmentId,
      clinicId: appointment.clinicId,
      doctorId: appointment.doctorId,
      userId: user._id,
      rating,
      subRatings,
      treatmentLabel: service?.shortTitle ?? service?.title ?? '',
      description,
      isVerifiedPatient: true,
      status: 'pending',
    });
    return (await reviewViews([review.toObject({ transform: false, virtuals: false, versionKey: false })]))[0];
  } catch (error) {
    // Two submissions at once: the unique (appointmentId, userId) index lets only one through.
    if (error?.code === 11000) throw conflict('You have already reviewed this visit.');
    throw error;
  }
}

/** POST /reviews/:id/reply — the clinic's public answer (one per review), on published reviews of its own clinic. */
export async function replyToReview(user, reviewId, { text }) {
  const review = await Review.findById(reviewId).lean();
  if (!review || !(user.role === ROLES.CLINIC && user.clinicId === review.clinicId)) throw notFound('Review');
  if (review.status !== 'approved') throw badRequest('Only published reviews can be answered.');
  const clinic = await Clinic.findById(review.clinicId).select('name').lean();
  const updated = await Review.findOneAndUpdate(
    { _id: reviewId, reply: null },
    { $set: { reply: { text, authorName: `${clinic?.name ?? 'Clinic'} Manager`, createdAt: new Date() } } },
    { new: true, runValidators: true, lean: true },
  );
  if (!updated) throw conflict('This review already has a public reply.');
  return (await reviewViews([updated]))[0];
}

/** GET /admin/reviews — moderation queue with per-status counts. */
export async function adminReviews({ status, q }) {
  const needle = q.trim().toLowerCase();
  const views = (await reviewViews(await Review.find(status === 'all' ? {} : { status }).sort(newest).lean())).filter(
    (review) => !needle || `${review.author.name} ${review.clinic?.name} ${review.description}`.toLowerCase().includes(needle),
  );
  const grouped = await Review.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]);
  const counts = Object.fromEntries(grouped.map((row) => [row._id, row.count]));
  return { items: views, counts: { all: grouped.reduce((sum, row) => sum + row.count, 0), ...counts } };
}

/** PATCH /admin/reviews/:id/status — publish or reject; derived ratings follow automatically. */
export async function moderateReview(reviewId, status) {
  if (!REVIEW_STATUSES.includes(status)) throw badRequest('Unknown review status.', { status: 'Unknown status.' });
  const updated = await Review.findByIdAndUpdate(reviewId, { $set: { status } }, { new: true, runValidators: true, lean: true });
  if (!updated) throw notFound('Review');
  return (await reviewViews([updated]))[0];
}
