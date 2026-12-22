import { ACTIVE_APPOINTMENT_STATUSES } from '../constants/domain.js';
import { RECOMMENDATION_RULES } from '../constants/recommendations.js';
import { Appointment, Clinic, ClinicService, Doctor, DoctorLeave, DoctorSchedule, Notification, Review, SavedClinic, Specialty, Treatment, User } from '../models/index.js';

/**
 * Data integrity checks shared by the seed and `npm run db:verify`. MongoDB
 * has no foreign keys, so these confirm what the services enforce on every
 * write: references resolve, and stored values agree with each other.
 * Returns a list of human-readable problems (empty = consistent).
 */
export async function checkReferences() {
  const ids = async (model) => new Set((await model.find().select('_id').lean()).map((doc) => doc._id));
  const [userIds, clinicIds, doctorIds, treatmentIds, serviceIds, specialtyIds, appointmentIds] = await Promise.all([User, Clinic, Doctor, Treatment, ClinicService, Specialty, Appointment].map(ids));
  const problems = [];
  const expect = (label, value, set) => value && !set.has(value) && problems.push(`${label} → ${value} does not exist`);

  (await User.find().select('clinicId doctorId').lean()).forEach((u) => {
    expect(`user ${u._id}.clinicId`, u.clinicId, clinicIds);
    expect(`user ${u._id}.doctorId`, u.doctorId, doctorIds);
  });
  (await Clinic.find().select('ownerId verifiedByAdminId').lean()).forEach((c) => {
    expect(`clinic ${c._id}.ownerId`, c.ownerId, userIds);
    expect(`clinic ${c._id}.verifiedByAdminId`, c.verifiedByAdminId, userIds);
  });
  (await Treatment.find().select('specialtyId').lean()).forEach((t) => expect(`treatment ${t._id}.specialtyId`, t.specialtyId, specialtyIds));
  (await ClinicService.find().select('clinicId treatmentId doctorIds').lean()).forEach((s) => {
    expect(`service ${s._id}.clinicId`, s.clinicId, clinicIds);
    expect(`service ${s._id}.treatmentId`, s.treatmentId, treatmentIds);
    s.doctorIds.forEach((d) => expect(`service ${s._id}.doctorIds`, d, doctorIds));
  });
  (await Doctor.find().select('userId clinicIds primaryClinicId').lean()).forEach((d) => {
    expect(`doctor ${d._id}.userId`, d.userId, userIds);
    expect(`doctor ${d._id}.primaryClinicId`, d.primaryClinicId, clinicIds);
    d.clinicIds.forEach((c) => expect(`doctor ${d._id}.clinicIds`, c, clinicIds));
  });
  (await DoctorSchedule.find().select('doctorId clinicId').lean()).forEach((s) => {
    expect(`schedule ${s._id}.doctorId`, s.doctorId, doctorIds);
    expect(`schedule ${s._id}.clinicId`, s.clinicId, clinicIds);
  });
  (await DoctorLeave.find().select('doctorId').lean()).forEach((l) => expect(`leave ${l._id}.doctorId`, l.doctorId, doctorIds));

  const services = new Map((await ClinicService.find().select('clinicId treatmentId').lean()).map((s) => [s._id, s]));
  (await Appointment.find().select('userId clinicId doctorId clinicServiceId treatmentId status holdsSlot cancelledAt').lean()).forEach((a) => {
    expect(`appointment ${a._id}.userId`, a.userId, userIds);
    expect(`appointment ${a._id}.clinicId`, a.clinicId, clinicIds);
    expect(`appointment ${a._id}.doctorId`, a.doctorId, doctorIds);
    expect(`appointment ${a._id}.clinicServiceId`, a.clinicServiceId, serviceIds);
    expect(`appointment ${a._id}.treatmentId`, a.treatmentId, treatmentIds);
    const service = services.get(a.clinicServiceId);
    if (service && service.clinicId !== a.clinicId) problems.push(`appointment ${a._id}: listing ${a.clinicServiceId} belongs to ${service.clinicId}, not ${a.clinicId}`);
    if (service && service.treatmentId !== a.treatmentId) problems.push(`appointment ${a._id}: treatment ${a.treatmentId} differs from its listing's ${service.treatmentId}`);
    if (a.holdsSlot !== ACTIVE_APPOINTMENT_STATUSES.includes(a.status)) problems.push(`appointment ${a._id}: holdsSlot=${a.holdsSlot} does not match status ${a.status}`);
    if ((a.status === 'cancelled') !== Boolean(a.cancelledAt)) problems.push(`appointment ${a._id}: cancelledAt must be set exactly when cancelled`);
  });
  (await Review.find().select('appointmentId userId clinicId doctorId').lean()).forEach((r) => {
    expect(`review ${r._id}.appointmentId`, r.appointmentId, appointmentIds);
    expect(`review ${r._id}.userId`, r.userId, userIds);
    expect(`review ${r._id}.clinicId`, r.clinicId, clinicIds);
    expect(`review ${r._id}.doctorId`, r.doctorId, doctorIds);
  });
  (await SavedClinic.find().select('userId clinicId').lean()).forEach((s) => {
    expect(`saved ${s._id}.userId`, s.userId, userIds);
    expect(`saved ${s._id}.clinicId`, s.clinicId, clinicIds);
  });
  (await Notification.find().select('userId appointmentId').lean()).forEach((n) => {
    expect(`notification ${n._id}.userId`, n.userId, userIds);
    expect(`notification ${n._id}.appointmentId`, n.appointmentId, appointmentIds);
  });
  Object.entries(RECOMMENDATION_RULES).forEach(([key, rule]) => expect(`recommendation rule ${key}.treatmentId`, rule.treatmentId, treatmentIds));
  const brokenResets = await User.countDocuments({ passwordResetTokenHash: { $type: 'string' }, passwordResetExpiresAt: { $exists: false } });
  if (brokenResets) problems.push(`${brokenResets} account(s) hold a password-reset token without an expiry`);
  return problems;
}
