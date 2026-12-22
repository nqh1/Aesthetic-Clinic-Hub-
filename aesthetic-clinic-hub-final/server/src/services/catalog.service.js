import { Clinic, ClinicService, Specialty, Treatment } from '../models/index.js';
import { plain } from './views.js';

/**
 * GET /specialties — specialty tiles with catalog counts, verified-clinic
 * counts and the lowest public price (same shape as the frontend
 * getSpecialties()).
 */
export async function getSpecialties() {
  const [specialties, treatments, verified] = await Promise.all([
    Specialty.find().sort({ index: 1 }).lean(),
    Treatment.find().select('specialtyId').lean(),
    Clinic.find({ verificationStatus: 'verified' }).select('_id').lean(),
  ]);
  const offers = await ClinicService.find({ clinicId: { $in: verified.map((clinic) => clinic._id) }, isAvailable: true, isArchived: false })
    .select('clinicId treatmentId priceMin')
    .lean();
  const specialtyOf = new Map(treatments.map((treatment) => [treatment._id, treatment.specialtyId]));

  return specialties.map((specialty) => {
    const mine = offers.filter((offer) => specialtyOf.get(offer.treatmentId) === specialty._id);
    return {
      ...plain(specialty),
      // Matches the /treatments catalog list for this specialty.
      treatmentCount: treatments.filter((treatment) => treatment.specialtyId === specialty._id).length,
      offeredTreatmentCount: new Set(mine.map((offer) => offer.treatmentId)).size,
      clinicCount: new Set(mine.map((offer) => offer.clinicId)).size,
      priceFrom: mine.length ? Math.min(...mine.map((offer) => offer.priceMin)) : null,
    };
  });
}
