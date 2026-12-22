import { districtName } from '../constants/domain.js';
import { USER_SECRET_FIELDS } from '../models/index.js';

/**
 * Presenters: shape database documents into the view models the frontend
 * already renders (src/services/mock/selectors.js), so a domain can switch
 * from mock to API without component changes.
 */

/** Lean document → API object (`id` instead of `_id`, no version key). */
export function plain(doc) {
  if (!doc) return null;
  if (typeof doc.toJSON === 'function') return doc.toJSON();
  const { _id, __v, ...rest } = doc;
  return { id: _id, ...rest };
}

/** User without any credential fields — safe to return to clients. */
export function publicUser(doc) {
  const user = plain(doc);
  if (!user) return null;
  USER_SECRET_FIELDS.forEach((field) => delete user[field]);
  return user;
}

/** Duration chip ("45 mins") always follows the listing's current duration. */
export function clinicServiceView(service, treatment) {
  const view = plain(service);
  const others = (view.highlights ?? []).filter((item) => item.icon !== 'timer');
  return {
    ...view,
    highlights: [{ icon: 'timer', label: `${view.durationMinutes} mins` }, ...others],
    treatment: treatment ? { id: treatment._id ?? treatment.id, name: treatment.name, specialtyId: treatment.specialtyId, category: treatment.category, image: treatment.image } : null,
  };
}

export function doctorSummary(doctor, { stats, clinic } = {}) {
  const view = plain(doctor);
  return {
    id: view.id,
    name: view.name,
    title: view.title,
    headline: view.headline,
    specialization: view.specialization,
    gender: view.gender,
    photo: view.photo,
    headshot: view.headshot ?? view.photo,
    rating: stats?.rating ?? 0,
    reviewCount: stats?.reviewCount ?? 0,
    consultationFee: view.consultationFee,
    experienceYears: view.experienceYears,
    languages: view.languages,
    languageLabels: (view.languages ?? []).map((code) => ({ ar: 'Arabic', en: 'English', fr: 'French' })[code] ?? code),
    badges: view.badges,
    tags: view.tags,
    bio: view.bio,
    status: view.status,
    primaryClinicId: view.primaryClinicId,
    clinic: clinic ? { id: clinic._id ?? clinic.id, name: clinic.name, districtLabel: clinic.districtLabel } : null,
  };
}

export function reviewView(review, { author, doctor, clinic } = {}) {
  const view = plain(review);
  return {
    ...view,
    author: {
      id: author?._id ?? author?.id,
      name: author?.name ?? 'Verified Patient',
      avatar: author?.avatar ?? null,
      district: author?.district ? districtName(author.district) : null,
    },
    doctor: doctor ? { id: doctor._id ?? doctor.id, name: doctor.name } : null,
    clinic: clinic ? { id: clinic._id ?? clinic.id, name: clinic.name, districtLabel: clinic.districtLabel } : null,
  };
}

/**
 * Discovery card / summary view of a clinic. `related` carries the batched
 * lookups (listings, doctors, rating stats) so lists avoid N+1 queries.
 */
export function clinicSummary(clinic, { services = [], treatmentsById = new Map(), doctorCount = 0, stats, nextAvailable = null } = {}) {
  const view = plain(clinic);
  const specialtyIds = [...new Set(services.map((service) => treatmentsById.get(service.treatmentId)?.specialtyId).filter(Boolean))];
  return {
    id: view.id,
    name: view.name,
    category: view.category,
    shortDescription: view.shortDescription,
    districtId: view.districtId,
    districtLabel: view.districtLabel,
    address: view.address,
    latitude: view.latitude,
    longitude: view.longitude,
    licenseNumber: view.licenseNumber,
    verificationStatus: view.verificationStatus,
    rating: stats?.rating ?? 0,
    reviewCount: stats?.reviewCount ?? 0,
    ratingBreakdown: stats?.ratingBreakdown,
    teamSize: view.teamSize,
    teamLabel: view.teamLabel,
    startingPrice: view.startingPrice,
    highlightBadge: view.highlightBadge,
    signatureTreatments: view.signatureTreatments,
    tags: view.tags,
    features: view.features,
    amenities: view.amenities,
    coverImage: view.coverImage,
    featuredImage: view.featuredImage,
    openingHours: view.openingHours,
    specialtyIds,
    treatmentIds: [...new Set(services.map((service) => service.treatmentId))],
    serviceCount: services.length,
    doctorCount,
    lowestServicePrice: services.length ? Math.min(...services.map((service) => service.priceMin)) : null,
    // From the availability engine when the caller asks for it (discovery cards); null otherwise, as in the mock.
    nextAvailable,
    createdAt: view.createdAt,
  };
}
