# Aesthetic Clinic Hub

Discovery, comparison and booking platform for aesthetic clinics in Riyadh.

- **Frontend** (this folder): React + Vite + Tailwind CSS. By default all data comes from a local
  mock layer that mirrors the REST API.
- **Backend** ([`server/`](server/README.md)): Express + MongoDB (Mongoose). Every REST call the
  frontend makes is implemented: overlap-safe appointment booking, clinic and doctor portals,
  reviews, notifications, the treatment catalog, the discovery assistant, profiles, password change
  and password reset by e-mail (SMTP), server-side sessions that end after 60 days without activity,
  and rate limits shared between instances. Switch domains with `VITE_API_DOMAINS`, or all of them with
  `VITE_USE_MOCK_API=false`; see [`docs/backend-mapping.md`](docs/backend-mapping.md).

- **Visual source of truth:** the Google Stitch export (`stitch_aesthetic_clinic_hub/`).
- **Functional source of truth:** the GP1 requirements report (FR-1 … FR-8).

## Quick start

```bash
npm install
npm run dev          # http://localhost:5173 — demo mode (mock data, no backend needed)
npm run lint         # ESLint (flat config)
npm run test:web     # build-configuration tests (incl. real production and demo builds)
```

Requires Node.js 24.7+ (the API hashes passwords with Node's built-in Argon2id; the frontend alone
runs on Node 20+). Copy `.env.example` to `.env.local` to change development settings.

### Three ways to run the frontend

| Mode | Command | Data | Demo accounts |
| --- | --- | --- | --- |
| **Development / demo** | `npm run dev` | in-browser mock data (default), or the API with `VITE_USE_MOCK_API=false` / `VITE_API_DOMAINS` | shown while on mock data |
| **Production build** | `VITE_USE_MOCK_API=false VITE_API_BASE_URL=/api npm run build` → `dist/` | the REST API only | never — not even in the bundle |
| **Offline demo build** | `npm run build:demo` → `dist/` | mock data on purpose | shown |

`npm run build` **refuses to build** (and writes nothing) when `VITE_USE_MOCK_API` is not exactly
`false`, when `VITE_API_BASE_URL` is missing or not a path / `https://` URL, or when
`VITE_API_DOMAINS` is set; any mode refuses `VITE_` names that look like server secrets
(`config/build-env.js`, tested by `npm run test:web`). A production build never falls back to mock
data: if the API is down, pages show an error and retry state. `npm run preview` serves whatever was
built last.

Settings (all modes):

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_USE_MOCK_API` | `true` | `true` = in-browser mock data; `false` = every domain calls the REST API |
| `VITE_API_DOMAINS` | *(empty)* | Comma-separated domains served by the API while the rest stay mock, e.g. `clinics,doctors,appointments,reviews,notifications,users,favorites` (dependencies are added automatically) |
| `VITE_API_BASE_URL` | `/api` | Base URL for REST calls (proxied by Vite in development); **required** for a production build |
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
npm run smtp:check:api                 # check the SMTP settings for password-reset e-mail (prints no credentials)
ADMIN_PASSWORD='…' npm run admin:create:api -- --name="…" --email=… --confirm=<database>   # first administrator of a real database
```

Then put `VITE_USE_MOCK_API=false` (everything on the API) or a `VITE_API_DOMAINS=…` list in
`.env.local` and run `npm run dev`. Installing MongoDB, Atlas, every database command, the booking
design, sessions, SMTP, adding real clinic data and the security model are in
[`server/README.md`](server/README.md).

### Tests

| Command | What it runs | Needs |
| --- | --- | --- |
| `npm run test:web` | frontend build-configuration rules + real `vite build` runs (production refuses mock settings; production bundle has no demo data; demo build keeps it) | nothing |
| `npm run test:api` | API, database, authorization matrix, frontend↔API contract, 60-day session timeout (controlled clock), SMTP against a local test server, shared rate limits, payments mock, real-clinic onboarding (174 tests) | local MongoDB; uses a separate `*_test` database |
| `npm run e2e:install` once, then `npm run test:e2e` | 23 browser tests: demo mode with no API (0 API requests), production build on the API + a disposable `*_e2e_test` database, API outage, password reset by e-mail through a local SMTP server, honest messages, 36 pages × 3 widths for overflow and WCAG (axe-core), keyboard focus | local MongoDB and Google Chrome (`CHROME_PATH` if elsewhere) |
| `npm run routes:api` | prints the API route inventory (guards, validation, rate limits) | nothing |

Production status (Phase 7): **not production-ready yet** — the code is ready for a pilot
deployment, but it needs a production database with backups, an HTTPS deployment, a configured SMTP
account, monitoring and approved legal texts. See
[`docs/production-readiness.md`](docs/production-readiness.md) (test evidence, performance, SMTP,
security, backup drill, deployment checklists and blockers), the open decisions in
[`docs/supervisor-decisions.md`](docs/supervisor-decisions.md) and the audit report
[`docs/audit-report.md`](docs/audit-report.md) (Phase 6, with the Phase 7 update). Performance tools: `npm run perf:load` and
`npm run perf:pages` (`npm run perf:install` once).

## Demo accounts (demo mode and development only)

All accounts use the password **`Aesthetic@2026`**. The sign-in pages also list them as one-click
demo buttons, shown only on mock data in the development server or a demo build — never in a
production build. Accounts seeded into MongoDB by `npm run seed:api` use the same password unless
`SEED_PASSWORD` is set; they are marked as demo accounts, and an API running with
`NODE_ENV=production` refuses to sign them in (the seed itself refuses production).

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
session cookie: a remembered session lasts up to 90 days, an unremembered one 12 hours, and either
ends after **60 days without activity** (checked by the server; the background notification check
does not count as activity).

> **Mock authentication is not security.** In mock mode, passwords are compared in the browser and the
> "session" is a user object in browser storage. Route guards (`RequireRole`) are only there for UX.
> With the API, authentication is real: Argon2id password hashes, a JWT in an HTTP-only cookie and
> server-side role and ownership checks on every request.

**Demo data.** The mock database is saved in `localStorage` (`ach.mockdb`) so bookings and edits
survive a reload. It is reseeded every day so the relative appointment dates stay current. To reset
it by hand, run `__resetMockData()` in the browser console (available once the app has loaded demo
data), or clear the site's storage. It never touches MongoDB. The API database's development data is
reset with `npm --prefix server run seed -- --reset --confirm=<database name>` (development only;
the database name must be typed out).

Demo mode never sends anything: password reset shows "Demo mode: no email is sent" with a demo
link, and the sign-up code step is labelled as simulated ("no SMS is sent"). With the API, password
reset sends an e-mail through the configured SMTP server (in development the link goes to an outbox
folder instead), and sign-up has no code step (there is no SMS provider).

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
config/build-env.js  Frontend configuration safety checks (production vs demo builds)
e2e/                 Browser end-to-end tests (own package.json; puppeteer-core, axe-core)
perf/                Load test and page-load measurement (own package.json)
test/                Frontend build-configuration tests (node:test)
docs/                backend-mapping.md (endpoints, GP1 status), production-readiness.md,
                     supervisor-decisions.md, audit-report.md (Phases 6–7)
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
lists the endpoints and the route inventory; `server/test/contract.test.js` checks that every
`http()` call (80) reaches a route with the same method. Development keeps `VITE_USE_MOCK_API=true`
as its default; production builds must set it to `false`.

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

Prices are in SAR and include VAT; the VAT share is shown at checkout. Payments are mocked by
decision (online card payment is GP1 Phase 2): patients pick "Pay at Clinic" or installments as a
preference, and the app takes, records and stores no payment or card data.

## Quality notes

- Every data view has loading (skeleton), empty and error/retry states; an API failure is shown as
  an error, never replaced by demo data or reported as a success.
- Forms use React Hook Form with Zod schemas: inline errors, required markers, disabled submit
  while sending, and success feedback.
- Accessibility: skip link, landmarks, labelled controls, focus trapping and restoring in modals
  and drawers, `aria-current` on navigation, reduced-motion support, visible keyboard focus, and no
  serious/critical axe-core (WCAG 2.1 AA) findings on 36 pages at 390/768/1440 px (`e2e/ui-quality.test.js`).
- Responsive: mobile navigation drawer, filters in a drawer, dashboard sidebar in a drawer, and
  tables that turn into cards on small screens.
- Pages are lazy-loaded. Vendor code is split into `react`, `motion`, `forms` and `icons` chunks,
  and tiny shared chunks are merged (fewer round trips on slow mobile connections). A production
  build contains no mock data. Below-the-fold images load lazily; phones get a smaller hero crop
  and map image; the first image of the home and sign-in pages is requested before the app code
  (`src/main.jsx`).
