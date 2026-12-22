import { ROLE_VALUES } from '../constants/domain.js';
import { Appointment, Clinic, Doctor, Review, SavedClinic, User } from '../models/index.js';
import { badRequest, notFound } from '../utils/ApiError.js';
import { pageOf, pageWindow } from '../utils/pagination.js';
import { escapeRegExp } from '../utils/text.js';
import { dayBounds, todayKey } from '../utils/time.js';
import { clinicSummaries } from './clinic.service.js';
import { reviewViews } from './review.service.js';
import { publicUser } from './views.js';

/** Saved clinics (signed-in account) and admin user management. */

/** GET /me/saved-clinics — clinic ids, oldest first (the frontend favorites store keeps ids). */
export async function getSavedClinicIds(userId) {
  const rows = await SavedClinic.find({ userId }).sort({ createdAt: 1 }).select('clinicId').lean();
  return rows.map((row) => row.clinicId);
}

/** PUT /me/saved-clinics/:clinicId — idempotent. */
export async function saveClinic(userId, clinicId) {
  if (!(await Clinic.exists({ _id: clinicId }))) throw notFound('Clinic');
  await SavedClinic.updateOne({ userId, clinicId }, { $setOnInsert: { userId, clinicId } }, { upsert: true });
  return { clinicId, saved: true };
}

/** DELETE /me/saved-clinics/:clinicId — idempotent. */
export async function removeSavedClinic(userId, clinicId) {
  await SavedClinic.deleteOne({ userId, clinicId });
  return { clinicId, saved: false };
}

/** GET /admin/users — paginated, with per-role counts (same shape as the mock). */
export async function listUsers({ role, status, q, page, pageSize }) {
  const filter = {};
  if (role !== 'all') filter.role = role;
  if (status !== 'all') filter.status = status;
  if (q) {
    const pattern = new RegExp(escapeRegExp(q), 'i');
    filter.$or = [{ name: pattern }, { email: pattern }, { phone: pattern }];
  }
  const window = pageWindow({ page, pageSize });
  const [total, roleCounts, totalUsers] = await Promise.all([
    User.countDocuments(filter),
    User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
    User.estimatedDocumentCount(),
  ]);
  const totalPages = Math.max(1, Math.ceil(total / window.pageSize));
  const current = Math.min(window.page, totalPages);
  const users = await User.find(filter)
    .sort({ createdAt: -1, name: 1, _id: 1 })
    .skip((current - 1) * window.pageSize)
    .limit(window.limit)
    .lean();

  const ids = users.map((user) => user._id);
  const [clinics, appointmentCounts] = await Promise.all([
    Clinic.find({ _id: { $in: users.map((user) => user.clinicId).filter(Boolean) } }).select('name').lean(),
    Appointment.aggregate([{ $match: { userId: { $in: ids } } }, { $group: { _id: '$userId', count: { $sum: 1 } } }]),
  ]);
  const clinicNames = new Map(clinics.map((clinic) => [clinic._id, clinic.name]));
  const appointmentsBy = new Map(appointmentCounts.map((row) => [row._id, row.count]));
  const counts = ROLE_VALUES.reduce((acc, value) => ({ ...acc, [value]: roleCounts.find((row) => row._id === value)?.count ?? 0 }), { all: totalUsers });

  const items = users.map((user) => ({
    ...publicUser(user),
    clinicName: user.clinicId ? clinicNames.get(user.clinicId) ?? null : null,
    appointmentCount: appointmentsBy.get(user._id) ?? 0,
  }));
  return { ...pageOf(items, total, { page: current, pageSize: window.pageSize }), counts };
}

/**
 * PATCH /admin/users/:id/status. Suspending also ends the user's sessions
 * (tokenVersion bump). Admins cannot change their own status.
 */
export async function setUserStatus(userId, status, admin) {
  if (userId === admin._id) throw badRequest('You cannot change the status of your own account.', { status: 'Not allowed for your own account.' });
  const update = status === 'suspended' ? { status, $inc: { tokenVersion: 1 } } : { status };
  const user = await User.findByIdAndUpdate(userId, update, { new: true, runValidators: true }).lean();
  if (!user) throw notFound('User');
  return publicUser(user);
}

/** GET /admin/overview — platform figures, verification queue, moderation queue, top clinics, newest users. */
export async function adminOverview() {
  // This Riyadh calendar month: [first day 00:00, first day of next month 00:00).
  const [year, month] = todayKey().split('-').map(Number);
  const firstOf = (y, m) => `${y}-${String(m).padStart(2, '0')}-01`;
  const monthStart = dayBounds(firstOf(year, month)).start;
  const nextMonth = dayBounds(month === 12 ? firstOf(year + 1, 1) : firstOf(year, month + 1)).start;
  const [clinics, statusRows, completedValue, thisMonth, patients, doctors, pendingReviews, recentUsers, bookingsByClinic] = await Promise.all([
    Clinic.find().lean(),
    Appointment.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Appointment.aggregate([{ $match: { status: 'completed' } }, { $group: { _id: null, total: { $sum: '$priceCharged' } } }]),
    Appointment.countDocuments({ scheduledAt: { $gte: monthStart, $lt: nextMonth } }),
    User.countDocuments({ role: 'patient' }),
    Doctor.countDocuments({ status: 'active' }),
    Review.find({ status: 'pending' }).sort({ createdAt: -1, _id: 1 }).lean(),
    User.find().sort({ createdAt: -1, name: 1, _id: 1 }).limit(5).lean(),
    Appointment.aggregate([{ $group: { _id: '$clinicId', count: { $sum: 1 } } }]),
  ]);
  const statusCount = Object.fromEntries(statusRows.map((row) => [row._id, row.count]));
  const pendingClinics = clinics.filter((clinic) => clinic.verificationStatus === 'pending');
  const verified = clinics.filter((clinic) => clinic.verificationStatus === 'verified');
  const [pendingSummaries, verifiedSummaries, moderationQueue] = await Promise.all([clinicSummaries(pendingClinics), clinicSummaries(verified), reviewViews(pendingReviews)]);
  const bookings = new Map(bookingsByClinic.map((row) => [row._id, row.count]));
  return {
    metrics: {
      verifiedClinics: verified.length,
      pendingClinics: pendingClinics.length,
      patients,
      doctors,
      appointmentsThisMonth: thisMonth,
      pendingReviews: pendingReviews.length,
      completedValue: completedValue[0]?.total ?? 0,
    },
    statusBreakdown: ['pending', 'confirmed', 'completed', 'cancelled', 'no_show'].map((status) => ({ status, count: statusCount[status] ?? 0 })),
    pendingClinics: pendingClinics.map((clinic, index) => ({ ...pendingSummaries[index], submittedAt: clinic.submittedAt, documents: clinic.documents ?? [] })),
    moderationQueue,
    topClinics: verifiedSummaries
      .map((summary) => ({ ...summary, bookings: bookings.get(summary.id) ?? 0 }))
      .sort((a, b) => b.rating - a.rating || b.reviewCount - a.reviewCount)
      .slice(0, 5),
    recentUsers: recentUsers.map(publicUser),
  };
}
