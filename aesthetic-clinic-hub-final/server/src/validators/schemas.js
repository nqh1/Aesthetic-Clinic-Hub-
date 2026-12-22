import { z } from 'zod';
import { AMENITY_KEYS, APPOINTMENT_STATUSES, DOCTOR_STATUSES, GENDERS, LANGUAGES, BOOKING_RULES, REVIEW_STATUSES, SUB_RATING_KEYS, CLINIC_FEATURE_KEYS, CLINIC_SORTS, CLINIC_STATUSES, DISTRICT_IDS, PAYMENT_METHODS, PORTALS, PRICE_RANGES, ROLE_VALUES, USER_STATUSES } from '../constants/domain.js';
import { RECOMMENDATION_AREAS, RECOMMENDATION_GOALS } from '../constants/recommendations.js';
import { toSaudiE164 } from '../utils/text.js';
import { isDateKey } from '../utils/time.js';

/**
 * Request schemas. Rules match the frontend forms (src/utils/validation.js)
 * so the API rejects exactly what the UI would, with the same messages.
 */

const queryBoolean = (fallback) =>
  z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((value) => (value === undefined ? fallback : value === true || value === 'true' || value === '1'));

/** One value or repeated query keys (?features=a&features=b) or "a,b" → string[] */
const queryList = (values) =>
  z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((value) => (value === undefined ? [] : (Array.isArray(value) ? value : value.split(',')).map((item) => item.trim()).filter(Boolean)))
    .pipe(z.array(z.enum(values, { errorMap: () => ({ message: 'Unknown filter value.' }) })));

export const idParam = (name = 'id') => z.object({ [name]: z.string().trim().regex(/^[a-zA-Z0-9-]{1,64}$/, 'Invalid id.') });

export const email = z.string({ required_error: 'Email is required.' }).trim().min(1, 'Email is required.').max(254).email('Invalid email format. Please enter a valid email.');
export const password = z
  .string({ required_error: 'Password is required.' })
  .min(8, 'Password must be at least 8 characters.')
  .max(128, 'Password must be at most 128 characters.')
  .regex(/[A-Za-z]/, 'Password must include at least one letter.')
  .regex(/\d/, 'Password must include at least one number.');
/** Saudi mobile in any common format, stored as E.164 (+9665XXXXXXXX). */
export const saudiMobile = z
  .string({ required_error: 'Mobile number is required.' })
  .trim()
  .min(1, 'Mobile number is required.')
  .transform((value, ctx) => {
    const e164 = toSaudiE164(value);
    if (!e164) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a valid Saudi mobile number (e.g. 50 123 4567).' });
    return e164 ?? z.NEVER;
  });

const page = z.coerce.number().int().min(1).default(1);
const pageSize = (fallback) => z.coerce.number().int().min(1).max(100).default(fallback);

// ── Auth ──────────────────────────────────────────────────────────────────

export const loginBody = z.object({
  identifier: z.string({ required_error: 'Enter your mobile number, email or license number.' }).trim().min(1, 'Enter your mobile number, email or license number.').max(254),
  password: z.string({ required_error: 'Enter your password.' }).min(1, 'Enter your password.').max(128),
  portal: z.enum(PORTALS).default('patient'),
  remember: z.boolean().default(true),
});

export const registerCheckBody = z.object({ email, phone: saudiMobile.optional() });

export const registerBody = z.object({
  name: z.string({ required_error: 'Full name is required.' }).trim().min(3, 'Full name must be at least 3 characters.').max(120),
  email,
  phone: saudiMobile,
  password,
  district: z.enum(DISTRICT_IDS, { errorMap: () => ({ message: 'Choose your preferred district.' }) }),
  preferences: z
    .object({ femaleStaff: z.boolean().default(false), whatsappReminders: z.boolean().default(false), privateArrival: z.boolean().default(false) })
    .default({}),
});

// ── Clinics ───────────────────────────────────────────────────────────────

export const clinicSearchQuery = z.object({
  q: z.string().trim().max(100).default(''),
  district: z.enum(['all', ...DISTRICT_IDS]).default('all'),
  specialty: z.string().trim().max(40).default('all'),
  treatment: z.string().trim().max(64).default(''),
  price: z.enum(PRICE_RANGES.map((range) => range.id)).default('all'),
  minRating: z.coerce.number().min(0).max(5).default(0),
  features: queryList(CLINIC_FEATURE_KEYS),
  instantOnly: queryBoolean(false),
  availability: z.enum(['any', 'soon', 'week', 'weekend']).default('any'),
  sort: z.enum(CLINIC_SORTS).default('recommended'),
  page,
  pageSize: pageSize(6),
});

// ── Admin ─────────────────────────────────────────────────────────────────

export const adminUsersQuery = z.object({
  role: z.enum(['all', ...ROLE_VALUES]).default('all'),
  status: z.enum(['all', ...USER_STATUSES]).default('all'),
  q: z.string().trim().max(100).default(''),
  page,
  pageSize: pageSize(8),
});

export const userStatusBody = z.object({ status: z.enum(USER_STATUSES) });

export const clinicStatusBody = z
  .object({
    status: z.enum(CLINIC_STATUSES),
    reason: z.string().trim().max(500).default(''),
  })
  .refine((body) => body.status !== 'rejected' || body.reason.length >= 10, {
    path: ['reason'],
    message: 'Explain the rejection in at least 10 characters — it is shared with the clinic.',
  });

// ── Appointments & availability ───────────────────────────────────────────

const ID = /^[a-zA-Z0-9-]{1,64}$/;
const id = (message = 'Invalid id.') => z.string({ required_error: message }).trim().regex(ID, message);
const doctorChoice = z.union([z.literal('any'), id('Choose a specialist.')]).default('any');
export const dateKey = z.string({ required_error: 'Choose a date.' }).trim().refine(isDateKey, 'Use a real date in YYYY-MM-DD format.');
/** Only the times the booking grid offers (BOOKING_RULES.slotStartTimes). */
export const slot = z
  .string({ required_error: 'Choose a time.' })
  .trim()
  .refine((value) => BOOKING_RULES.slotStartTimes.includes(value), 'Choose one of the offered times.');

export const availabilityMonthQuery = z.object({
  clinicId: id('Choose a clinic.'),
  clinicServiceId: id('Choose a treatment.'),
  doctorId: doctorChoice,
  year: z.coerce.number({ invalid_type_error: 'Invalid year.' }).int().min(2020).max(2100),
  /** 0-based like JavaScript dates (January = 0), matching the frontend calendar. */
  month: z.coerce.number({ invalid_type_error: 'Invalid month.' }).int().min(0).max(11),
});

export const availabilitySlotsQuery = z.object({
  clinicId: id('Choose a clinic.'),
  clinicServiceId: id('Choose a treatment.'),
  doctorId: doctorChoice,
  date: dateKey,
});

/**
 * POST /appointments. Price, duration, status, doctor eligibility and the
 * patient are decided by the server; any such fields in the request are
 * dropped by the schema. `userId` is only read for clinic-staff bookings.
 */
export const createAppointmentBody = z.object({
  clinicId: id('Choose a clinic.'),
  clinicServiceId: id('Choose a treatment.'),
  doctorId: doctorChoice,
  dateKey,
  slot,
  idempotencyKey: z.string({ required_error: 'Missing request key.' }).trim().regex(/^[A-Za-z0-9_-]{8,100}$/, 'Invalid request key.'),
  paymentMethod: z.enum(PAYMENT_METHODS).default('clinic'),
  patientNotes: z.string().trim().max(1000, 'Notes can be at most 1000 characters.').default(''),
  preferences: z.object({ privateSuite: z.boolean().default(false), femaleStaff: z.boolean().default(false) }).default({}),
  userId: id('Choose a registered patient.').optional(),
});

export const patientAppointmentsQuery = z.object({ scope: z.enum(['upcoming', 'past', 'cancelled', 'all']).default('upcoming') });

export const appointmentQueueQuery = z.object({
  tab: z.enum(['today', 'upcoming', 'pending', 'completed', 'cancelled', 'all']).default('today'),
  q: z.string().trim().max(100).default(''),
  doctorId: z.union([z.literal('all'), id()]).default('all'),
  page,
  pageSize: pageSize(10),
});

export const adminAppointmentsQuery = z.object({
  status: z.enum(['all', ...APPOINTMENT_STATUSES]).default('all'),
  clinicId: z.union([z.literal('all'), id()]).default('all'),
  q: z.string().trim().max(100).default(''),
  page,
  pageSize: pageSize(10),
});

const reason = z.string().trim().max(500, 'Keep the reason under 500 characters.').default('');
export const cancelAppointmentBody = z.object({ reason });
export const newTimeBody = z.object({ date: dateKey, slot });
export const dateQuery = z.object({ date: dateKey });
export const appointmentStatusBody = z.object({ status: z.enum(APPOINTMENT_STATUSES, { errorMap: () => ({ message: 'Unknown appointment status.' }) }), reason });
export const proposalAnswerBody = z.object({ accept: z.boolean({ required_error: 'Accept or decline the proposed time.' }) });

// ── Reviews (FR-8) ────────────────────────────────────────────────────────

const stars = (message) => z.number({ required_error: message, invalid_type_error: message }).int().min(1, message).max(5, message);

export const featuredQuery = z.object({ limit: z.coerce.number().int().min(1).max(12).default(3) });

export const clinicReviewsQuery = z.object({
  status: z.enum(['all', ...REVIEW_STATUSES]).default('approved'),
  rating: z.enum(['all', '1', '2', '3', '4', '5']).default('all'),
  page,
  pageSize: pageSize(10),
});

export const createReviewBody = z.object({
  appointmentId: id('Choose the visit you are reviewing.'),
  rating: stars('Please rate your visit.'),
  subRatings: z.object(Object.fromEntries(SUB_RATING_KEYS.map((key) => [key, stars('Please rate this.')]))),
  description: z.string({ required_error: 'Please describe your visit.' }).trim().min(20, 'Please share at least 20 characters about your visit.').max(1200, 'Please keep your review under 1,200 characters.'),
});

export const reviewReplyBody = z.object({
  text: z.string({ required_error: 'Write a reply.' }).trim().min(10, 'Replies need at least 10 characters.').max(600, 'Please keep replies under 600 characters.'),
});

export const adminReviewsQuery = z.object({ status: z.enum(['all', ...REVIEW_STATUSES]).default('pending'), q: z.string().trim().max(100).default('') });
export const reviewStatusBody = z.object({ status: z.enum(REVIEW_STATUSES, { errorMap: () => ({ message: 'Unknown review status.' }) }) });

// ── Clinic portal & registration ──────────────────────────────────────────

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const time = (message) => z.string({ required_error: message }).regex(TIME, message);
const sar = (message) => z.coerce.number({ invalid_type_error: message }).min(1, message).max(100000, message);

export const clinicServicesQuery = z.object({ includeUnavailable: queryBoolean(false) });

const serviceFields = {
  treatmentId: id('Choose the treatment from the catalog.'),
  title: z.string().trim().min(5, 'Give the listing a descriptive title.').max(90),
  shortTitle: z.string().trim().max(40).optional(),
  tag: z.string().trim().max(28).optional(),
  description: z.string().trim().min(20, 'Describe the protocol in at least 20 characters.').max(300),
  priceMin: sar('Enter a price greater than 0 SAR.'),
  priceMax: sar('Enter a price greater than 0 SAR.'),
  priceNote: z.string().trim().max(50).optional(),
  durationMinutes: z.coerce.number({ invalid_type_error: 'Enter a duration.' }).int('Use whole minutes.').min(5, 'Minimum 5 minutes.').max(480, 'Maximum 8 hours.'),
  doctorIds: z.array(id()).min(1, 'Assign at least one specialist.').max(30),
};
const priceOrder = (body) => body.priceMin === undefined || body.priceMax === undefined || body.priceMax >= body.priceMin;
const priceOrderIssue = { path: ['priceMax'], message: 'Maximum price must be ≥ minimum price.' };
export const createServiceBody = z.object(serviceFields).refine(priceOrder, priceOrderIssue);
export const updateServiceBody = z.object(serviceFields).partial().refine(priceOrder, priceOrderIssue);
export const serviceAvailabilityBody = z.object({ isAvailable: z.boolean({ required_error: 'Say whether the treatment is bookable.' }) });

export const clinicProfileBody = z
  .object({
    name: z.string().trim().min(3, 'Enter the clinic name.').max(120),
    nameAr: z.string().trim().min(2, 'Enter the Arabic name.').max(120),
    category: z.string().trim().min(3).max(80),
    shortDescription: z.string().trim().min(20, 'At least 20 characters.').max(160, 'Keep under 160 characters.'),
    description: z.string().trim().min(40, 'At least 40 characters.').max(900),
    districtId: z.enum(DISTRICT_IDS),
    districtLabel: z.string().trim().max(80).optional(),
    address: z.string().trim().min(8, 'Enter the full street address.').max(300),
    contactNo: z.string().trim().regex(/^\+9665\d{8}$|^\+9661\d{8}$/, 'Use E.164 format, e.g. +966114829900.'),
    whatsapp: z.string().trim().regex(/^9665\d{8}$|^9661\d{8}$/).optional(),
    startingPrice: z.coerce.number().min(0).max(20000),
    openingHours: z.object({ open: time('Choose the opening time.'), close: time('Choose the closing time.'), closedDays: z.array(z.number().int().min(0).max(6)).max(6) }),
    amenities: z.array(z.enum(AMENITY_KEYS)).max(AMENITY_KEYS.length),
    features: z.record(z.boolean()).optional(),
  })
  .partial()
  .refine((body) => !body.openingHours || body.openingHours.close > body.openingHours.open, { path: ['openingHours', 'close'], message: 'Closing time must be after opening time.' });

const documentMeta = z.object({ type: z.string().trim().min(2).max(80), fileName: z.string().trim().min(1).max(200), size: z.string().trim().max(20) });
export const registerClinicBody = z.object({
  nameEn: z.string().trim().min(3, 'Enter the English commercial name.').max(120),
  nameAr: z.string().trim().min(3, 'Enter the Arabic commercial name.').max(120),
  mohLicense: z.string().trim().regex(/^MOH-\d{4,6}(-[A-Z]{3})?$/i, 'Use the MOH format, e.g. MOH-94182-RUH.'),
  crNumber: z.string().trim().regex(/^\d{10}$/, 'The CR number is 10 digits.'),
  specialtyLabel: z.string().trim().min(3).max(80),
  directorName: z.string().trim().min(5, 'Enter the medical director’s full name.').max(120),
  scfhsLicense: z.string().trim().regex(/^SCFHS-[A-Z0-9-]{4,}$/i, 'Use the SCFHS format, e.g. SCFHS-21-MD-98442.'),
  email,
  mobile: saudiMobile,
  password,
  district: z.enum(DISTRICT_IDS, { errorMap: () => ({ message: 'Choose the district.' }) }),
  districtName: z.string().trim().min(2).max(80),
  address: z.string().trim().min(8, 'Enter the street and building details.').max(300),
  amenities: z.array(z.enum(AMENITY_KEYS)).default([]),
  documents: z.array(documentMeta).min(2, 'Upload the MOH licence and the Balady permit.').max(10),
});

export const adminClinicsQuery = z.object({ status: z.enum(['all', ...CLINIC_STATUSES]).default('all'), q: z.string().trim().max(100).default('') });

// ── Doctors ───────────────────────────────────────────────────────────────

export const doctorsQuery = z.object({
  q: z.string().trim().max(100).default(''),
  specialization: z.string().trim().max(80).default('all'),
  clinicId: z.union([z.literal('all'), id()]).default('all'),
  gender: z.enum(['all', ...GENDERS]).default('all'),
  language: z.enum(['all', ...LANGUAGES]).default('all'),
  sort: z.enum(['rating', 'experience', 'fee', 'name']).default('rating'),
  page,
  pageSize: pageSize(9),
});

export const clinicDoctorBody = z.object({
  name: z.string().trim().min(5, 'Enter the specialist’s full name.').max(120),
  title: z.string().trim().min(3, 'Enter the professional title.').max(120),
  specialization: z.string().trim().min(3, 'Enter the specialization.').max(80),
  gender: z.enum(GENDERS, { errorMap: () => ({ message: 'Select one.' }) }),
  scfhsLicense: z.string().trim().regex(/^SCFHS-[A-Z0-9-]{4,}$/i, 'Use the SCFHS format, e.g. SCFHS-21-MD-98442.'),
  experienceYears: z.coerce.number({ invalid_type_error: 'Enter years.' }).int().min(0).max(69),
  consultationFee: z.coerce.number({ invalid_type_error: 'Enter a fee.' }).min(100, 'Minimum 100 SAR.').max(5000, 'Maximum 5,000 SAR.'),
  languages: z.array(z.enum(LANGUAGES)).min(1, 'Choose at least one language.'),
  bio: z.string().trim().min(20, 'Write at least 20 characters.').max(220, 'Keep the bio under 220 characters.'),
});

export const doctorProfileBody = z
  .object({
    title: z.string().trim().min(3, 'Title must be at least 3 characters.').max(80, 'Keep the title under 80 characters.'),
    headline: z.string().trim().min(3, 'Headline must be at least 3 characters.').max(120, 'Keep the headline under 120 characters.'),
    bio: z.string().trim().min(20, 'Write at least 20 characters so patients understand your focus.').max(220, 'Keep your short bio under 220 characters.'),
    about: z.string().trim().min(40, 'Write at least 40 characters about your approach.').max(2000, 'Keep this section under 2,000 characters.'),
    languages: z.array(z.enum(LANGUAGES)).min(1, 'Select at least one consultation language.'),
    experienceYears: z.number().int('Use whole years.').min(0).max(69),
    consultationFee: z.number().min(100, 'The minimum consultation fee is 100 SAR.').max(5000, 'The maximum consultation fee is 5,000 SAR.'),
    tags: z.array(z.string().trim().max(60)).max(10),
  })
  .partial();

const block = z.object({ dayOfWeek: z.number().int().min(0).max(6), start: time('Use HH:mm.'), end: time('Use HH:mm.') });
export const scheduleBody = z.object({ clinicId: id('Choose the clinic.'), blocks: z.array(block).max(21) });
export const clinicSchedulesQuery = z.object({ days: z.coerce.number().int().min(1).max(31).default(7) });
export const leaveBody = z.object({
  startDate: dateKey,
  endDate: dateKey,
  reason: z.string().trim().min(3, 'Add a short reason (at least 3 characters).').max(120, 'Keep the reason under 120 characters.'),
});

export const adminDoctorsQuery = z.object({ status: z.enum(['all', ...DOCTOR_STATUSES]).default('all'), q: z.string().trim().max(100).default('') });
export const doctorStatusBody = z.object({ status: z.enum(DOCTOR_STATUSES, { errorMap: () => ({ message: 'Unknown status.' }) }) });

// ── Account (signed-in) & password reset ──────────────────────────────────

export const profileBody = z
  .object({
    name: z.string().trim().min(3, 'Full name must be at least 3 characters.').max(120),
    email,
    phone: saudiMobile,
    district: z.enum(DISTRICT_IDS, { errorMap: () => ({ message: 'Choose your preferred district.' }) }),
    preferences: z.object({ femaleStaff: z.boolean(), whatsappReminders: z.boolean(), privateArrival: z.boolean() }).partial(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to update.' });

export const passwordChangeBody = z.object({
  currentPassword: z.string({ required_error: 'Enter your current password.' }).min(1, 'Enter your current password.').max(128),
  newPassword: password,
});

export const forgotPasswordBody = z.object({ email });
export const resetPasswordBody = z.object({
  token: z.string({ required_error: 'This reset link is invalid or has expired. Please request a new one.' }).trim().regex(/^[A-Za-z0-9_-]{20,128}$/, 'This reset link is invalid or has expired. Please request a new one.'),
  password,
});

// ── Treatments & recommendations ──────────────────────────────────────────

export const treatmentsQuery = z.object({
  q: z.string().trim().max(100).default(''),
  specialty: z.union([z.literal('all'), id()]).default('all'),
  sort: z.enum(['popular', 'price-asc', 'price-desc', 'name']).default('popular'),
  page,
  pageSize: pageSize(9),
});
export const popularTreatmentsQuery = z.object({ limit: z.coerce.number().int().min(1).max(24).default(6) });
export const suggestionsQuery = z.object({ q: z.string().trim().max(100).default('') });
export const adminTreatmentsQuery = z.object({ q: z.string().trim().max(100).default(''), specialty: z.union([z.literal('all'), id()]).default('all') });

const optionalShortText = z.string().trim().max(60, 'Keep this under 60 characters.');
const treatmentFields = {
  name: z.string().trim().min(3, 'Treatment name must be at least 3 characters.').max(80, 'Keep the name under 80 characters.'),
  specialtyId: id('Choose a specialty.'),
  shortDescription: z.string().trim().min(10, 'Short description must be at least 10 characters.').max(160, 'Keep the summary under 160 characters.'),
  description: z.string().trim().min(20, 'Full description must be at least 20 characters.').max(2000),
  durationMinutes: z.number({ invalid_type_error: 'Enter the duration in minutes.' }).int('Use whole minutes.').min(5, 'Duration must be at least 5 minutes.').max(480, 'Duration cannot exceed 480 minutes (8 hours).'),
  downtime: optionalShortText.optional(),
  resultsIn: optionalShortText.optional(),
};
export const createTreatmentBody = z.object(treatmentFields);
export const updateTreatmentBody = z.object(treatmentFields).partial();

export const recommendationQuery = z.object({
  area: z.enum(RECOMMENDATION_AREAS, { errorMap: () => ({ message: 'Unknown focus area.' }) }),
  goal: z.enum(RECOMMENDATION_GOALS, { errorMap: () => ({ message: 'Unknown objective.' }) }),
});
