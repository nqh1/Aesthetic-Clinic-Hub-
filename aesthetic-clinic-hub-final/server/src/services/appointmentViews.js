import { Clinic, ClinicService, Doctor, Review, Treatment, User } from '../models/index.js';
import { dayOfWeek, fromScheduledAt } from '../utils/time.js';
import { ratingStatsBy } from './ratings.js';
import { plain } from './views.js';

/**
 * Appointment view model — the same shape as the frontend mock's
 * appointmentView (src/services/mock/selectors.js): the stored booking plus
 * Riyadh dateKey/slot and small summaries of the clinic, doctor, patient,
 * listing, treatment and review. Related records are loaded in batches, so a
 * list costs a fixed number of queries.
 */

/** Internal bookkeeping that never leaves the server. */
const INTERNAL_FIELDS = ['holdsSlot', 'revision', 'idempotencyKey', 'decidedBy', 'createdBy'];

const byId = (rows) => new Map(rows.map((row) => [row._id, row]));
const unique = (values) => [...new Set(values.filter(Boolean))];

export async function appointmentViews(appointments) {
  if (appointments.length === 0) return [];
  const [clinics, doctors, users, services, treatments, reviews] = await Promise.all([
    Clinic.find({ _id: { $in: unique(appointments.map((apt) => apt.clinicId)) } }).select('name districtLabel address contactNo coverImage licenseNumber latitude longitude').lean(),
    Doctor.find({ _id: { $in: unique(appointments.map((apt) => apt.doctorId)) } }).select('name title headline headshot photo badges').lean(),
    User.find({ _id: { $in: unique(appointments.map((apt) => apt.userId)) } }).select('name avatar phone email tier fileNo').lean(),
    ClinicService.find({ _id: { $in: unique(appointments.map((apt) => apt.clinicServiceId)) } }).select('title shortTitle description priceNote').lean(),
    Treatment.find({ _id: { $in: unique(appointments.map((apt) => apt.treatmentId)) } }).select('name specialtyId image').lean(),
    Review.find({ appointmentId: { $in: appointments.map((apt) => apt._id) } }).select('appointmentId rating status').lean(),
  ]);
  const doctorStats = await ratingStatsBy('doctorId', doctors.map((doc) => doc._id));
  const maps = { clinics: byId(clinics), doctors: byId(doctors), users: byId(users), services: byId(services), treatments: byId(treatments) };
  const reviewsByAppointment = new Map(reviews.map((review) => [review.appointmentId, review]));

  return appointments.map((apt) => {
    const view = plain(apt);
    INTERNAL_FIELDS.forEach((field) => delete view[field]);
    const { dateKey, slot } = fromScheduledAt(apt.scheduledAt);
    const clinic = maps.clinics.get(apt.clinicId);
    const doctor = maps.doctors.get(apt.doctorId);
    const user = maps.users.get(apt.userId);
    const service = maps.services.get(apt.clinicServiceId);
    const treatment = maps.treatments.get(apt.treatmentId);
    const review = reviewsByAppointment.get(apt._id);
    return {
      ...view,
      dateKey,
      slot,
      dayOfWeek: dayOfWeek(dateKey),
      clinic: clinic
        ? {
            id: clinic._id,
            name: clinic.name,
            districtLabel: clinic.districtLabel,
            address: clinic.address,
            contactNo: clinic.contactNo,
            coverImage: clinic.coverImage,
            licenseNumber: clinic.licenseNumber,
            latitude: clinic.latitude,
            longitude: clinic.longitude,
          }
        : null,
      doctor: doctor
        ? { id: doctor._id, name: doctor.name, title: doctor.title, headline: doctor.headline, headshot: doctor.headshot ?? doctor.photo, ...doctorStats.get(doctor._id), badges: doctor.badges }
        : null,
      patient: user ? { id: user._id, name: user.name, avatar: user.avatar ?? null, phone: user.phone ?? null, email: user.email, tier: user.tier ?? null, fileNo: user.fileNo ?? null } : null,
      service: service ? { id: service._id, title: service.title, shortTitle: service.shortTitle, description: service.description, priceNote: service.priceNote } : null,
      treatment: treatment ? { id: treatment._id, name: treatment.name, specialtyId: treatment.specialtyId, image: treatment.image } : null,
      review: review ? { id: review._id, rating: review.rating, status: review.status } : null,
    };
  });
}

export const appointmentView = async (appointment) => (await appointmentViews([appointment]))[0];
