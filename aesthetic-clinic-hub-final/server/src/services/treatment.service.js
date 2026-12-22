import { Clinic, ClinicService, Doctor, Specialty, Treatment } from '../models/index.js';
import { badRequest, conflict, notFound } from '../utils/ApiError.js';
import { paginateArray } from '../utils/pagination.js';
import { escapeRegExp } from '../utils/text.js';
import { RECOMMENDATION_RULES } from '../constants/recommendations.js';
import { publicClinicSummaries } from './clinic.service.js';
import { doctorSummaries } from './doctor.service.js';
import { plain } from './views.js';

/**
 * Treatment catalog (the global `services` list) and its public offers.
 *
 * Source of truth: a clinic's listing (ClinicService) owns the price and the
 * duration patients book; Treatment.durationMinutes is only the catalog's
 * typical duration. Offers, price ranges and clinic counts are derived from
 * listings that are available and not archived, at VERIFIED clinics only.
 */

const LISTED = { isAvailable: true, isArchived: false };
const LISTING_ORDER = { createdAt: 1, _id: 1 };
const byListing = (a, b) => new Date(a.createdAt) - new Date(b.createdAt) || a.id.localeCompare(b.id);

async function verifiedClinicIds() {
  return (await Clinic.find({ verificationStatus: 'verified' }).select('_id').lean()).map((clinic) => clinic._id);
}

/** Public offers of these treatments (available listings at verified clinics). */
async function publicOffers(treatmentIds) {
  return ClinicService.find({ treatmentId: { $in: treatmentIds }, clinicId: { $in: await verifiedClinicIds() }, ...LISTED }).sort(LISTING_ORDER).lean();
}

/** Catalog entries with clinicCount / priceFrom / priceTo from their public offers (same fields as the mock). */
async function withStats(treatments) {
  const offers = await publicOffers(treatments.map((treatment) => treatment._id));
  return treatments.map((treatment) => {
    const mine = offers.filter((offer) => offer.treatmentId === treatment._id);
    return {
      ...plain(treatment),
      clinicCount: new Set(mine.map((offer) => offer.clinicId)).size,
      priceFrom: mine.length ? Math.min(...mine.map((offer) => offer.priceMin)) : null,
      priceTo: mine.length ? Math.max(...mine.map((offer) => offer.priceMax)) : null,
    };
  });
}

function textFilter(q) {
  if (!q) return {};
  const pattern = new RegExp(escapeRegExp(q.trim()), 'i');
  return { $or: [{ name: pattern }, { shortDescription: pattern }, { keywords: pattern }] };
}

const SORTERS = {
  popular: (a, b) => Number(b.popular) - Number(a.popular) || b.clinicCount - a.clinicCount,
  'price-asc': (a, b) => (a.priceFrom ?? Infinity) - (b.priceFrom ?? Infinity),
  'price-desc': (a, b) => (b.priceFrom ?? 0) - (a.priceFrom ?? 0),
  name: (a, b) => a.name.localeCompare(b.name),
};

/** GET /treatments — catalog with search, specialty filter, sorting and pagination. */
export async function listTreatments({ q, specialty, sort, page, pageSize }) {
  const treatments = await Treatment.find({ ...(specialty !== 'all' ? { specialtyId: specialty } : {}), ...textFilter(q) }).sort(LISTING_ORDER).lean();
  const list = (await withStats(treatments)).sort((a, b) => (SORTERS[sort] ?? SORTERS.popular)(a, b) || byListing(a, b));
  return paginateArray(list, { page, pageSize });
}

/** GET /treatments/popular — the home page row. */
export async function popularTreatments({ limit }) {
  return withStats(await Treatment.find({ popular: true }).sort(LISTING_ORDER).limit(limit).lean());
}

/** GET /treatments/:id — detail and price comparison across verified clinics (lowest price first). */
export async function getTreatment(id) {
  const treatment = await Treatment.findById(id).lean();
  if (!treatment) throw notFound('Treatment');
  const [specialty, offers, relatedRaw] = await Promise.all([
    Specialty.findById(treatment.specialtyId).lean(),
    publicOffers([id]),
    Treatment.find({ specialtyId: treatment.specialtyId, _id: { $ne: id } }).sort(LISTING_ORDER).limit(3).lean(),
  ]);
  const clinics = await Clinic.find({ _id: { $in: [...new Set(offers.map((offer) => offer.clinicId))] } }).lean();
  const [summaries, doctors, [stats], related] = await Promise.all([
    publicClinicSummaries(clinics),
    Doctor.find({ _id: { $in: [...new Set(offers.flatMap((offer) => offer.doctorIds))] } }).lean().then(doctorSummaries),
    withStats([treatment]),
    withStats(relatedRaw),
  ]);
  const clinicById = new Map(summaries.map((summary) => [summary.id, summary]));
  const doctorById = new Map(doctors.map((doctor) => [doctor.id, doctor]));
  return {
    ...stats,
    specialty: specialty ? plain(specialty) : null,
    offers: offers
      .map((offer) => ({ ...plain(offer), clinic: clinicById.get(offer.clinicId), doctors: offer.doctorIds.map((doctorId) => doctorById.get(doctorId)).filter(Boolean) }))
      .sort((a, b) => a.priceMin - b.priceMin || byListing(a, b)),
    related,
  };
}

/** GET /search/suggestions — header and hero autocomplete (treatments with public offers, verified clinics). */
export async function searchSuggestions({ q }) {
  const needle = q.trim();
  const candidates = await Treatment.find(needle ? textFilter(needle) : { popular: true }).sort(LISTING_ORDER).lean();
  const treatments = (await withStats(candidates))
    .filter((treatment) => treatment.clinicCount > 0)
    .slice(0, needle ? 5 : 4)
    .map(({ id, name, clinicCount, specialtyId }) => ({ id, name, clinicCount, specialtyId }));
  let clinics = [];
  if (needle) {
    const pattern = new RegExp(escapeRegExp(needle), 'i');
    clinics = (await Clinic.find({ verificationStatus: 'verified', $or: [{ name: pattern }, { districtLabel: pattern }] }).sort(LISTING_ORDER).limit(3).select('name districtLabel').lean()).map((clinic) => ({
      id: clinic._id,
      name: clinic.name,
      districtLabel: clinic.districtLabel,
    }));
  }
  return { treatments, clinics };
}

// ── Admin catalog (FR-9) ──────────────────────────────────────────────────

/** GET /admin/treatments — catalog with public stats and the number of clinic listings (any state, not archived). */
export async function adminTreatments({ q, specialty }) {
  const treatments = await Treatment.find({ ...(specialty !== 'all' ? { specialtyId: specialty } : {}), ...textFilter(q) }).sort(LISTING_ORDER).lean();
  const [list, listings] = await Promise.all([
    withStats(treatments),
    ClinicService.aggregate([{ $match: { treatmentId: { $in: treatments.map((t) => t._id) }, isArchived: false } }, { $group: { _id: '$treatmentId', count: { $sum: 1 } } }]),
  ]);
  const counts = new Map(listings.map((row) => [row._id, row.count]));
  return list.map((treatment) => ({ ...treatment, listingCount: counts.get(treatment.id) ?? 0 }));
}

const EDITABLE = ['name', 'specialtyId', 'shortDescription', 'description', 'durationMinutes', 'downtime', 'resultsIn'];

/**
 * POST /admin/treatments and PATCH /admin/treatments/:id. Names are unique
 * (case-insensitive); the category follows the specialty. Clinics keep their
 * own prices and durations when they list a treatment.
 */
export async function saveTreatment(id, input) {
  const fields = Object.fromEntries(EDITABLE.filter((key) => input[key] !== undefined).map((key) => [key, input[key]]));
  const existing = id ? await Treatment.findById(id) : null;
  if (id && !existing) throw notFound('Treatment');
  if (fields.name) {
    const duplicate = await Treatment.findOne({ name: fields.name, ...(id ? { _id: { $ne: id } } : {}) }).collation({ locale: 'en', strength: 2 }).select('_id').lean();
    if (duplicate) throw badRequest('A treatment with this name already exists.', { name: 'Treatment names must be unique.' });
  }
  const specialtyId = fields.specialtyId ?? existing?.specialtyId;
  const specialty = await Specialty.findById(specialtyId).lean();
  if (!specialty) throw badRequest('Choose a specialty.', { specialtyId: 'Unknown specialty.' });
  try {
    if (existing) {
      existing.set({ ...fields, category: specialty.category });
      await existing.save();
      return plain(existing.toObject({ transform: false, virtuals: false, versionKey: false }));
    }
    const created = await Treatment.create({ keywords: [], bestFor: [], popular: false, image: specialty.image ?? null, ...fields, category: specialty.category });
    return plain(created.toObject({ transform: false, virtuals: false, versionKey: false }));
  } catch (error) {
    if (error?.code === 11000) throw badRequest('A treatment with this name already exists.', { name: 'Treatment names must be unique.' });
    throw error;
  }
}

/**
 * DELETE /admin/treatments/:id — refused while any clinic listing (including
 * archived ones, which keep appointment history) or a discovery-assistant
 * rule still refers to it.
 */
export async function deleteTreatment(id) {
  if (!(await Treatment.exists({ _id: id }))) throw notFound('Treatment');
  const listings = await ClinicService.countDocuments({ treatmentId: id });
  if (listings > 0) throw conflict(`This treatment is listed by ${listings} clinic${listings > 1 ? 's' : ''} and cannot be deleted.`);
  if (Object.values(RECOMMENDATION_RULES).some((rule) => rule.treatmentId === id)) throw conflict('The discovery assistant recommends this treatment, so it cannot be deleted.');
  await Treatment.deleteOne({ _id: id });
  return { id };
}

