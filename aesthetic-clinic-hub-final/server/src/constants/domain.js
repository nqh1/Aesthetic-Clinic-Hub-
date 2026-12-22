/**
 * Domain vocabularies shared by models, validators and services. They mirror
 * the frontend constants (src/constants/*.js, src/data/*.js) so API responses
 * keep the values the UI already understands.
 */

export const ROLES = Object.freeze({ PATIENT: 'patient', CLINIC: 'clinic', DOCTOR: 'doctor', ADMIN: 'admin' });
export const ROLE_VALUES = Object.values(ROLES);

/** Sign-in pages and the roles each accepts (frontend authService PORTAL_ROLES). */
export const PORTAL_ROLES = Object.freeze({
  patient: [ROLES.PATIENT],
  clinic: [ROLES.CLINIC, ROLES.ADMIN],
  practitioner: [ROLES.DOCTOR],
});
export const PORTALS = Object.keys(PORTAL_ROLES);

export const USER_STATUSES = ['active', 'suspended'];
export const CLINIC_STATUSES = ['pending', 'verified', 'rejected', 'suspended'];
export const DOCTOR_STATUSES = ['active', 'pending', 'inactive', 'suspended'];
export const CLINIC_ROLES = ['owner', 'doctor'];

export const APPOINTMENT_STATUSES = ['pending', 'confirmed', 'checked_in', 'in_session', 'completed', 'cancelled', 'no_show', 'rescheduled'];
/**
 * Statuses that still occupy a doctor's time (double-booking prevention).
 * Pending requests hold their slot while the clinic decides (FR-5 → FR-6);
 * cancelled (including declined), completed and no-show release it.
 */
export const ACTIVE_APPOINTMENT_STATUSES = ['pending', 'confirmed', 'checked_in', 'in_session', 'rescheduled'];
/** Bookings that have not happened yet and can still be cancelled or moved. */
export const UPCOMING_APPOINTMENT_STATUSES = ['pending', 'confirmed', 'rescheduled'];

/**
 * Appointment state machine (GP1 data dictionary + the clinic queue stages
 * shown in Stitch). Declining a pending request is pending → cancelled with
 * decision = 'declined'.
 */
export const APPOINTMENT_TRANSITIONS = Object.freeze({
  pending: ['confirmed', 'cancelled'],
  confirmed: ['checked_in', 'cancelled', 'no_show', 'completed'],
  rescheduled: ['confirmed', 'checked_in', 'cancelled', 'no_show'],
  checked_in: ['in_session', 'completed', 'no_show'],
  in_session: ['completed'],
  completed: [],
  cancelled: [],
  no_show: [],
});

/**
 * Booking rules. Start times are the booking grid from the Stitch design
 * (the frontend SLOT_TEMPLATE); a time is offered when the whole visit fits
 * inside the doctor's working block and the clinic's opening hours.
 */
export const BOOKING_RULES = Object.freeze({
  slotStartTimes: ['09:00', '10:00', '11:30', '12:15', '13:00', '14:00', '15:30', '16:45', '17:30', '18:00', '19:15', '20:30', '21:15'],
  /** Same-day bookings must start more than this many minutes from now. */
  minLeadMinutes: 30,
  /** "Next available" looks this many days ahead (today included). */
  nextAvailableDays: 10,
});

/** Appointment events that create in-app notifications. */
export const APPOINTMENT_EVENTS = [
  'booking_requested',
  'booking_received',
  'booked_by_clinic',
  'appointment_confirmed',
  'appointment_declined',
  'appointment_cancelled',
  'appointment_rescheduled',
  'time_proposed',
  'proposal_accepted',
  'proposal_declined',
  'visit_completed',
];

export const REVIEW_STATUSES = ['pending', 'approved', 'rejected'];
export const SUB_RATING_KEYS = ['cleanliness', 'consultation', 'results', 'punctuality'];

export const PAYMENT_METHODS = ['clinic', 'installments'];
export const TREATMENT_CATEGORIES = ['FACIAL', 'BODY', 'LASER', 'HAIR', 'DENTAL', 'DERMATOLOGY', 'OTHER'];
export const NOTIFICATION_TYPES = ['appointment', 'booking', 'reminder', 'review', 'verification', 'system'];
export const LANGUAGES = ['ar', 'en', 'fr'];
export const GENDERS = ['female', 'male'];

export const DISTRICTS = [
  { id: 'olaya', name: 'Al Olaya', label: 'Al Olaya (Medical Core)' },
  { id: 'hittin', name: 'Hittin', label: 'Hittin & Boulevard' },
  { id: 'nakheel', name: 'Al Nakheel', label: 'Al Nakheel North' },
  { id: 'malqa', name: 'Al Malqa', label: 'Al Malqa (North Riyadh)' },
  { id: 'dq', name: 'Diplomatic Quarter', label: 'Diplomatic Quarter (DQ)' },
  { id: 'wurud', name: 'Al Wurud', label: 'Al Wurud' },
  { id: 'sulaimaniyah', name: 'Al Sulaimaniyah', label: 'Al Sulaimaniyah' },
  { id: 'yasmin', name: 'Al Yasmin', label: 'Al Yasmin' },
];
export const DISTRICT_IDS = DISTRICTS.map((district) => district.id);
export const districtName = (id) => DISTRICTS.find((district) => district.id === id)?.name ?? 'Riyadh';

export const AMENITY_KEYS = ['valet', 'privateLounges', 'femaleWing', 'artisanBar', 'recoverySuites', 'prayerSuites', 'inHouseLab', 'pharmacy', 'concierge', 'wellnessLounge'];
export const CLINIC_FEATURE_KEYS = ['mohLicensed', 'vipLounge', 'valet', 'femaleDermatologists', 'weekend', 'instantConfirmation'];

/** Discovery price bands (frontend data/content.js PRICE_RANGES). */
export const PRICE_RANGES = [
  { id: 'all', min: 0, max: Infinity },
  { id: 'under-600', min: 0, max: 599 },
  { id: '600-1000', min: 600, max: 1000 },
  { id: '1000-plus', min: 1000, max: Infinity },
];

export const CLINIC_SORTS = ['recommended', 'rating', 'price', 'reviews'];
