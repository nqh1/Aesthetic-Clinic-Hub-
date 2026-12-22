# Audit report — Phase 6 complete audit, with the Phase 7 update

> **Phase 7 update:** see [§16](#16-phase-7-update--hardening-smtp-60-day-inactivity-timeout-real-data-readiness)
> (changes, 27-item regression coverage, current GP1 traceability, open decisions). Sections 1–15
> are the Phase 6 record; where they disagree with §16, §16 describes the current code.

Aesthetic Clinic Hub · audited copy: `/Users/absarhassan/Desktop/abc/aesthetic-clinic-hub` (macOS).
Companion documents: [`production-readiness.md`](production-readiness.md) (evidence, performance,
security, deployment checklist, blockers), [`supervisor-decisions.md`](supervisor-decisions.md)
(open decisions), [`backend-mapping.md`](backend-mapping.md) (endpoints, route inventory).

## 1. Executive summary

- **Not production-ready.** Remaining blockers are mostly infrastructure (database with backups,
  HTTPS, monitoring), an e-mail provider, and supervisor decisions; mobile Slow-4G page speed still
  misses the 3 s target. Ordered list: [`production-readiness.md` §9](production-readiness.md#9-production-blockers-most-severe-first).
- **Demo mode is preserved and verified in a real browser with no API server:** all four demo
  accounts sign in and are confined to their role; the booking workflow works end to end; **zero API
  requests**; no console errors. All mock data, mock services and demo accounts are kept.
- **API mode works:** the production build against the Express API and a disposable MongoDB database
  books, accepts and cancels through the UI, resets a password, registers a patient; an API outage
  shows errors, never demo data.
- **The production build now refuses unsafe configuration:** `npm run build` fails (and writes
  nothing) unless `VITE_USE_MOCK_API=false` and `VITE_API_BASE_URL` are set; the production bundle
  contains no demo accounts, demo password or mock database. The demo build is a separate command.
- **Security fixes:** passwords now use **Argon2id** as GP1 requires (old scrypt hashes upgraded at
  sign-in, sessions kept); reset links and tokens are **never logged** (development outbox instead);
  the token travels in the URL fragment; seeded **demo accounts cannot sign in to a production
  server**; destructive commands need explicit confirmation; a 55-route authentication matrix and
  34 cross-tenant (IDOR) attempts are tested.
- **Honest UI:** the fake "Reminder sent", WhatsApp promises, the fake SMS code and "check your inbox"
  are gone or labelled as demo; nothing claims a message that was not sent.
- **Accessibility and performance:** contrast and structural WCAG issues fixed; no horizontal overflow
  at 390/768/1440 px; mobile Slow-4G LCP improved from 4.2–9.0 s to 3.2–5.7 s (desktop 0.9–1.8 s).
- **Tests:** API 118 → **135/135**; new frontend build tests **9/9**; new browser suite
  (18 tests). No existing test was deleted or weakened. No new application dependencies.

## 2. Scope, environment and limits

| Item | Finding |
| --- | --- |
| Repository path | The brief's Windows path (`C:\Users\BITHUB\…`) does not exist here; the macOS copy was audited. Changes made on the Windows copy since Phase 5, if any, are not covered. |
| Git | **Not a Git repository** — no status, branch, commits or uncommitted work to inspect; nothing was committed. No file outside this project was modified. |
| Runtime | Node 24.18.0; MongoDB 8.0.16 standalone from a temporary binary in the session scratch folder (the user declined a permanent install in Phase 3); Google Chrome. |
| Host behaviour | Battery power, lid closed: macOS slept every ~15–30 min. This invalidated the Phase 6 load-test attempts and caused navigation timeouts in two browser runs (re-run; see §5). |
| Data safety | Only disposable databases were reset or dropped (`*_test`, `*_e2e_test`, `*_perf_test`, `*_loadtest`). The development database `aesthetic_clinic_hub` was **not** reset, reseeded or modified (38 users, 56 appointments before and after). No `.env` value was printed or copied. |
| Not done (needs approval or infrastructure) | No deployment, HTTPS test, live security scan, e-mail/SMS provider, paid service, or business-policy change. |

## 3. What was already implemented (re-verified, not taken on trust)

| Earlier claim | Phase 6 evidence |
| --- | --- |
| 80 frontend calls map to backend routes | **Confirmed by a new test** (`server/test/contract.test.js`): 80 calls → 80 distinct routes, same methods |
| 82 routes incl. two health checks | **Confirmed** from the live router (`npm run routes:api`): 24 public, 3 optional session, 55 session |
| 14 collections, 49 indexes | **Confirmed** (`db:setup`/`db:verify`); unchanged in Phase 6 |
| API tests 118/118 | **Reproduced** (baseline run before any change: 118/118) |
| 500-user load test, 0 errors | Phase 5 result stands; **could not be reproduced** in Phase 6 (host sleep, §5) |
| Backup/restore drill | Phase 5 result; not repeated (no schema/index change) |
| Desktop page load ≤ 3 s; mobile 4.4–9.1 s | **Reproduced** at the start of Phase 6: desktop 1.1–2.7 s, mobile 4.2–9.0 s |
| Mock mode makes no API calls | **Confirmed by a new browser test** (0 `/api` or `/media` requests) |
| Production readiness gaps (email, HTTPS, monitoring) | Still open |

## 4. What changed in Phase 6 (and why)

| Area | Change | Files |
| --- | --- | --- |
| Production build safety | Build-time check: production builds need `VITE_USE_MOCK_API=false`, a safe `VITE_API_BASE_URL`, no `VITE_API_DOMAINS`; every mode refuses secret-like `VITE_` names; `build:demo` for the offline demo; demo-account panel only in development/demo builds | `config/build-env.js` (new), `vite.config.js`, `src/constants/config.js`, `package.json`, `.env.example` |
| Mock data out of production bundles | Mock database loads lazily on first use; seed-data modules declared side-effect free | `src/services/mock/mockDb.js`, `vite.config.js` |
| SEC-2 password hashing | Argon2id (Node built-in) with PHC format; legacy scrypt verified and upgraded at sign-in (compare-and-set, sessions untouched); `db:verify` counts hash families; Node ≥ 24.7 | `server/src/utils/password.js`, `auth.service.js`, `db/verify.js`, `scripts/lib/cli.js`, `server/package.json` (+lock `engines`) |
| Reset-link log safety | Delivery channels `outbox` (dev file, owner-only, pruned), `memory` (tests), `disabled` (prod); `log` = deprecated alias; token in URL fragment; response names the channel; page strips the token from the address bar | `delivery.service.js`, `config/env.js`, `auth.service.js`, `server.js`, `.gitignore`, `ForgotPasswordPage.jsx`, `ResetPasswordPage.jsx`, `authService.js` |
| Demo accounts vs production | `User.isDemo` set by the seed; production refuses sign-in, existing tokens and reset links for them | `models/User.js`, `auth.service.js`, `auth.controller.js`, `middleware/auth.js`, `seed/seedDatabase.js` |
| Destructive-command guards | `seed --reset` needs `--confirm=<database>`; API tests refuse a non-local server unless `MONGODB_URI_TEST` is explicit | `seed/seed.js`, `test/helpers.js` |
| Route inventory | Guard middleware named; inventory module and `npm run routes` | `routes/inventory.js` (new), `scripts/list-routes.js` (new), `middleware/{auth,validate,security}.js`, `routes/index.js` |
| Honest UI messages | Fake reminder/page/refreshment toasts, WhatsApp promises, "2 hours", fake SMS code, inbox claims, "team notified" removed or labelled (decision register E) | 15 page/component files listed in `supervisor-decisions.md` E |
| Accessibility | Text-only darker outline token (≥ 4.7:1), steppers muted by colour not opacity, opacity removed from small text on plum cells, `<dl>` grouping, keyboard-scrollable regions, radiogroup markup | `tailwind.config.js`, `BookingStepper.jsx`, `ClinicRegisterPage.jsx`, `UtilizationHeatmap.jsx`, `ClinicSchedulePage.jsx`, `ClinicsPage.jsx`, `HomePage.jsx`, `BookingClinicPage.jsx` |
| Performance | Icon chunk + small-chunk merging (136 → 44 JS files); phone crop of the hero; lazy, responsive map image; lazy thumbnails | `vite.config.js`, `src/assets/images/{index.js, home/hero-sanctuary-suite-portrait.jpg, misc/riyadh-map-800.jpg}`, `HeroSection.jsx`, `ClinicMap.jsx`, `ClinicDetailPage.jsx`, 10 components |
| Test tooling | Page-load script fails blank/broken pages and retries detached/timed-out runs; puppeteer-core 25 (audit) | `perf/page-load.js`, `perf/package.json` |
| Tests added | 17 API tests, 9 frontend build tests, 18 browser tests | `server/test/{password,authorization,contract}.test.js` (new), `account/config/readiness.test.js`; `test/build-env.test.js` (new); `e2e/*` (new) |
| Tests updated (not weakened) | Two assertions pinned to the old scrypt format now pin Argon2id; reset tests read the test outbox instead of the log and additionally assert the log contains no token; production-mode tests sign in with a real (non-demo) account because production now refuses demo accounts | `security.test.js`, `api.test.js`, `account.test.js`, `readiness.test.js`, `config.test.js` |
| Documentation | Updated: both READMEs, both `.env.example`, `backend-mapping.md`, `production-readiness.md`, `supervisor-decisions.md`; new: this report, `e2e/README.md` | `docs/`, `README.md`, `server/README.md` |

**Data migrations / index changes:** none. One optional field (`User.isDemo`, default `false`, never
serialised) was added; no index changed (still 14 collections, 49 indexes). Existing scrypt hashes
migrate lazily at sign-in (a hash cannot be converted without the password). Existing development
databases get `isDemo` when `npm run seed` is run again (not done here, to leave the user's database
untouched).

**New dependencies:** none for the app or the API. Test tooling only: `e2e/` (new package:
`puppeteer-core` 25.12.0, `axe-core` 4.13.0); `perf/` `puppeteer-core` 24 → 25.12.0.

## 5. Tests executed and results

| # | Check | Command | Result |
| --- | --- | --- | --- |
| 1 | Baseline before any change | lint, `test:api`, `db:setup:api`, `db:verify:api` | pass · 118/118 · consistent |
| 2 | Lint (final) | `npm run lint` | pass |
| 3 | Frontend build configuration (new) | `npm run test:web` | **9/9** |
| 4 | Unsafe production build | `npm run build` (no settings) | **refused**, exit 1, nothing written — expected |
| 5 | Production build | `VITE_USE_MOCK_API=false VITE_API_BASE_URL=/api npm run build` | pass |
| 6 | API + database (final) | `npm run test:api` | **135/135** in 21.8 s — account 10, api 32, authorization 6, booking 23, catalog 9, config 8, contract 1, database 10, domains 14, password 5, readiness 11, security 3, tracing 3 |
| 7 | Database (final) | `db:setup:api`, `db:verify:api` | consistent; 14 collections, 49 indexes; dev DB: 38 legacy scrypt hashes, 0 demo-flagged (seeded before Phase 6) |
| 8 | Seed reset guard | `seed --reset` without/with `--confirm` (disposable DB) | refused without; ran with it |
| 9 | Browser — demo mode, no API | `e2e/mock-mode.test.js` | **9/9** (re-run; the full-suite run had 8/9 with one navigation timeout while the host slept); 0 API requests; 0 console errors |
| 10 | Browser — production build on the API; outage | `e2e/api-mode.test.js` | **7/7** |
| 11 | Browser — keyboard focus | `e2e/ui-quality.test.js` (focus) | pass |
| 12 | Browser — overflow + axe (36 pages × 3 widths = 108 checks) | `e2e/ui-quality.test.js` / per area | Before fixes: 0 overflow, **serious contrast on 65 page/widths (353 elements)** + 4 structural rule types. After fixes: full run **pass** (108/108). After the final image changes, re-run per area (host sleep interrupted the full run): patient 15/15, clinic 21/21 (after fixing one newly exposed contrast cell), admin 21/21, public and doctor — see §5.1 |
| 13 | Frontend ↔ API contract | `server/test/contract.test.js` | 80/80 |
| 14 | Route inventory | `npm run routes:api` | 82 routes |
| 15 | Page load, 5 cold runs/page | `npm run perf:pages -- --runs=5` | desktop 0.94–1.80 s ✔ · mobile 3.24–5.72 s ✘ (start of phase: 1.11–2.73 s / 4.21–9.00 s) |
| 16 | Load test 500 users × 2 min | `npm run perf:load` | 3 attempts, **all invalid** (host slept; 937/956/702 s wall time). No errors or 5xx while awake; DB consistent afterwards. Phase 5 run remains the evidence |
| 17 | `npm audit` | root, server, perf, e2e | 7 (root, build-time Tailwind 3 toolchain) · 0 · 0 · 0 |
| 18 | Secret scan | value of `JWT_SECRET` across the repo; production bundle | 0 occurrences outside `server/.env`; bundle has no secrets or demo credentials |

### 5.1 Accessibility and layout audit on the final code

The full-suite run of `ui-quality.test.js` was interrupted by host sleep (navigation timeout, no
assertion failure), so the same audit (`e2e/ui-audit.js`, same rules) was run per area on the final
code:

| Area | Page/width checks | Horizontal overflow | Serious/critical axe violations |
| --- | --- | --- | --- |
| Public (13 pages) | 39 | 0 | 0 |
| Patient (5 pages) | 15 | 0 | 0 |
| Clinic portal (7 pages) | 21 | 0 | 0 — after fixing one cell newly exposed by the calendar date (`ClinicSchedulePage.jsx`: shift hours at 80 % opacity on plum, 3.54:1) |
| Doctor (4 pages) | 12 | 0 | 0 |
| Admin (7 pages) | 21 | 0 | 0 |
| **Total** | **108** | **0** | **0** (decorative `aria-hidden` step numbers on the home page are the documented exception) |

Keyboard focus: a visible indicator on every element reached with Tab (3 pages × 15 stops) — pass.

## 6. Audit table

Status categories: **Verified by executed test** · **Verified by code inspection only** · **Partially
verified** · **Not tested** · **Blocked by missing infrastructure** · **Not implemented** · **Out of
scope** · **Requires supervisor decision**. Priority: P0 blocks production · P1 before launch · P2 soon
after · P3 later.

| Area | Requirement or feature | Current implementation | Evidence found | Test performed | Result | Gap or risk | Recommended action | Priority | GP1 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Config | Production build cannot ship mock mode | `config/build-env.js` run by `vite.config.js` | `npm run build` refused without settings | `test:web` (real builds) | **Verified by executed test** | — (was blocker #2) | keep the check in CI | — | SEC-1 |
| Config | Production bundle without demo data/credentials | lazy mock DB, side-effect-free seed data | bundle scan | `test:web` | **Verified by executed test** | — | — | — | SEC-1 |
| Demo | Demo mode usable without API | mock services + in-browser DB | 0 `/api` requests | `e2e/mock-mode` 9/9 | **Verified by executed test** | — | — | — | — |
| Demo | Demo accounts per role, confined to role | `DEMO_ACCOUNTS`, `RequireRole` | 4 accounts sign in; other areas "Access restricted" | `e2e/mock-mode` | **Verified by executed test** | — | — | — | SEC-6 (UX) |
| Demo | Demo accounts cannot authenticate against production | `User.isDemo` + production refusal | sign-in, token and reset refused | `readiness.test.js` | **Verified by executed test** | existing dev DBs get `isDemo` only after re-seeding | re-run `npm run seed` on dev databases when convenient | P2 | SEC-1 |
| Demo | Safe demo reset | `__resetMockData()`; `seed --reset --confirm=<db>` | guard refused without confirm | manual run on disposable DB | **Verified by executed test** | — | — | — | — |
| API mode | Full workflow on the API | services + Express + MongoDB | book → accept → cancel; reset; sign-up | `e2e/api-mode` 7/7 | **Verified by executed test** | — | — | — | FR-5, FR-6 |
| API mode | No silent fallback / fake success on API failure | `http()` throws `ApiError`; no fallback code | 503 booking stays on confirmation, nothing stored; outage shows errors, no demo data, no `ach.mockdb` | `e2e/api-mode` | **Verified by executed test** | — | — | — | USE-2, REL-4 |
| Contract | 80 frontend calls ↔ routes | `src/services/*Service.js` | 80/80 distinct routes | `contract.test.js` | **Verified by executed test** | path match ≠ behaviour (behaviour covered by other suites) | — | — | MTN-1 |
| Backend | Layering route → validate → auth → controller → service → model | `routes/index.js`, controllers thin | services take plain data (no `req`/`res`) | code inspection + route inventory | **Verified by code inspection only** | — | — | — | MTN-1 |
| Backend | Every protected route authenticated | `authenticate` on 55 routes | 401 anonymous and forged token | `authorization.test.js` | **Verified by executed test** | — | — | — | SEC-1 |
| Backend | Role separation and record ownership (IDOR) | `requireRole` + service checks | 14 admin routes 403 for others; 34 cross-tenant attempts refused, no data change | `authorization.test.js`, booking/domains tests | **Verified by executed test** | — | — | — | SEC-6 |
| Backend | Envelopes, status codes, request ids, no stack traces | `respond.js`, `errorHandler.js`, `requestId.js` | consistent envelope; `requestId` on errors | api, tracing tests | **Verified by executed test** | — | — | — | MTN-3, USE-2 |
| Backend | Rate limiting behind a proxy | in-memory per IP; `TRUST_PROXY` | forged XFF ignored at 0 | readiness tests | **Partially verified** | per process, not shared | MongoDB-backed counter before multi-instance | P1 | SEC-4 |
| Backend | Graceful shutdown | `server.js` | SIGTERM → exit 0 < 5 s | readiness test | **Verified by executed test** | — | — | — | REL-1 |
| Booking | Availability rules (schedules, leave, hours, closed days, past, lead time, bookings) | `availability.service.js` | — | booking tests (23) | **Verified by executed test** | — | — | — | FR-5 |
| Booking | Atomic overlap prevention, concurrency | slot lock + compare-and-set | 10 simultaneous requests → 1 booking | booking tests; DB consistent after load attempts | **Verified by executed test** | — | — | — | FR-5, REL-4 |
| Booking | Trusted price/duration; eligible clinics/doctors | server-side lookup | — | booking tests | **Verified by executed test** | — | — | — | FR-5 |
| Booking | Clinic accept/decline/propose; patient cancel/reschedule; races | lifecycle + revision CAS | — | booking tests, e2e | **Verified by executed test** | response deadline undefined | decision B | P1 | FR-6 |
| Booking | Instant confirmation labels | flag stored, no effect | UI says "instant", booking Pending | e2e observation | **Requires supervisor decision** | UI over-promises | decision A | P0 | FR-5/6 |
| Booking | Cancellation policy texts | cancel until start, no fee | 5 texts say "24 hours" | code inspection | **Requires supervisor decision** | texts ≠ behaviour | decision C | P1 | — |
| Reviews | Only completed visits, moderation, derived ratings | `review.service.js` | — | domains tests | **Verified by executed test** | — | — | — | FR-8 |
| Notifications | Targeted, deduplicated, in-app | `notification.service.js` (`eventKey`) | in-app notification created on accept | booking tests, e2e | **Verified by executed test** | no external channel | decisions D/E (provider) | P2 | FR-6 |
| Database | Constraints, unique indexes, bounded pagination | Mongoose schemas, 49 indexes, `pageSize ≤ 100` | — | database tests, `db:verify` | **Verified by executed test** | — | — | — | REL-4 |
| Database | Repeatable setup/migrations/seed; integrity audit | `db:setup`, `db:migrate`, seed upsert, `db:verify` | consistent | database tests, final `db:verify` | **Verified by executed test** | — | — | — | REL-4 |
| Database | Destructive commands guarded | confirm flag, `_test` names, local-only | — | guard runs; tests | **Verified by executed test** | — | — | — | — |
| Database | Backup/restore | `mongodump`/`mongorestore` to a new DB | Phase 5 drill | Phase 5 drill | **Partially verified** | no schedule, retention, RPO/RTO | decision G; Atlas backups | P0 | REL-2 |
| Security | Password hashing bcrypt/Argon2 | **Argon2id** (was scrypt) | PHC hashes; legacy upgrade | password, security, api tests | **Verified by executed test** | legacy hashes remain until sign-in | — (lazy) | — | SEC-2 |
| Security | Reset tokens: hashed, expiring, single use, not logged | `auth.service.js`, delivery channels | logs scanned for token/link | account, readiness tests; e2e | **Verified by executed test** | no e-mail provider | decision D | P0 | — |
| Security | Session expiry after inactivity | fixed 12 h / 30 d | — | readiness test (expired token) | **Partially verified** | no inactivity timeout | decision J | P1 | SEC-5 |
| Security | HTTPS | HSTS + Secure cookies in production mode | — | readiness tests (headers only) | **Blocked by missing infrastructure** | no deployment | §8.1 checklist | P0 | SEC-3 |
| Security | CSRF, XSS, injection | Origin guard, SameSite, zod, escaping, CSP (API) | 0 `dangerouslySetInnerHTML` | api tests | **Verified by executed test** (API) | static-host headers | add headers at the host | P1 | SEC-4 |
| Security | Dependencies | — | root 7 build-time advisories | `npm audit` ×4 | **Partially verified** | Tailwind 3 toolchain | Tailwind 4 migration (separate) | P2 | — |
| Security | Secrets handling | `server/.env` 600, no `VITE_` secrets | 0 leaks | scan; build-env test | **Verified by executed test** | — | — | — | — |
| UI honesty | No false delivery claims | truthful copy; demo labels | — | e2e (both modes) | **Verified by executed test** | — | — | — | USE-2 |
| UI honesty | Compliance/marketing claims | unchanged | 8 claim sites | code inspection | **Requires supervisor decision** | may be untrue | decision K | P0 | — |
| Frontend | Responsive 390/768/1440 | Tailwind layouts | 0 overflow on 36 pages | `ui-quality` | **Verified by executed test** | — | — | — | USE-4 |
| Frontend | Accessibility (contrast, structure, focus) | fixes in §4 | axe 0 serious/critical (decorative exempt) | `ui-quality`, per-area | **Verified by executed test** | no screen-reader user test | manual AT review | P2 | USE-2/4 |
| Frontend | Loading / empty / error states | `States.jsx`, skeletons | outage shows errors | e2e outage | **Partially verified** | not every page tested in outage | extend outage test to portals | P3 | USE-2 |
| Performance | Desktop page load ≤ 3 s | production build | 0.94–1.80 s | page-load 5 runs | **Verified by executed test** (local) | profile undefined | decision G | P1 | PER-1 |
| Performance | Mobile Slow 4G ≤ 3 s | as above | 3.24–5.72 s | page-load 5 runs | **Partially verified (fails)** | SPA round trips, images | pre-render, image CDN, HTTP/2 | P1 | PER-1 |
| Performance | 500 users, p95 ≤ 2 s | API | Phase 5: 0 errors; Phase 6 runs invalid | load test | **Partially verified** | not on this code/staging | valid local run, then staging | P1 | PER-2/3/4 |
| Ops | Logging, monitoring, uptime | JSON logs, health endpoints | — | tracing tests | **Blocked by missing infrastructure** | no collection/alerting | host setup | P0 | REL-1/3, AVL-1 |
| Ops | Maintenance notices | none | — | — | **Not implemented** | — | decision G | P2 | AVL-2 |
| Scope | Payments | preference only | "launches in Phase 2" | — | **Out of scope** (pending confirmation) | — | decision H | P2 | FR-7, PER-5 |
| Scope | Usability without training; UI consistency | Stitch tokens | — | — | **Not tested** | no user study | 5-user usability test; visual review | P2 | USE-3, USE-5 |

## 7. GP1 requirement traceability

"Latest result" is from Phase 6 unless stated. Statuses use the categories of §6.

| ID | Requirement (meaning) | Current implementation | Files / endpoints | Evidence (tests) | Latest result | Remaining gap | Priority | Final status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| FR-1 | Register with name, e-mail, password, phone; unique e-mail; password ≥ 6 | patient registration; unique e-mail and mobile; password ≥ 8 with letter + digit (stricter); API mode has no SMS step | `POST /auth/register`, `/auth/register/check`; `auth.service.js`; `SignupPage.jsx` | api tests; password test; `e2e/api-mode` sign-up; `e2e/mock-mode` demo sign-up | pass | phone ownership not verified (not required by GP1) | — | **Verified by executed test** |
| FR-2 | Log in with credentials → session/JWT; session expires after inactivity | Argon2id check, JWT in HttpOnly cookie, portals; fixed lifetime | `POST /auth/login`, `GET /auth/me`; `session.js` | api, readiness, password tests; e2e sign-ins | pass | no inactivity expiry | P1 | **Partially verified** (decision J) |
| FR-3 | Clinic registration; admin approval; only approved clinics visible | registration → `pending`; admin approve/reject; public queries only `verified` | `POST /clinics/register`, `PATCH /admin/clinics/:id/status` | domains, booking, catalog tests | pass | document upload not implemented (fields only) | P3 | **Verified by executed test** |
| FR-4 | Search and filter by keyword, price, rating, location, treatment; active clinics only | `GET /clinics` with all filters, sort, pagination | `clinic.service.js` | api tests; e2e clinics page | pass | — | — | **Verified by executed test** |
| FR-5 | Book treatment/date/time; created Pending; slot must be available; logged in | availability engine, atomic slot lock, idempotency, Pending | `POST /appointments`, `/availability*` | booking tests (23); e2e both modes | pass | "instant confirmation" labels contradict Pending | P0 | **Verified by executed test** + **Requires supervisor decision** (A) |
| FR-6 | Clinic accepts/rejects/reschedules; user notified; respond within defined time | accept/decline/propose; in-app notifications; no deadline | `PATCH /appointments/:id/status`, `/propose` | booking tests; e2e accept | pass | deadline undefined | P1 | **Partially verified** (decision B) |
| FR-7 | Secure payment processing | not implemented; payment preference only | — | — | — | — | — | **Out of scope** (decision H) |
| FR-8 | Rate/review after completed visit; verified users only; rating updated | eligibility, moderation, derived ratings, replies | `POST /reviews`, `/reviews/:id/reply`, admin moderation | domains tests | pass | — | — | **Verified by executed test** |
| FR-9 | Admin controls the platform (approve, delete, update) | admin console: users, clinics, doctors, treatments CRUD, appointments, reviews, overview | 14 `/admin/*` routes | domains, catalog, authorization tests | pass | admins view but do not change appointments (by design) | — | **Verified by executed test** |
| REL-1 | Minimal downtime, high availability | health/readiness endpoints, graceful shutdown, fail-fast start, reconnect | `/health`, `/health/db`, `server.js` | readiness, config, database tests | pass | no deployment, redundancy or monitoring | P0 | **Partially verified** |
| REL-2 | No loss of confirmed appointments | single committed writes; repairable slot lock; restore drill | `db:verify`, §7.4 | Phase 5 drill; database tests | pass (local) | no production backups; RPO/RTO undefined | P0 | **Partially verified** (decision G) |
| REL-3 | Automatic error logging | JSON logs with request id; unexpected errors with stack | `logger.js`, `errorHandler.js` | tracing, readiness tests | pass | log persistence/alerting is a host task | P1 | **Verified by executed test** (logging) |
| REL-4 | Data consistency across modules | slot lock, CAS, reference audit, domain dependency rule | `slotLock.js`, `integrity.js` | booking, database tests; DB consistent after load attempts | pass | — | — | **Verified by executed test** |
| USE-1 | Search and book within 5 steps after login | 5-step wizard with deep links | `/booking/*` | e2e booking (both modes) | pass | — | — | **Verified by executed test** |
| USE-2 | Clear, actionable validation and error messages | field errors, error/retry states, truthful messages | `Form.jsx`, `States.jsx` | api tests; e2e (503 booking, outage) | pass | — | — | **Verified by executed test** |
| USE-3 | Usable without training within 10 minutes | — | — | none | — | needs a usability study | P2 | **Not tested** |
| USE-4 | Responsive on mobile, tablet, desktop | Tailwind responsive layouts | 36 pages | `ui-quality` (390/768/1440) | pass | — | — | **Verified by executed test** |
| USE-5 | Consistent UI standards (colours, type, spacing) | Stitch tokens in `tailwind.config.js` | — | code inspection only | — | no visual-consistency review | P2 | **Not tested** |
| PER-1 | Pages load within 3 s on standard connections | production build optimised (§11) | — | page-load 5 runs | desktop pass; mobile fail | "standard" undefined; mobile 3.2–5.7 s | P1 | **Partially verified** (decision G) |
| PER-2 | Appointment confirmation within 2 s | booking p95 12–13 ms locally | `POST /appointments` | Phase 5 load test; Phase 6 partial runs | pass (local) | staging | P1 | **Partially verified** |
| PER-3 | ≥ 500 concurrent users | — | — | Phase 5: 500 users, 0 errors; Phase 6 runs invalid (host sleep) | pass (Phase 5, local) | valid run on this code; staging | P1 | **Partially verified** |
| PER-4 | Search results within 2 s | search p95 6–7 ms locally | `GET /clinics` | load tests | pass (local) | staging, large dataset | P1 | **Partially verified** |
| PER-5 | Payment validation within 5 s | no payments | — | — | — | — | — | **Out of scope** (decision H) |
| SEC-1 | Access restricted to authenticated users | `authenticate` on 55 routes; reviewed public list | route inventory | authorization tests | pass | — | — | **Verified by executed test** |
| SEC-2 | One-way hashing with bcrypt/Argon2 | **Argon2id** (Phase 6); legacy scrypt upgraded at sign-in | `utils/password.js` | password, security, api tests | pass | legacy hashes until each user signs in | — | **Verified by executed test** |
| SEC-3 | HTTPS for all endpoints and transport | Secure cookies + HSTS in production mode | — | readiness tests (headers only) | — | no HTTPS deployment | P0 | **Blocked by missing infrastructure** |
| SEC-4 | Prevent SQL injection, XSS, CSRF | zod validation, escaped search, Origin guard, SameSite, CSP (API), React escaping | `validate.js`, `security.js` | api, security tests | pass | static-host headers; live scan | P1 | **Verified by executed test** (API) |
| SEC-5 | Session cookie expires after inactivity | fixed lifetime; expired tokens rejected | `session.js` | readiness test | pass (fixed expiry) | no inactivity timeout | P1 | **Partially verified** (decision J) |
| SEC-6 | Role separation (User, Clinic, Admin) | route roles + record ownership in services | 82-route inventory | authorization (IDOR) tests | pass | — | — | **Verified by executed test** |
| SCL-1 | Expand beyond Riyadh | districts are Riyadh data; city not a field | `constants/domain.js` | code inspection | — | multi-city needs a city model | P3 | **Partially verified** |
| SCL-2 | Add modules without regressions | domain-separated services; 135 + 9 + 18 tests | — | test suites | pass | — | — | **Partially verified** (inspection + tests) |
| MTN-1 | High cohesion, low coupling | layered architecture; route inventory | `src/routes`, services | code inspection; contract test | pass | — | — | **Verified by code inspection only** |
| MTN-2 | Clean code, naming, inline documentation | lint clean; module docs | — | `npm run lint` | pass | — | — | **Verified by code inspection only** |
| MTN-3 | Central trace identifier in logs | request ids in headers, errors, every log line | `requestId.js`, `requestContext.js` | tracing tests | pass | — | — | **Verified by executed test** |
| AVL-1 | 24/7 availability except scheduled updates | none (no deployment) | — | — | — | hosting, monitoring, redundancy | P0 | **Blocked by missing infrastructure** |
| AVL-2 | Scheduled downtime broadcast in advance | none | — | — | — | feature + policy | P2 | **Not implemented** (decision G) |

**Recommendations are rule-based, not AI.** GP1 describes "AI-based recommendation features" (and
lists AI recommendations under Phase 2). The implemented discovery assistant maps focus area ×
objective to one catalog treatment through 15 fixed rules (`server/src/constants/recommendations.js`,
identical to `src/data/recommendations.js` by test) and counts verified clinics and available
specialists from the database. It uses no personal data and no machine learning; it must not be
described as AI. Empty results are handled (counts 0, `priceFrom: null`).

## 8. Demo data and mock behaviour inventory

All demo data lives in `src/data/*.js`; the mock database (`src/services/mock/mockDb.js`) copies it
into `localStorage` (`ach.mockdb`, reseeded daily); `npm run seed` writes the same records to
MongoDB. Nothing was removed or changed in Phase 6.

| Data | Records (seed) | Notes |
| --- | --- | --- |
| Users | 38: 16 patients (1 suspended — `maryam.s@mail.sa`), 8 clinic accounts, 13 doctors, 1 admin | password `Aesthetic@2026` (mock and default seed); seeded copies are `isDemo` |
| Demo sign-in accounts | 4 — `sara@demo.sa` (patient), `manager@dermaart.sa` (clinic), `reem.alsaud@dermaart.sa` (doctor), `admin@aestheticclinichub.sa` (admin) | one-click panel on development server and demo build only; each verified in the browser (role home + "Access restricted" elsewhere) |
| Clinics | 8: 6 verified, 2 pending (`lumina-dermatology`, `al-nuaim-sanctuary`) | pending clinics hidden from search and booking (FR-3) |
| Doctors | 14 profiles (13 active, 1 pending); 13 weekly schedules; 3 leave ranges (relative dates) | |
| Specialties / treatments / clinic listings | 7 / 30 / 35 (34 available) | prices per clinic listing |
| Appointments | 56: completed 31, confirmed 14, pending 5, rescheduled 1, checked-in 1, in-session 1, cancelled 1, no-show 1 | dates relative to "today" |
| Reviews | 15: 13 approved, 2 pending | ratings derived from approved reviews |
| Notifications / saved clinics | 9–12 / 3 | |
| Recommendation rules | 15 (area × goal) | identical in mock and API (test) |

**Mock-only behaviour (labelled):** sign-in checked in the browser (not security); password reset
returns a demo link ("Demo mode: no email is sent"); sign-up shows a simulated code step ("no SMS is
sent"); `__resetMockData()` reloads the seed. **Verified:** demo workflows run with no API server and
make 0 API requests; API mode never creates `ach.mockdb` or `__resetMockData`; business rules match
between modes (Phase 3/4 parity checks, unchanged code paths; Phase 6 browser workflows in both
modes). **Isolation:** demo data exists only in the browser, in development databases and in demo
builds; production bundles contain none, and a production API refuses seeded accounts.

**Reference data read directly by the UI in both modes** (static taxonomy, not demo records):
specialties, amenities, filter options, marketing content and legal texts from `src/data`. In API
mode these labels are not fetched from the database; they match the seeded values, but an admin
changing specialties in the database would not see the labels change (there is no specialty editor
today). Recommendation: serve them from the API if they become editable (P3).

## 9. External integrations inventory

| Integration | Status | Detail |
| --- | --- | --- |
| In-app notifications | **Fully implemented and tested** | created per event, deduplicated, both modes |
| Password-reset e-mail | **Implemented but not configured** (no provider) — **requires provider credentials and approval** | development outbox; production 503; plan and exact settings in production-readiness §5 |
| Development outbox | **Fully implemented and tested** | file per message, owner-only, never logged |
| SMS (sign-up code) | **Not implemented**; **simulated in demo mode** (labelled) | API mode has no code step |
| WhatsApp messages / reminders | **Not implemented** | "Send Reminder" says nothing was sent; preference stored only |
| WhatsApp contact links (`wa.me`) | real links the visitor uses | the "24/7" claim and numbers need confirmation (decision K) |
| Payments | **Not implemented — out of scope** (decision H) | preference only |
| Push notifications | **Not implemented** | |
| Maps | static illustration | no map provider; "Open in Google Maps" is a plain link |
| Error reporting service | **Not implemented** | the error page no longer claims "our team has been notified" |

No fake integration was added, no provider selected, no account created, no message sent.

## 10. Security findings and remediation

| Finding | Severity | Remediation (Phase 6) | Status |
| --- | --- | --- | --- |
| scrypt instead of GP1's bcrypt/Argon2 | High (requirement) | Argon2id + lazy upgrade | **Fixed, tested** |
| Live reset links/tokens written to development logs; token in query string | Medium | dev outbox; fragment token; log-scan tests | **Fixed, tested** |
| Production build defaulted to mock mode (demo credentials and in-browser "auth" in production) | High | build refuses; bundle cleaned | **Fixed, tested** |
| Seeded demo accounts (public password) could sign in to any database they were seeded into, incl. production | High | `isDemo` + production refusal | **Fixed, tested** |
| `seed --reset` could wipe whatever `MONGODB_URI` pointed at | Medium | `--confirm=<database>` | **Fixed, verified** |
| Tests could create/drop a `_test` database on a remote cluster | Low | local-only unless explicit | **Fixed** |
| No authorization regression net across all routes | Medium | 55-route 401 matrix, admin/patient role matrix, 34 IDOR attempts | **Added, passing** |
| Session expires only after a fixed time | Medium (GP1 SEC-5) | — | **Open** (decision J) |
| No HTTPS deployment | High | checklist | **Open** (infrastructure) |
| Build-toolchain advisories (Tailwind 3) | Low (build-time) | documented | **Accepted** until Tailwind 4 migration |
| puppeteer-core advisories (tooling) | Low | upgraded to 25.12.0 | **Fixed** |
| In-memory rate limits | Medium (multi-instance) | — | **Open** |
| Unverified compliance claims in UI | Medium (legal) | — | **Open** (decision K) |

## 11. Performance findings

- **Before:** each page needed 35+ JavaScript files of ~1 KB queued behind 6 connections (~4 s on
  Slow 4G), the production entry chunk carried the whole mock database (220 KB), and large JPEGs
  (hero 153 KB, map 379 KB) started late.
- **Changes:** described in §4; no dependency added, no redesign.
- **Results (5 cold runs):** desktop Fast 4G LCP 0.94–1.80 s (pass); mobile Slow 4G 3.24–5.72 s
  (fail; was 4.21–9.00 s). Details and remaining work in production-readiness §4.2.
- **Backend:** queries are indexed (49 indexes, verified); pagination bounded (`pageSize ≤ 100`);
  search and availability p95 4–7 ms under local load; sign-in got ~4× faster with Argon2id.
- **Remaining targets:** pre-rendering of public pages, an image CDN with responsive sizes for API
  images, HTTP/2, deferring the animation library, a valid 500-user run and a staging run.
  Production-scale performance is **not verified**.

## 12. Supervisor decisions still required

A instant confirmation · B response deadline · C cancellation wording/policy · D reset-email
provider · G performance and recovery targets (PER-1 profile, PER-3 criteria, uptime, RPO/RTO,
backup frequency/retention, maintenance notices) · H payments scope · I smaller items · **J**
inactivity timeout · **K** compliance/marketing claims · **L** publishing a demo site. Details:
[`supervisor-decisions.md`](supervisor-decisions.md). E and F were completed under the Phase 6 brief.

## 13. Remaining deployment blockers (most severe first)

1. Production database with backups, RPO/RTO, restore drill (REL-2).
2. HTTPS deployment and verification (SEC-3).
3. Password-reset e-mail provider (decision D).
4. Instant-confirmation and cancellation wording (decisions A, C).
5. Compliance/marketing claims confirmed or reworded (decision K).
6. Session inactivity timeout (decision J).
7. Log collection, alerting, uptime monitoring (REL-1/3, AVL-1).
8. Mobile page speed (PER-1, decision G).
9. Valid load test on this code, then staging (PER-2/3/4).
10. Multi-instance rate limiting and `TRUST_PROXY`.
11. Response deadline and payments scope (decisions B, H).
12. Tailwind 4 migration for build-tool advisories; live security scan of the deployed site.

## 14. Commands to reproduce

See [`production-readiness.md` §10](production-readiness.md#10-reproduce-the-checks); in short:

```bash
npm install && npm run install:api && npm run e2e:install && npm run perf:install
npm run lint && npm run test:web
npm run build                                               # must fail (unsafe config)
VITE_USE_MOCK_API=false VITE_API_BASE_URL=/api npm run build && npm run build:demo
npm run test:api && npm run db:setup:api && npm run db:verify:api && npm run routes:api
npm run test:e2e && npm run ui:audit
for d in . server perf e2e; do (cd $d && npm audit); done
```

## 15. Next steps

1. Supervisor: decide A, B, C, D, G, H, J, K, L (each entry lists the options and a recommendation).
2. Run `npm run test:e2e` and the 500-user load test once more on mains power (the audit host
   slept); then stage the deployment (Atlas with backups, HTTPS, log shipping, monitoring).
3. With decision D approved: implement the e-mail adapter per production-readiness §5.
4. With decision G: performance work for the chosen PER-1 profile (pre-rendering, image CDN).
5. Re-run `npm run seed` on development databases so seeded accounts are flagged `isDemo`.

---

## 16. Phase 7 update — hardening, SMTP, 60-day inactivity timeout, real-data readiness

This section supersedes §7 (traceability), §12 (decisions) and §13 (blockers) for the current code.
Sections 1–15 remain the Phase 6 record. Evidence and checklists:
[`production-readiness.md`](production-readiness.md).

**Decisions confirmed in the Phase 7 brief:** demo data and demo mode preserved; the backend must
support real data; SMTP for e-mail; payments stay mocked; **session inactivity timeout 60 days**.

### 16.1 What changed

| Area | Change | Why |
| --- | --- | --- |
| Sessions | Server-side session records (`sessions` collection); the cookie's JWT names the record (`sid`). **60-day inactivity timeout** (`SESSION_IDLE_DAYS`) enforced on every protected route; passive requests (`GET /auth/me`, `X-Session-Activity: background`) never extend it; activity written at most every 5 min with a conditional `$max`. Absolute end kept separate: 12 h, or **90 days** with "Remember me" (was 30 — a 30-day cap would make a 60-day rule unreachable; decision J2). Sign-out revokes the session; password change ends the others; reset ends all; tokens without `sid` are refused | approved policy (GP1 FR-2, SEC-5) |
| SMTP | `PASSWORD_RESET_DELIVERY=smtp` with nodemailer 10.0.16: settings only from `SMTP_*`, no provider or port hard-coded; STARTTLS required unless implicit TLS; certificates validated, TLS ≥ 1.2; timeouts; message sent in the background so the answer is identical for every address; "accepted by the SMTP server (delivery to the inbox is not confirmed)" logged only on acceptance; a refusal or error removes the stored token; nothing secret logged; `npm run smtp:check`; start-up check; in-flight messages finish on shutdown | approved mechanism (decision D) |
| Configuration | production accepts only `smtp`/`disabled` delivery, requires an `https` `APP_URL` and TLS for SMTP; `SMTP_USER`/`SMTP_PASS` together; `RATE_LIMIT_STORE` | unsafe production settings fail at start-up |
| Rate limiting | MongoDB store (`ratelimitcounters`, TTL, one atomic update per request), default in production; same window rules as the memory store; store failure → 503 | several instances must share one limit |
| Real data | `npm run admin:create` (first administrator of a real database; `--confirm=<database>`; never a demo account); onboarding guide in `server/README.md` | a real database had no way to get an administrator |
| Claims | platform-wide compliance and marketing claims removed or qualified (verified/MOH/SCFHS/board-certified wording, encryption, "secure", "confidential", review counts, endorsement figures, "Ministry of Health-licensed clinics", and "licensed by the Saudi Ministry of Health" in the profile text generated for every newly registered clinic); legal pages labelled as drafts not yet reviewed by a legal adviser; intake-note texts say who can read them | decision K: no evidence for the claims |
| Frontend | background header on the session check and notification poll; forgot-password copy makes no delivery claim; first image of `/` and `/login` requested before the app code | timeout correctness; truthful messages; mobile LCP |
| Dependencies | `vite` 7.3.6 → **7.3.7** (five dev-server advisories); `nodemailer` added to `server/` | security; SMTP |
| Tests | +39 API tests (135 → 174), +5 browser tests (18 → 23), all earlier tests kept | see §16.2 |

Not changed (no approved decision): booking state machine, instant-confirmation wording, cancellation
rules and texts, response deadlines, pending-booking expiry, fees, payment flow.

### 16.2 Regression coverage (the brief's 27 items)

| # | Item | Test | Result |
| --- | --- | --- | --- |
| 1 | Demo accounts and role restrictions | `e2e/mock-mode.test.js` | pass |
| 2 | Demo booking end to end | `e2e/mock-mode.test.js` | pass |
| 3 | Zero API requests in mock mode | `e2e/mock-mode.test.js` (request log) | pass, 0 requests |
| 4 | API persistence across server restart | `server/test/readiness.test.js` (real process stopped and restarted) | pass |
| 5 | API outage without mock fallback | `e2e/api-mode.test.js` | pass |
| 6 | Production build refuses unsafe settings | `test/build-env.test.js` | pass |
| 7 | Production bundle without demo credentials | `test/build-env.test.js` | pass |
| 8 | Real clinic and doctor data validation | `onboarding.test.js`, `domains.test.js` | pass |
| 9 | Clinic-specific prices and durations | `onboarding.test.js` (950 SAR / 45 min from the listing), `booking.test.js`, `catalog.test.js`, `payments.test.js` | pass |
| 10 | Availability and booking overlap | `booking.test.js` (incl. 10 simultaneous requests) | pass |
| 11 | Cancellation and rescheduling | `booking.test.js` | pass |
| 12 | Review eligibility | `domains.test.js` | pass |
| 13 | Notification targeting and deduplication | `booking.test.js` ("notified exactly once", own notifications only) | pass |
| 14 | Password change and reset | `account.test.js`, `session.test.js`, `smtp.test.js`, `e2e/smtp-reset.test.js` | pass |
| 15 | SMTP configuration and failure handling | `config.test.js`, `smtp.test.js` (refusal, unreachable server, TLS not offered) | pass |
| 16 | Reset-token secrecy in logs | `account.test.js`, `smtp.test.js`, `readiness.test.js` | pass |
| 17 | No false e-mail delivery claims | `e2e/smtp-reset.test.js`, `e2e/api-mode.test.js`, `smtp.test.js` | pass |
| 18 | Payment mock isolation | `payments.test.js` | pass |
| 19 | 60-day inactivity expiry | `session.test.js` (controlled clock) | pass |
| 20 | Absolute session expiry | `session.test.js` (12 h, 90 days) | pass |
| 21 | Logout and password-reset session invalidation | `session.test.js` | pass |
| 22 | Cross-account authorization | `authorization.test.js` (34 IDOR attempts) | pass |
| 23 | Migration and seed safety | `database.test.js` | pass |
| 24 | Backup/restore | manual drill — `production-readiness.md` §7.4 | pass: identical restore into a new database; no overwrite without `--drop` |
| 25 | Responsive layout and accessibility | `e2e/ui-quality.test.js` (36 pages × 3 widths, axe) | pass |
| 26 | Production-safe error handling and logging | `readiness.test.js`, `tracing.test.js` | pass |
| 27 | Rate limiting and proxy handling | `ratelimit.test.js`, `readiness.test.js`, `security.test.js` | pass |

### 16.3 Tests executed (Phase 7)

lint pass · `test:web` 9/9 · `test:api` **174/174** · `test:e2e` **23/23** · `db:setup`/`db:verify`
consistent (16 collections, 54 indexes) · load test 500 users, 0 errors · page load 5 runs ·
`npm audit` ×4. Details: [`production-readiness.md` §2](production-readiness.md#2-checks-executed).
Two existing test helpers now sign in at the pinned test date, because a session older than 60 days
correctly ends; no assertion was changed or removed.

### 16.4 GP1 requirement traceability (Phase 7)

| ID | Requirement (meaning) | Implementation | Files / endpoints | Evidence | Result | Remaining gap | Priority | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| FR-1 | Registration; unique e-mail; password rule | as Phase 6 (≥ 8 with letter + digit) | `POST /auth/register` | api, password, onboarding; e2e | pass | phone not verified (not required) | — | **Verified by executed test** |
| FR-2 | Log in → session; expires after inactivity | server-side sessions; **60-day inactivity timeout**; absolute 12 h / 90 d; revocation | `session.service.js`, `middleware/auth.js`, `/auth/*` | `session.test.js` (14), api, readiness | pass | J2 (absolute lifetime) to confirm | P3 | **Verified by executed test** |
| FR-3 | Clinic registration; approval; only approved visible | as Phase 6; onboarding through the API verified | `/clinics/register`, `/admin/clinics/:id/status` | domains, onboarding | pass | document upload (N); practitioner review (M) | P1 | **Verified by executed test** (documents **Not implemented**) |
| FR-4 | Search and filter | as Phase 6 | `GET /clinics` | api, onboarding; e2e | pass | — | — | **Verified by executed test** |
| FR-5 | Booking created Pending; slot available | as Phase 6; listing price/duration | `POST /appointments` | booking, onboarding, payments; e2e | pass | instant-confirmation wording (A) | P0 | **Verified by executed test** + **Requires supervisor decision** (A) |
| FR-6 | Accept/reject/reschedule; notify; respond in time | as Phase 6 | `/appointments/:id/status`, `/propose` | booking; e2e | pass | deadline undefined (B) | P1 | **Partially verified** |
| FR-7 | Payment processing | preference only; nothing can be recorded as paid | `constants/domain.js` | `payments.test.js` | pass (isolation) | — | — | **Out of scope** (mocked by decision) |
| FR-8 | Reviews after completed visit | as Phase 6 | `/reviews` | domains | pass | — | — | **Verified by executed test** |
| FR-9 | Admin management | as Phase 6 + first-admin bootstrap | `/admin/*`, `admin:create` | domains, catalog, onboarding, authorization | pass | — | — | **Verified by executed test** |
| REL-1 | Minimal downtime | health checks, graceful shutdown, restart persistence, multi-instance-ready limits and sessions | `server.js`, `/health*` | readiness, ratelimit | pass (local) | no deployment, redundancy, monitoring | P0 | **Partially verified** |
| REL-2 | No loss of confirmed appointments | single committed writes; `db:verify`; local backup drill | production-readiness §7.4 | database tests; Phase 7 drill (16 collections, 54 indexes, `dbHash` identical) | pass (local) | no production backups; RPO/RTO undefined (G) | P0 | **Partially verified** |
| REL-3 | Automatic error logging | JSON logs with request ids | `logger.js` | tracing, readiness | pass | log retention/alerting (host) | P1 | **Verified by executed test** (logging) |
| REL-4 | Data consistency | slot lock, CAS, `db:verify`; consistent after the 500-user test | `slotLock.js`, `integrity.js` | booking, database; load test | pass | — | — | **Verified by executed test** |
| USE-1 | Book within 5 steps | 5-step wizard | `/booking/*` | e2e both modes | pass | — | — | **Verified by executed test** |
| USE-2 | Clear messages | field errors; truthful reset copy | `ForgotPasswordPage.jsx` | api; e2e smtp-reset, api-mode | pass | — | — | **Verified by executed test** |
| USE-3 | Usable without training | — | — | — | — | usability study | P2 | **Not tested** |
| USE-4 | Responsive | — | 36 pages | `ui-quality` | pass | — | — | **Verified by executed test** |
| USE-5 | Consistent UI | Stitch tokens | `tailwind.config.js` | inspection | — | visual review | P2 | **Not tested** |
| PER-1 | Pages < 3 s | production build; early hero preload | `vite.config.js`, `main.jsx` | page load 5 runs | desktop 0.92–1.79 s pass; mobile 3.13–4.76 s **fail** | mobile; "standard connection" undefined (G) | P1 | **Partially verified** |
| PER-2 | Confirmation < 2 s | — | `POST /appointments` | load test | p95 14 ms (local) | staging | P1 | **Partially verified** |
| PER-3 | 500 concurrent users | — | — | load test 500 × 2 min | 26,755 requests, 0 errors (local) | staging | P1 | **Partially verified** |
| PER-4 | Search < 2 s | — | `GET /clinics` | load test | p95 6 ms (local) | staging, larger data | P1 | **Partially verified** |
| PER-5 | Payment validation < 5 s | no payments | — | — | — | — | — | **Out of scope** |
| SEC-1 | Authenticated access | `authenticate` + session record | route inventory | authorization, session | pass | — | — | **Verified by executed test** |
| SEC-2 | One-way hashing | Argon2id | `utils/password.js` | password, onboarding | pass | — | — | **Verified by executed test** |
| SEC-3 | HTTPS | Secure cookies, HSTS; production SMTP requires TLS and https `APP_URL` | config | readiness, config | headers only | no HTTPS deployment | P0 | **Blocked by missing infrastructure** |
| SEC-4 | Injection, XSS, CSRF | as Phase 6 | `validate.js`, `security.js` | api, security | pass | live scan of a deployment | P1 | **Verified by executed test** (API) |
| SEC-5 | Session expires after inactivity | **60 days**, server-side; background requests excluded | `session.service.js` | `session.test.js` | pass | — | — | **Verified by executed test** |
| SEC-6 | Role separation | route roles + ownership | 82 routes | authorization, session | pass | — | — | **Verified by executed test** |
| SCL-1 | Beyond Riyadh | Riyadh districts only; new clinics get a default map location (O) | `constants/domain.js`, `clinic.service.js` | inspection | — | city model | P3 | **Partially verified** |
| SCL-2 | Add modules without regressions | domain modules; 174 + 9 + 23 tests | — | test suites | pass | — | — | **Partially verified** |
| MTN-1 | Cohesion, low coupling | layered; route inventory | — | inspection, contract test | pass | — | — | **Verified by code inspection only** |
| MTN-2 | Clean code | lint clean | — | `npm run lint` | pass | — | — | **Verified by code inspection only** |
| MTN-3 | Central trace id | request ids everywhere | `requestId.js` | tracing | pass | — | — | **Verified by executed test** |
| AVL-1 | 24/7 availability | none | — | — | — | hosting, monitoring | P0 | **Blocked by missing infrastructure** |
| AVL-2 | Downtime broadcast | none | — | — | — | feature + policy (G) | P2 | **Not implemented** |

Recommendations remain **rule-based** (15 fixed rules, no personal data, no AI) — unchanged.
Regulatory compliance (MOH, SCFHS, PDPL) is **not** claimed: this is an engineering audit, not legal
certification; the evidence each claim would need is listed in `supervisor-decisions.md` K.

### 16.5 Development database incident

The development database was kept in the session's temporary folder (no permanent MongoDB is
installed). macOS's periodic `/tmp` cleanup deleted part of it (the WiredTiger version file and most
index files) and the MongoDB binary. The damaged directory was **not modified**; a copy was repaired
and fully recovered (14 collections, original document counts, 49 indexes; `db:verify` consistent),
then upgraded by `db:setup` to the Phase 7 schema. All Phase 7 tests ran on separate, disposable
`*_test` databases. Recommendation: move development data to a durable MongoDB and re-seed it.
Details: production-readiness §2.2.

### 16.6 Real-data gaps found (need decisions)

- **M — practitioner credentials:** a clinic can add a doctor who is listed and bookable at once; no
  administrator checks the SCFHS licence first (`POST /clinics/:id/doctors`).
- **N — licence documents:** the registration form records document names and sizes only; no file
  is uploaded or stored.
- **O — map location:** newly registered clinics get the Riyadh centre as coordinates
  (`server/src/services/clinic.service.js:457`), so their map pin is wrong until edited.

### 16.7 Decisions and blockers

Open decisions: A, B, C, G, I, J2, L, M, N, O and legal-text approval (K) —
[`supervisor-decisions.md`](supervisor-decisions.md). Ordered blockers:
[`production-readiness.md` §9](production-readiness.md#9-production-blockers-most-severe-first).
