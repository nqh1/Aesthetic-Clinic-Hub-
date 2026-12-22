# Aesthetic Clinic Hub

Discovery, comparison and booking platform for aesthetic clinics in Riyadh.

- **Frontend** (this folder): React + Vite + Tailwind CSS. By default all data comes from a local
  mock layer that mirrors the REST API.
- **Backend** ([`server/`](server/README.md)): Express + MongoDB (Mongoose). Every REST call the
  frontend makes is implemented: overlap-safe appointment booking, clinic and doctor portals,
  reviews, notifications, the treatment catalog, the discovery assistant, profiles, password change
  and password reset. Switch domains with `VITE_API_DOMAINS`, or all of them with
  `VITE_USE_MOCK_API=false`; see [`docs/backend-mapping.md`](docs/backend-mapping.md).

- **Visual source of truth:** the Google Stitch export (`stitch_aesthetic_clinic_hub/`).
- **Functional source of truth:** the GP1 requirements report (FR-1 … FR-8).

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # production build → dist/
npm run preview    # serve the production build
npm run lint       # ESLint (flat config)
```

Requires Node.js 20+ (22.9+ for the API). Copy `.env.example` to `.env.local` to change settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_USE_MOCK_API` | `true` | `true` = in-browser mock data; `false` = every domain calls the REST API |
| `VITE_API_DOMAINS` | *(empty)* | Comma-separated domains served by the API while the rest stay mock, e.g. `clinics,doctors,appointments,reviews,notifications,users,favorites` (dependencies are added automatically) |
| `VITE_API_BASE_URL` | `/api` | Base URL for REST calls (proxied by Vite in development) |
| `API_PROXY_TARGET` | `http://localhost:5000` | Dev server only (not exposed to the browser): where Vite proxies `/api` and `/media` |

Everything prefixed `VITE_` is bundled into the browser code, so none of these may hold a secret.
Server secrets live only in `server/.env`.

### Backend

```bash
npm run install:api                    # install server/ dependencies
cp server/.env.example server/.env     # set MONGODB_URI and JWT_SECRET
npm run db:setup:api                   # collections, indexes, migrations + verification (safe on real data)
npm run seed:api                       # development data (repeatable upsert)
npm run db:verify:api                  # read-only database health report
npm run dev:api                        # API on http://localhost:5000/api
npm run test:api                       # API and database test suite (uses a separate *_test database)
```

Then put `VITE_USE_MOCK_API=false` (everything on the API) or a `VITE_API_DOMAINS=…` list in
`.env.local` and run `npm run dev`. Installing MongoDB, Atlas, every database command, the booking
design and the security model are in [`server/README.md`](server/README.md).

Production status: **not production-ready yet** — see
[`docs/production-readiness.md`](docs/production-readiness.md) (load test, page-load measurements,
backup drill, deployment blockers) and the open decisions in
[`docs/supervisor-decisions.md`](docs/supervisor-decisions.md). Performance tools: `npm run perf:load`
and `npm run perf:pages` (`npm run perf:install` once).

## Demo accounts (mock mode only)

All accounts use the password **`Aesthetic@2026`**. The sign-in pages also list them as one-click
demo buttons, shown only while `VITE_USE_MOCK_API=true`. Accounts seeded into MongoDB by
`npm run seed:api` use the same password unless `SEED_PASSWORD` is set (development only).

| Role | Email | Sign in at | Lands on |
| --- | --- | --- | --- |
| Patient | `sara@demo.sa` | `/login` | `/patient/dashboard` |
| Clinic manager | `manager@dermaart.sa` | `/login/provider` → Administrator | `/clinic/dashboard` |
| Doctor | `reem.alsaud@dermaart.sa` | `/login/provider` → Practitioner | `/doctor/dashboard` |
| Platform admin | `admin@aestheticclinichub.sa` | `/login/provider` → Administrator | `/admin/dashboard` |

Providers can also sign in with their MOH license (clinics) or SCFHS number (doctors), as in the Stitch design.
Each sign-in page only accepts its own accounts: `/login` is for patients, the Provider Hub's
Administrator tab for clinic managers and admins, and its Practitioner tab for doctors. Using valid
credentials on the wrong page shows where to sign in instead (`WRONG_PORTAL`).

**Remember me** keeps the session after the browser closes (`localStorage`); unticked, the session
lasts for the browser session only (`sessionStorage`). With the API this becomes a persistent vs.
session cookie (the `remember` flag is already sent to `POST /auth/login`).

> **Mock authentication is not security.** In mock mode, passwords are compared in the browser and the
> "session" is a user object in browser storage. Route guards (`RequireRole`) are only there for UX.
> Real authentication, including JWT in HTTP-only cookies, password hashing and server-side role
> checks, belongs to the backend phase.

The mock database is saved in `localStorage` (`ach.mockdb`) so bookings and edits survive a reload.
It is reseeded every day so the relative appointment dates stay current. To reset it by hand, run
`__resetMockData()` in the browser console.

## Routes

| Area | Routes |
| --- | --- |
| Public | `/`, `/clinics`, `/clinics/:id`, `/doctors`, `/doctors/:id`, `/treatments`, `/treatments/:id`, `/clinic/register`, `/legal/:slug` |
| Auth | `/login`, `/login/provider`, `/signup`, `/forgot-password`, `/reset-password` |
| Booking | `/booking` (deep links: `?clinic=&service=&doctor=`), `/booking/clinic`, `/booking/service`, `/booking/doctor`, `/booking/date-time`, `/booking/confirmation`, `/booking/success` |
| Patient | `/patient/dashboard`, `/patient/appointments`, `/patient/appointments/:id`, `/patient/saved`, `/patient/reviews`, `/patient/profile` |
| Clinic | `/clinic/dashboard`, `/clinic/appointments`, `/clinic/services`, `/clinic/doctors`, `/clinic/schedule`, `/clinic/profile`, `/clinic/reviews` |
| Doctor | `/doctor/dashboard`, `/doctor/appointments`, `/doctor/schedule`, `/doctor/profile` |
| Admin | `/admin/dashboard`, `/admin/users`, `/admin/clinics`, `/admin/doctors`, `/admin/services`, `/admin/appointments`, `/admin/reviews` |

`/patient`, `/clinic`, `/doctor` and `/admin` redirect to their dashboards. Anyone can browse
the booking steps, but confirming a booking requires a patient sign-in (FR-5). After signing in,
the patient returns to the step they were on.

## Project structure

```
src/
  assets/images/     Stitch imagery, bundled locally (no external image URLs)
  components/
    common/          Design-system primitives: Button, Badge, Form fields, Modal/Drawer, Tabs, States, Skeleton…
    layout/          Header, Footer, DashboardShell (sidebar + mobile drawer)
    navigation/      Search dialog, district picker, user & notification menus, mobile menu
    clinic/ doctor/ treatment/ review/ appointment/ dashboard/ auth/   Domain components
  constants/         Brand, routes, roles, statuses, navigation, config
  data/              Mock seed data (clinics, doctors, treatments, users, appointments, reviews…)
  hooks/             useAsync, useQueryState, useDisclosure, useToast…
  layouts/           Root, Public, Booking and one layout per portal
  pages/             One folder per area (public, auth, booking, patient, clinic, doctor, admin)
  routes/            router.jsx (lazy-loaded pages) and RequireRole guard
  services/          API service layer (see below)
    mock/            In-browser mock DB, availability engine and view selectors
  store/             Zustand stores: auth, booking wizard, favorites, UI/toasts
  utils/             Formatting (SAR, Riyadh time), dates, Zod helpers, booking rules
server/              Express + MongoDB API (see server/README.md)
docs/                backend-mapping.md: entities → models → endpoints, migration status
```

### Design system

`tailwind.config.js` copies the Stitch Material 3 tokens exactly: colors (`primary`, `secondary`,
`surface-container-*`…), type scale (`display-lg` … `label-sm`), spacing (`space-xs` … `space-xl`,
`gutter`, `margin`), radii and shadows. Fonts are Playfair Display (headings) and Plus Jakarta Sans
(UI), both bundled with Fontsource. Stitch's Material Symbols are replaced by the closest Lucide icons.
`cn()` (in `utils/cn.js`) is `tailwind-merge` configured with the custom tokens, so `className`
overrides work as expected.

### Service layer and backend integration

Pages never read `src/data` directly. They call functions in `src/services/*Service.js`, and each
function has two paths:

```js
const LIVE = isLiveDomain('clinics');                         // VITE_USE_MOCK_API / VITE_API_DOMAINS

export function getClinicById(id) {
  if (LIVE) return http(`/clinics/${id}`);                    // real REST call
  return mockRequest(() => /* read the mock DB */);           // simulated latency + JSON clone
}
```

`services/apiClient.js` provides `http()`. It uses `fetch` with `credentials: 'include'`, so the
browser sends the HttpOnly session cookie. It unwraps the API's `{ success, data }` envelope, and throws an
`ApiError` carrying `status`, `code`, `fieldErrors` and `details`. Forms map `fieldErrors` onto
their fields. The API returns errors in this shape:

```json
{ "success": false, "message": "An account with this email already exists.", "code": "VALIDATION", "errors": { "email": "This email is already registered. Try signing in instead." } }
```

Domains move to the API one at a time with `VITE_API_DOMAINS` (any live domain also makes `auth`
live, since the API issues the session cookie). [`docs/backend-mapping.md`](docs/backend-mapping.md)
lists every `http()` call, the endpoints that exist and what each domain still needs. Keep
`VITE_USE_MOCK_API=true` until every domain is live and the regression passes in API mode.

### Business rules from the requirements report

The mock services and the API enforce the same rules; on the API they are enforced server-side
against MongoDB (see [`docs/backend-mapping.md` §4](docs/backend-mapping.md#4-booking-engine)).

| Rule | Where (mock · API) |
| --- | --- |
| FR-1 Unique email and mobile, checked before the verification code is sent; Saudi mobile (+966 5X XXX XXXX) | `authService.checkRegistrationAvailability`, `authService.register`, `utils/validation.js` |
| FR-3 Only verified clinics appear in search; admin approves applications | `mock/selectors.isPublicClinic`, `/clinic/register`, `/admin/clinics` |
| FR-5 Sign-in required to confirm; a patient's booking is created **Pending**; slot re-checked on confirm (409 if taken); idempotency key; price locked at booking | `appointmentService.createAppointment`, `store/bookingStore.js` · `server/src/services/appointment.service.js` |
| No overlapping active appointments for a doctor, even under concurrent requests | · `server/src/services/slotLock.js` (database-enforced) |
| The specialist must perform the chosen treatment — links are never trusted (re-checked in the wizard and by the service) | `utils/booking.reconcileBooking`, `appointmentService` |
| Availability from doctor schedules, leave, opening hours and existing bookings (Riyadh time) | `services/mock/availability.js` · `server/src/services/availability.service.js` |
| FR-6 Clinic accepts, declines or proposes a new time; allowed status transitions | `appointmentService.updateAppointmentStatus` |
| A proposed time waits for the patient: accept → confirmed at the new time; decline → request closed (a confirmed booking keeps its time) | `appointmentService.proposeNewTime`, `respondToProposal` |
| Check-in only on the visit day; no-show only after the start time; clinic cancel only before it | `utils/appointmentRules.js` (used by the services and the portals) |
| A treatment or specialist can't be removed while an active booking today or later needs it; listings with past visits are archived, not erased | `clinicService.deleteClinicService`, `doctorService.removeClinicDoctor` |
| FR-8 Reviews only after a completed visit; moderation before publishing | `reviewService.createReview`, `/admin/reviews` |
| Ratings, review counts and quality breakdowns are computed from published reviews (never stored as fixed numbers) | `mock/selectors` (`clinicRatingStats`, `doctorRatingStats`) |
| Clinic replies to reviews: 10–600 characters, one reply per review | `utils/validation.reviewReplyError`, `reviewService.replyToReview` |
| Saved clinics belong to the signed-in account; guest hearts are added on sign-in | `favoriteService`, `store/favoritesStore.js` |

Prices are in SAR and include VAT; the VAT share is shown at checkout. Online card payment comes in
Phase 2. For now patients pick "Pay at Clinic" or Tabby/Tamara installments, and the app takes no
payment.

## Quality notes

- Every data view has loading (skeleton), empty and error/retry states.
- Forms use React Hook Form with Zod schemas: inline errors, required markers, disabled submit
  while sending, and success feedback.
- Accessibility: skip link, landmarks, labelled controls, focus trapping and restoring in modals
  and drawers, `aria-current` on navigation, and reduced-motion support.
- Responsive: mobile navigation drawer, filters in a drawer, dashboard sidebar in a drawer, and
  tables that turn into cards on small screens.
- Pages are lazy-loaded. Vendor code is split into `react`, `motion` and `forms` chunks.
