import { RECOMMENDATION_RULES } from '../constants/recommendations.js';
import { Clinic, ClinicService, Doctor } from '../models/index.js';
import { now as clockNow } from '../utils/clock.js';
import { addDays, todayKey } from '../utils/time.js';
import { doctorDaySlots, loadDoctorCalendars } from './availability.service.js';

/**
 * GET /recommendations?area=&goal= — the discovery assistant. Rule-based (no
 * AI, no personal data): the rule table picks the treatment; the figures come
 * from the database and back the UI copy "N Verified Doctors across M clinics
 * can perform this matching treatment this week":
 *   - offers: available, non-archived listings at VERIFIED clinics;
 *   - specialists: ACTIVE doctors on such a listing (and the clinic's roster)
 *     with at least one bookable time in the next 7 days;
 *   - clinicCount: clinics where such a specialist is free this week;
 *   - priceFrom: the lowest public price of the treatment.
 * When nothing qualifies the counts are 0 and priceFrom is null.
 */
const WEEK_DAYS = 7;

export async function recommend({ area, goal }) {
  const rule = RECOMMENDATION_RULES[`${area}-${goal}`];
  const clinics = await Clinic.find({ verificationStatus: 'verified' }).lean();
  const offers = await ClinicService.find({ treatmentId: rule.treatmentId, clinicId: { $in: clinics.map((c) => c._id) }, isAvailable: true, isArchived: false }).lean();
  const doctors = await Doctor.find({ _id: { $in: [...new Set(offers.flatMap((offer) => offer.doctorIds))] }, status: 'active' }).select('clinicIds').lean();

  const now = clockNow();
  const keys = Array.from({ length: WEEK_DAYS }, (_, offset) => addDays(todayKey(now), offset));
  const calendar = doctors.length ? await loadDoctorCalendars({ doctorIds: doctors.map((d) => d._id), clinicIds: clinics.map((c) => c._id), fromKey: keys[0], toKey: keys.at(-1) }) : null;
  const clinicsById = new Map(clinics.map((clinic) => [clinic._id, clinic]));
  const freeDoctors = new Set();
  const freeClinics = new Set();
  for (const offer of offers) {
    const clinic = clinicsById.get(offer.clinicId);
    for (const doctor of doctors.filter((doc) => offer.doctorIds.includes(doc._id) && doc.clinicIds.includes(offer.clinicId))) {
      const free = keys.some((dateKey) => doctorDaySlots({ clinic, doctorId: doctor._id, dateKey, durationMinutes: offer.durationMinutes, calendar, now }).some((slot) => slot.status === 'available'));
      if (free) {
        freeDoctors.add(doctor._id);
        freeClinics.add(offer.clinicId);
      }
    }
  }
  return {
    ...rule,
    specialistCount: freeDoctors.size,
    clinicCount: freeClinics.size,
    priceFrom: offers.length ? Math.min(...offers.map((offer) => offer.priceMin)) : null,
  };
}
