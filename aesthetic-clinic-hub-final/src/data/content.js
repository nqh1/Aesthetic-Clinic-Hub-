/**
 * Static marketing copy taken from the Stitch screens, kept out of the page
 * components. `icon` keys are resolved by <DynamicIcon />.
 *
 * Phase 7: every statement here must be true of the product as built — no
 * regulatory or security certification claims (MOH/PDPL/SFDA/NCA), invented
 * statistics, or features that do not exist. See docs/supervisor-decisions.md K.
 */

export const HOME_TRUST_ITEMS = [
  { icon: 'shieldCheck', tone: 'secondary', title: 'Licence-Checked Clinics', text: 'MOH licence details reviewed before a clinic is listed' },
  { icon: 'messageSquareHeart', tone: 'primary', title: 'Verified Patient Reviews', text: 'Post-consultation authenticated ratings only' },
  { icon: 'banknote', tone: 'tertiary', title: 'Upfront Pricing', text: 'Clinic prices shown before you book, VAT included' },
  { icon: 'lock', tone: 'gold', title: 'Discreet & Instant', text: 'Direct calendar slots & private lounge arrival' },
];

export const HOW_IT_WORKS_STEPS = [
  { index: '01', title: 'Curated Discovery', text: 'Explore licence-checked aesthetic clinics and their dermatologists and plastic surgeons, with SCFHS registration numbers listed.' },
  { index: '02', title: 'Transparent Comparison', text: 'Compare treatment prices, durations and verified patient reviews across clinics before you book.' },
  { index: '03', title: 'Direct Priority Booking', text: 'Reserve an exact time slot in real time — it is held for you while the clinic confirms. Private lounges and VIP check-in where clinics offer them.' },
  { index: '04', title: 'Authenticated Care', text: 'After your visit, share a review — published only for completed appointments, after moderation.' },
];

export const HERO_QUICK_SEARCHES = [
  { label: 'Botox & Neurotoxins', query: 'Botox' },
  { label: 'Juvederm & Fillers', query: 'Filler' },
  { label: 'Clarity II Laser', query: 'Clarity' },
  { label: 'Hydrafacial Elite', query: 'Hydrafacial' },
  { label: 'Exosomes & Hair PRP', query: 'PRP' },
  { label: 'Body Tone & Onda', query: 'Onda' },
];

export const AVAILABILITY_OPTIONS = [
  { id: 'any', label: 'Anytime' },
  { id: 'soon', label: 'Today / Tomorrow' },
  { id: 'week', label: 'This Week' },
  { id: 'weekend', label: 'Weekend VIP Slot' },
];

export const CLINIC_SORT_OPTIONS = [
  { id: 'recommended', label: 'Recommended for You' },
  { id: 'rating', label: 'Highest Rated (5.0 → 4.5)' },
  { id: 'price', label: 'Price: Low to High' },
  { id: 'reviews', label: 'Most Reviewed' },
];

export const PRICE_RANGES = [
  { id: 'all', label: 'Any Price', min: 0, max: Infinity },
  { id: 'under-600', label: 'Under 600 SAR', min: 0, max: 599 },
  { id: '600-1000', label: '600 – 1,000 SAR', min: 600, max: 1000 },
  { id: '1000-plus', label: '1,000+ SAR', min: 1000, max: Infinity },
];

export const RATING_OPTIONS = [
  { id: 'any', label: 'Any Rating', min: 0 },
  { id: '4.5', label: '4.5+ ★', min: 4.5 },
  { id: '4.8', label: '4.8+ ★', min: 4.8 },
  { id: '4.9', label: '4.9+ ★', min: 4.9 },
];

export const REGISTRATION_BENEFITS = [
  { icon: 'stethoscope', title: 'Direct Priority Booking', text: "Book dermatologists & plastic surgeons online across Riyadh's prime medical districts." },
  { icon: 'concierge', title: 'VIP Concierge & Escort Suites', text: 'Request private reception and a discreet arrival at clinics that offer them.' },
  { icon: 'banknote', title: 'Transparent Rates & Tabby / Tamara', text: 'Prices include VAT and are shown before you book. Pay at the clinic, or in installments where the clinic offers them — no payment is taken in the app.' },
  { icon: 'folderLock', title: 'Your Bookings in One Place', text: 'Upcoming and past appointments, visit details and the notes you share with your clinic.' },
];

export const ACCREDITATION_BENEFITS = [
  'A public clinic profile in search, treatment price comparisons and online booking.',
  'Booking requests you accept, decline or reschedule from the clinic portal.',
  'A verified badge and a pin on the district map once your clinic is approved.',
];

export const CLINIC_SPECIALTY_OPTIONS = [
  { id: 'dermatology', label: 'Dermatology' },
  { id: 'plastic-surgery', label: 'Plastic Surgery' },
  { id: 'laser', label: 'Laser & Esthetics' },
  { id: 'longevity', label: 'Longevity & Anti-Aging' },
];

export const CLINIC_AMENITY_OPTIONS = [
  { id: 'valet', label: 'Dedicated Valet', icon: 'parking' },
  { id: 'privateLounges', label: 'Private VIP Suites', icon: 'bed' },
  { id: 'femaleWing', label: 'Female-Only Wing', icon: 'venus' },
  { id: 'pharmacy', label: 'In-House Pharmacy', icon: 'pill' },
];

export const LEGAL_PAGES = {
  terms: {
    title: 'Terms of Service',
    updated: '1 September 2026',
    // Draft wording, not reviewed by a legal adviser — LegalPage says so (Phase 7).
    draft: true,
    sections: [
      { heading: 'Using Aesthetic Clinic Hub', body: 'Aesthetic Clinic Hub is a directory and booking platform connecting patients with independently operated, MOH-licensed aesthetic clinics in Riyadh. Clinics remain responsible for all medical advice and treatment.' },
      { heading: 'Bookings & Cancellations', body: 'Appointment requests are confirmed by the clinic. Each clinic publishes its own cancellation window; most allow complimentary cancellation up to 24 hours before the appointment.' },
      { heading: 'Reviews', body: 'Only patients with a completed appointment can publish a review. Reviews are moderated for authenticity and respectful language before they appear publicly.' },
    ],
  },
  privacy: {
    title: 'Privacy & Data Ethics',
    updated: '21 October 2026',
    draft: true,
    sections: [
      { heading: 'What we collect', body: 'Account details, booking history and the medical intake notes you choose to share with a clinic. Intake notes are visible to the clinic and practitioner treating you, and to platform administrators for oversight.' },
      { heading: 'How we protect it', body: 'Passwords are stored only as one-way (Argon2id) hashes, and you stay signed in through an HTTP-only session cookie that ends after 60 days without activity. The public service must run over encrypted connections (HTTPS). An assessment against the Saudi Personal Data Protection Law (PDPL) has not been completed yet.' },
      { heading: 'Your choices', body: 'You can update your profile and communication preferences at any time. Self-service data download and account deletion are not available yet.' },
    ],
  },
  licenses: {
    title: 'Licenses & Accreditation',
    updated: '21 October 2026',
    draft: true,
    sections: [
      { heading: 'Clinic verification', body: 'Every clinic applies with its Ministry of Health facility licence number, commercial registration and medical director’s SCFHS registration. The platform team reviews the application before the clinic becomes visible. Licence documents are not uploaded through the platform yet.' },
      { heading: 'Practitioner credentials', body: 'Practitioners are listed with the Saudi Commission for Health Specialties (SCFHS) registration number their clinic provides. The platform team can suspend a listing; numbers are not yet checked before a practitioner appears.' },
    ],
  },
};
