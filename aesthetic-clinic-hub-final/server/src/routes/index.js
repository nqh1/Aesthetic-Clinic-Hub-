import { Router } from 'express';
import * as account from '../controllers/account.controller.js';
import * as appointments from '../controllers/appointment.controller.js';
import * as auth from '../controllers/auth.controller.js';
import * as clinics from '../controllers/clinic.controller.js';
import * as doctors from '../controllers/doctor.controller.js';
import * as health from '../controllers/health.controller.js';
import * as reviews from '../controllers/review.controller.js';
import * as treatments from '../controllers/treatment.controller.js';
import { ROLES } from '../constants/domain.js';
import { authenticate, optionalAuth, passiveRequest, requireRole } from '../middleware/auth.js';
import { createRateLimitStore, rateLimit } from '../middleware/security.js';
import { validate } from '../middleware/validate.js';
import * as schemas from '../validators/schemas.js';

/**
 * REST routes (mounted at /api). Paths follow the endpoints the frontend
 * services already call (src/services/*.js). `npm run routes` prints this
 * table with each route's guards (see docs/backend-mapping.md §2).
 */
export function createApiRouter(config) {
  const router = Router();
  // Sign-in and registration are rate limited per IP (looser in tests so suites can run).
  // Counters live in memory (one instance) or in MongoDB (shared by every instance) — RATE_LIMIT_STORE.
  const store = createRateLimitStore(config);
  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: config.isTest ? 1000 : 20, keyPrefix: 'auth', store });
  // Booking submissions per IP (a person needs a handful; this stops scripted flooding).
  const bookingLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: config.isTest ? 1000 : 30, keyPrefix: 'booking', store });
  const id = validate({ params: schemas.idParam() });

  router.get('/health', health.health);
  router.get('/health/db', health.databaseHealth);

  router.post('/auth/login', authLimiter, validate({ body: schemas.loginBody }), auth.login);
  router.post('/auth/register/check', authLimiter, validate({ body: schemas.registerCheckBody }), auth.registerCheck);
  router.post('/auth/register', authLimiter, validate({ body: schemas.registerBody }), auth.register);
  router.post('/auth/logout', auth.logout);
  // The session check when the app starts is automatic: it never counts as activity (60-day inactivity rule).
  router.get('/auth/me', passiveRequest, authenticate, auth.me);
  router.post('/auth/forgot-password', authLimiter, validate({ body: schemas.forgotPasswordBody }), auth.forgotPassword);
  router.post('/auth/reset-password', authLimiter, validate({ body: schemas.resetPasswordBody }), auth.resetPassword);
  router.patch('/me', authenticate, validate({ body: schemas.profileBody }), auth.updateProfile);
  // Rate limited: a stolen session must not be able to guess the current password.
  router.patch('/me/password', authenticate, authLimiter, validate({ body: schemas.passwordChangeBody }), auth.changePassword);

  router.get('/specialties', clinics.specialties);
  // ── Treatment catalog & discovery ──
  router.get('/treatments', validate({ query: schemas.treatmentsQuery }), treatments.list);
  router.get('/treatments/popular', validate({ query: schemas.popularTreatmentsQuery }), treatments.popular);
  router.get('/treatments/:id', id, treatments.getById);
  router.get('/search/suggestions', validate({ query: schemas.suggestionsQuery }), treatments.suggestions);
  router.get('/recommendations', validate({ query: schemas.recommendationQuery }), treatments.recommend);
  router.get('/clinics', validate({ query: schemas.clinicSearchQuery }), clinics.search);
  router.get('/clinics/stats', clinics.stats);
  router.get('/clinics/featured', validate({ query: schemas.featuredQuery }), clinics.featured);
  router.post('/clinics/register', authLimiter, validate({ body: schemas.registerClinicBody }), clinics.register);
  router.get('/clinics/:id', optionalAuth, validate({ params: schemas.idParam() }), clinics.getById);
  const clinicParam = schemas.idParam('clinicId');
  router.get('/clinics/:clinicId/services', optionalAuth, validate({ params: clinicParam, query: schemas.clinicServicesQuery }), clinics.services);
  router.post('/clinics/:clinicId/services', authenticate, validate({ params: clinicParam, body: schemas.createServiceBody }), clinics.createService);
  router.patch('/clinics/:clinicId/services/:serviceId', authenticate, validate({ params: clinicParam.merge(schemas.idParam('serviceId')), body: schemas.updateServiceBody }), clinics.updateService);
  router.delete('/clinic-services/:id', authenticate, id, clinics.deleteService);
  router.patch('/clinic-services/:id', authenticate, validate({ params: schemas.idParam(), body: schemas.serviceAvailabilityBody }), clinics.serviceAvailability);
  router.patch('/clinics/:clinicId', authenticate, validate({ params: clinicParam, body: schemas.clinicProfileBody }), clinics.updateProfile);
  router.get('/clinics/:clinicId/dashboard', authenticate, validate({ params: clinicParam }), clinics.dashboard);

  // ── Doctors: directory, roster, schedules & leave, workstation ──
  const doctorParam = schemas.idParam('doctorId');
  router.get('/doctors', validate({ query: schemas.doctorsQuery }), doctors.list);
  router.get('/doctors/specializations', doctors.specializations);
  router.get('/doctors/:id', id, doctors.getById);
  router.patch('/doctors/:doctorId', authenticate, validate({ params: doctorParam, body: schemas.doctorProfileBody }), doctors.updateProfile);
  router.get('/doctors/:doctorId/dashboard', authenticate, validate({ params: doctorParam }), doctors.dashboard);
  router.get('/doctors/:doctorId/schedule', authenticate, validate({ params: doctorParam }), doctors.schedule);
  router.put('/doctors/:doctorId/schedule', authenticate, validate({ params: doctorParam, body: schemas.scheduleBody }), doctors.updateSchedule);
  router.post('/doctors/:doctorId/leave', authenticate, validate({ params: doctorParam, body: schemas.leaveBody }), doctors.addLeave);
  router.delete('/doctor-leave/:id', authenticate, id, doctors.removeLeave);
  router.get('/clinics/:clinicId/doctors', authenticate, validate({ params: clinicParam }), doctors.roster);
  router.post('/clinics/:clinicId/doctors', authenticate, validate({ params: clinicParam, body: schemas.clinicDoctorBody }), doctors.addToRoster);
  router.patch('/clinics/:clinicId/doctors/:doctorId', authenticate, validate({ params: clinicParam.merge(doctorParam), body: schemas.clinicDoctorBody }), doctors.updateOnRoster);
  router.delete('/clinics/:clinicId/doctors/:doctorId', authenticate, validate({ params: clinicParam.merge(doctorParam) }), doctors.removeFromRoster);
  router.get('/clinics/:clinicId/schedules', authenticate, validate({ params: clinicParam, query: schemas.clinicSchedulesQuery }), doctors.clinicSchedules);

  // ── Availability & booking (FR-5) ──
  router.get('/availability', validate({ query: schemas.availabilityMonthQuery }), appointments.month);
  router.get('/availability/slots', validate({ query: schemas.availabilitySlotsQuery }), appointments.slots);
  router.post('/appointments', authenticate, bookingLimiter, validate({ body: schemas.createAppointmentBody }), appointments.create);
  router.get('/me/appointments', authenticate, requireRole(ROLES.PATIENT), validate({ query: schemas.patientAppointmentsQuery }), appointments.mine);
  router.get('/appointments/:id', authenticate, id, appointments.getById);
  router.patch('/appointments/:id/cancel', authenticate, validate({ params: schemas.idParam(), body: schemas.cancelAppointmentBody }), appointments.cancel);
  router.patch('/appointments/:id/reschedule', authenticate, validate({ params: schemas.idParam(), body: schemas.newTimeBody }), appointments.reschedule);
  router.get('/appointments/:id/reschedule-slots', authenticate, validate({ params: schemas.idParam(), query: schemas.dateQuery }), appointments.rescheduleSlots);
  router.patch('/appointments/:id/proposal', authenticate, validate({ params: schemas.idParam(), body: schemas.proposalAnswerBody }), appointments.respond);
  // ── Clinic & doctor management (FR-6) ──
  router.patch('/appointments/:id/status', authenticate, validate({ params: schemas.idParam(), body: schemas.appointmentStatusBody }), appointments.setStatus);
  router.patch('/appointments/:id/propose', authenticate, validate({ params: schemas.idParam(), body: schemas.newTimeBody }), appointments.propose);
  router.get('/clinics/:clinicId/appointments', authenticate, validate({ params: schemas.idParam('clinicId'), query: schemas.appointmentQueueQuery }), appointments.clinicQueue);
  router.get('/clinics/:clinicId/patients', authenticate, validate({ params: schemas.idParam('clinicId') }), appointments.patientsForBooking);
  router.get('/doctors/:doctorId/appointments', authenticate, validate({ params: schemas.idParam('doctorId'), query: schemas.appointmentQueueQuery }), appointments.doctorQueue);

  // ── Reviews (FR-8) ──
  router.get('/reviews/featured', validate({ query: schemas.featuredQuery }), reviews.featured);
  router.get('/clinics/:clinicId/reviews', optionalAuth, validate({ params: schemas.idParam('clinicId'), query: schemas.clinicReviewsQuery }), reviews.forClinic);
  router.get('/me/reviews', authenticate, requireRole(ROLES.PATIENT), reviews.mine);
  router.get('/me/reviewable-appointments', authenticate, requireRole(ROLES.PATIENT), reviews.reviewable);
  router.post('/reviews', authenticate, validate({ body: schemas.createReviewBody }), reviews.create);
  router.post('/reviews/:id/reply', authenticate, validate({ params: schemas.idParam(), body: schemas.reviewReplyBody }), reviews.reply);

  // ── Notifications ──
  router.get('/me/notifications', authenticate, appointments.myNotifications);
  router.patch('/me/notifications/read', authenticate, appointments.markNotificationsRead);

  router.get('/me/saved-clinics', authenticate, account.savedClinicIds);
  router.put('/me/saved-clinics/:clinicId', authenticate, validate({ params: schemas.idParam('clinicId') }), account.saveClinic);
  router.delete('/me/saved-clinics/:clinicId', authenticate, validate({ params: schemas.idParam('clinicId') }), account.removeSavedClinic);

  const admin = Router();
  admin.use(authenticate, requireRole(ROLES.ADMIN));
  admin.get('/users', validate({ query: schemas.adminUsersQuery }), account.listUsers);
  admin.patch('/users/:id/status', validate({ params: schemas.idParam(), body: schemas.userStatusBody }), account.setUserStatus);
  admin.get('/overview', account.overview);
  admin.get('/treatments', validate({ query: schemas.adminTreatmentsQuery }), treatments.adminList);
  admin.post('/treatments', validate({ body: schemas.createTreatmentBody }), treatments.create);
  admin.patch('/treatments/:id', validate({ params: schemas.idParam(), body: schemas.updateTreatmentBody }), treatments.update);
  admin.delete('/treatments/:id', id, treatments.remove);
  admin.get('/clinics', validate({ query: schemas.adminClinicsQuery }), clinics.adminList);
  admin.get('/doctors', validate({ query: schemas.adminDoctorsQuery }), doctors.adminList);
  admin.patch('/doctors/:id/status', validate({ params: schemas.idParam(), body: schemas.doctorStatusBody }), doctors.setStatus);
  admin.patch('/clinics/:id/status', validate({ params: schemas.idParam(), body: schemas.clinicStatusBody }), account.setClinicStatus);
  admin.get('/appointments', validate({ query: schemas.adminAppointmentsQuery }), appointments.adminList);
  admin.get('/reviews', validate({ query: schemas.adminReviewsQuery }), reviews.adminList);
  admin.patch('/reviews/:id/status', validate({ params: schemas.idParam(), body: schemas.reviewStatusBody }), reviews.moderate);
  admin.mountPath = '/admin'; // recorded for the route inventory (routes/inventory.js)
  router.use(admin.mountPath, admin);

  return router;
}
