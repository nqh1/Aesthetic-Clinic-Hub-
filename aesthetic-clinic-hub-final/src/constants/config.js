/**
 * Runtime configuration read from Vite env variables (see .env.example).
 *
 * USE_MOCK_API — while true (the default), services resolve local mock data.
 * VITE_USE_MOCK_API=false switches every service to the Express REST API at
 * API_BASE_URL.
 *
 * VITE_API_DOMAINS — migrate domains one at a time while the rest stay on
 * mock data, e.g. VITE_API_DOMAINS=auth,favorites. Each service module asks
 * isLiveDomain('<domain>') once and calls http() when it is live.
 */
export const USE_MOCK_API = import.meta.env.VITE_USE_MOCK_API !== 'false';
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '/api').replace(/\/$/, '');

/** Service domains, one per src/services/<domain>Service.js module. */
export const API_DOMAINS = Object.freeze(['auth', 'clinics', 'doctors', 'treatments', 'appointments', 'reviews', 'users', 'notifications', 'favorites', 'recommendations']);

/**
 * Domains whose data another domain reads or writes go live together, so the
 * two never disagree: bookings are checked against clinic listings, opening
 * hours and doctor schedules/leave and write notifications; reviews require a
 * completed appointment; treatment offers come from clinic listings; the
 * assistant counts specialists free this week. Any live domain also brings
 * 'auth' (the API issues the session cookie).
 */
const DEPENDS_ON = {
  appointments: ['clinics', 'doctors', 'notifications'],
  reviews: ['appointments'],
  // Treatment offers and prices come from clinic listings.
  treatments: ['clinics'],
  // The assistant counts specialists who are free this week (availability engine).
  recommendations: ['treatments', 'appointments'],
};

/** Requested domains plus everything they depend on. */
export function resolveLiveDomains(list) {
  const live = new Set(list.map((domain) => domain.trim()).filter((domain) => API_DOMAINS.includes(domain)));
  const pending = [...live];
  while (pending.length) {
    (DEPENDS_ON[pending.pop()] ?? []).forEach((dependency) => {
      if (!live.has(dependency)) {
        live.add(dependency);
        pending.push(dependency);
      }
    });
  }
  if (live.size) live.add('auth');
  return live;
}

const LIVE_DOMAINS = resolveLiveDomains((import.meta.env.VITE_API_DOMAINS ?? '').split(','));

/** True when `domain` is served by the REST API rather than the mock database. */
export const isLiveDomain = (domain) => !USE_MOCK_API || LIVE_DOMAINS.has(domain);

/** Simulated network latency for mock responses, so loading states are visible. */
export const MOCK_LATENCY_MS = 450;

/** True for the offline demo build (npm run build:demo → vite build --mode demo): mock data on purpose. */
export const IS_DEMO_BUILD = import.meta.env.MODE === 'demo';

/**
 * Shows the "demo accounts" helper on sign-in pages while running on mock
 * data — on the development server and in demo builds only, never in a
 * production build (which config/build-env.js also forces onto the real API).
 */
export const SHOW_DEMO_ACCOUNTS = USE_MOCK_API && (import.meta.env.DEV || IS_DEMO_BUILD);

export const PAGE_SIZE = {
  clinics: 6,
  doctors: 9,
  treatments: 9,
  table: 8,
  /** Clinic and doctor booking lists (paginated; the API returns the same page shape). */
  appointments: 10,
};
