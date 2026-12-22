# Aesthetic Clinic Hub — API

Express 5 + MongoDB (Mongoose 8) REST API for the Aesthetic Clinic Hub frontend.

It serves **every** REST call the frontend makes (80/80):
- **Appointment booking end to end** — availability from doctor schedules, leave, opening hours and
  existing bookings; booking with database-enforced overlap protection; patient cancel/reschedule;
  clinic accept/decline/propose/visit workflow; admin oversight; in-app notifications.
- **Clinics, doctors, reviews, users, saved clinics, the treatment catalog** (public and admin) and
  the rule-based **discovery assistant**.
- **Accounts** — sign-in, registration, sessions, roles, profile editing, password change, and
  password reset with single-use hashed tokens.
- Validation, health checks, structured logs with request ids.

[`docs/backend-mapping.md`](../docs/backend-mapping.md) lists every endpoint, the data model, the
booking, account and catalog design, the GP1 requirement status and the open business decisions.

## Requirements

- Node.js **24.7 or newer** (built-in Argon2id password hashing; also uses `--env-file-if-exists`,
  `--watch` and `node:test`). The server stops at start-up with a clear message on older versions.
- MongoDB **7 or newer**: a local server (standalone is fine — no replica set needed) or Atlas.

## Setup on your computer

```bash
# 1. MongoDB (macOS, Homebrew). Homebrew 7 asks you to trust MongoDB's official tap once.
brew tap mongodb/brew
brew trust --formula mongodb/brew/mongodb-community
brew install mongodb-community
brew services start mongodb-community          # or, without auto-start at login: brew services run mongodb-community

# 2. API dependencies and settings (from the repository root)
npm run install:api
cp server/.env.example server/.env              # skip if server/.env already exists
#    then set MONGODB_URI and JWT_SECRET in server/.env (see below)

# 3. Database: collections, indexes, migrations, then development data
npm run db:setup:api
npm run seed:api
npm run db:verify:api

# 4. Run the API and the frontend
npm run dev:api                                 # terminal 1 — http://localhost:5000/api
npm run dev                                     # terminal 2 — http://localhost:5173
```

In `server/.env`:

- `MONGODB_URI=mongodb://127.0.0.1:27017/aesthetic_clinic_hub` for the local server, or an Atlas URI.
- `JWT_SECRET`: a long random value, e.g. the output of
  `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.

To use the API from the frontend, create `.env.local` in the repository root with either

```bash
VITE_USE_MOCK_API=false          # every domain on the API (full API mode)
# or, domain by domain:
VITE_API_DOMAINS=clinics,doctors,appointments,reviews,notifications,users,favorites,treatments,recommendations
```

Domains not listed stay on mock data. Dependencies are added automatically (`appointments` brings
`clinics`, `doctors` and `notifications`; `reviews` brings `appointments`; `treatments` brings
`clinics`; `recommendations` brings `treatments` and `appointments`; any live domain brings `auth`). Seeded accounts use `SEED_PASSWORD`, or the frontend demo password when it is
unset (development only).

The server refuses to start, with exit code 1 and a list of every problem, when the configuration is
invalid or MongoDB is unreachable.

### Docker or Atlas instead of Homebrew

```bash
docker run -d --name ach-mongo -p 27017:27017 -v ach-mongo-data:/data/db mongo:8
# MONGODB_URI=mongodb://127.0.0.1:27017/aesthetic_clinic_hub
```

Atlas: create a cluster; a database user with `readWrite` on `aesthetic_clinic_hub` only; allow only
your own IP in **Network Access**; put the `mongodb+srv://…` URI (password URL-encoded) in
`server/.env` or your host's secret store. The URI is a secret: never put it in a frontend `.env*`
file or a `VITE_` variable. Logs print it with the password masked.

## Database commands

All of them validate the environment first (same rules as the server) and exit with code 1 on any
problem. The table shows the commands inside `server/`. From the repository root add `:api`
(e.g. `npm run db:setup:api`) and pass flags after a double `--`
(e.g. `npm run seed:api -- -- --reset --confirm=aesthetic_clinic_hub`).

| Command | What it does | Safe on real data? |
| --- | --- | --- |
| `npm run db:setup` | Creates missing collections, creates missing indexes (**never drops**), applies pending migrations, then runs the verification report. | Yes — run it on every deploy. |
| `npm run db:verify` | Read-only report: connection, server version and topology, every collection, missing / unexpected indexes, pending migrations, broken references, inconsistent appointment fields, and slot-lock consistency. | Yes (read-only). |
| `npm run db:verify -- --repair-reservations` | Rebuilds the slot lock from the active appointments (derived data), e.g. after a crash left an orphan reservation. | Yes, while bookings are quiet. |
| `npm run db:migrate` | Applies pending data migrations (also part of `db:setup`), each once, recorded in `migrations`. | Yes. |
| `npm run db:indexes` | Creates missing indexes; lists indexes the models no longer declare. `-- --drop-extra` removes those deliberately. | Yes (without `--drop-extra`). |
| `npm run seed` | Development data: setup, then **upsert by id** of the frontend seed data, slot lock rebuild and verification. Repeatable without duplicates; keeps data created in the app and existing passwords. Refuses `NODE_ENV=production`. | Development only. |
| `npm run seed -- --reset --confirm=<database>` | Empties the seeded collections first. Without `--confirm` naming the connected database exactly, nothing is changed (a wrong `MONGODB_URI` cannot be wiped by accident). | Development only. |

Every seeded account is marked `isDemo` (they share the published demo password): an API running with
`NODE_ENV=production` refuses to sign them in, keep their sessions or send them reset links.
`db:verify` reports how many demo accounts and legacy (pre-Phase 6 scrypt) password hashes exist.

**Destructive operations, all guarded:** `seed --reset` (needs `--confirm=<database>`, refuses
production), `db:indexes -- --drop-extra` (indexes only, explicit flag), the test suites (only a
database whose name ends in `_test`, and only on this machine unless `MONGODB_URI_TEST` is set), the
browser tests (only a local `*_e2e_test` database), the load test (localhost only; never an API that
reports `production` unless it is a local production-mode process). Restores go into a **new**
database (`--nsFrom/--nsTo`, docs/production-readiness.md §7.4) — never `mongorestore --drop` onto a
live database.

Appointment and leave dates in the seed are relative to the day you seed; re-run it to refresh "today".

## Booking engine (summary)

Full design: [`docs/backend-mapping.md` §4](../docs/backend-mapping.md#4-booking-engine).

- **Availability** (`services/availability.service.js`): Stitch grid start times that fit the visit
  inside the doctor's weekly block and the clinic's opening hours, not on leave or closed days, not in
  the past, more than 30 minutes ahead today, and not overlapping the doctor's active appointments
  (`reserved` = held by pending requests, `booked` = confirmed). Riyadh time throughout.
- **Workflow** (GP1 FR-5/FR-6): patient bookings start **pending**; the clinic or treating doctor
  accepts, declines or proposes another time; check-in → in session → completed on the visit day.
  Pending, confirmed, rescheduled, checked-in and in-session appointments hold their time; cancelled,
  declined, completed and no-show release it.
- **Overlap protection** (`services/slotLock.js`): each active appointment claims its time range in a
  per-doctor-per-day `slotreservations` document with one atomic conditional update, so concurrent
  requests cannot book overlapping times of any length. Works on standalone MongoDB (no transactions).
- **Consistency**: every appointment change is compare-and-set on `revision` (concurrent edits → 409);
  the price, duration, status and patient always come from the database and the session.
- **Idempotency**: a repeated booking request with the same key returns the original booking; a
  repeated status change is a no-op; notifications are unique per recipient and event.

## Scripts

| From the repository root | Inside `server/` | What it does |
| --- | --- | --- |
| `npm run install:api` | `npm ci` | Install the API's dependencies. |
| `npm run dev:api` | `npm run dev` | Start with file watching; reads `server/.env`. |
| `npm run start:api` | `npm start` | Start without watching (production). |
| `npm run db:setup:api` / `db:verify:api` / `db:migrate:api` / `db:indexes:api` | `npm run db:setup` … | See [Database commands](#database-commands). |
| `npm run seed:api` | `npm run seed` | Development data (upsert; `-- --reset --confirm=<database>` to empty first). |
| `npm run routes:api` | `npm run routes` | Prints the route inventory (access, role guard, validation, rate limit, handler) read from the live router. |
| `npm run smtp:check:api` | `npm run smtp:check` | Checks the `SMTP_*` settings (connect, TLS, login); `-- --to=<address>` sends one test message. Prints no credentials. |
| `npm run admin:create:api` | `npm run admin:create` | Creates the first administrator of a real database (`ADMIN_PASSWORD=… -- --name=… --email=… --confirm=<database>`). |
| `npm run test:api` | `npm test` | API and database tests (see [Tests](#tests)). |

## Environment variables

`server/.env.example` lists all of them, with placeholders only. `server/.env` is git-ignored.

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test` or `production`. |
| `PORT` | `5000` | |
| `MONGODB_URI` | **required** | `mongodb://` or `mongodb+srv://`. |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | `5000` | How long to wait for MongoDB before failing. |
| `JWT_SECRET` | **required** | At least 32 characters. In production the `.env.example` placeholder is rejected. |
| `SESSION_IDLE_DAYS` | `60` | **Approved policy:** a session ends after 60 days without qualifying activity (see [Sessions](#sessions-60-day-inactivity-timeout)). |
| `SESSION_TTL_HOURS` | `12` | Absolute lifetime without "Remember me" (browser-session cookie). |
| `REMEMBER_ME_DAYS` | `90` | Absolute lifetime with "Remember me". Must exceed `SESSION_IDLE_DAYS` (the server warns otherwise); 90 awaits confirmation (decision J2). |
| `RATE_LIMIT_STORE` | `mongodb` in production, `memory` otherwise | `mongodb` shares rate-limit counters between API instances (collection `ratelimitcounters`). |
| `CLIENT_ORIGINS` | `http://localhost:5173` | Comma-separated origins allowed for CORS with credentials and for state-changing requests. |
| `COOKIE_SECURE` | `true` in production | Must be `true` in production (HTTPS). |
| `COOKIE_SAME_SITE` | `lax` | `none` requires `COOKIE_SECURE=true`. |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front of the API, for correct client IPs. |
| `MEDIA_DIR` | `../src/assets/images` | Folder served at `/media` (seeded images). |
| `LOG_REQUESTS` | `true` in development | One line per request: method, path, status and time. |
| `SEED_PASSWORD` | frontend demo password | Password for new seeded accounts (seed script only). |
| `APP_URL` | first `CLIENT_ORIGINS` entry | Public frontend address used in password-reset links (never the request's Host). **Required, https, in production with SMTP.** |
| `PASSWORD_RESET_DELIVERY` | `outbox` (development), `memory` (tests), `disabled` (production) | `smtp` e-mails the link (see [SMTP](#password-reset-e-mail-smtp)); `outbox` writes each message to a file in `DEV_OUTBOX_DIR` — never to the log; `disabled` answers 503 instead of pretending to send. `log` is the old name of `outbox`. Production accepts only `smtp` or `disabled`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` | — | Required with `smtp`. Use what your provider documents. |
| `SMTP_SECURE` | `false` | `true` = implicit TLS (usually port 465); `false` = STARTTLS. |
| `SMTP_REQUIRE_TLS` | `true` | With `SMTP_SECURE=false`, refuse servers without STARTTLS. Production cannot set `false`. Certificates are always verified. |
| `SMTP_USER`, `SMTP_PASS` | — | Both or neither. Never logged or printed. |
| `SMTP_TIMEOUT_MS` | `10000` | Connection, greeting and socket timeout. |
| `DEV_OUTBOX_DIR` | `.dev-outbox` | Development outbox folder (relative to `server/`, git-ignored, owner-only files). |
| `PASSWORD_RESET_TTL_MINUTES` | `30` | Reset-link lifetime (the API reports it; the page shows it). |

## Architecture

```
src/
  server.js        Entry point: config, MongoDB, listen, graceful shutdown.
  app.js           Express app: helmet, CORS, JSON body limit, cookies, /media, /api, errors.
  config/env.js    Validates the environment with zod, then freezes the config.
  db/              connection.js (no command buffering: outages answer 503 at once),
                   setup.js (collections, indexes), migrations.js, integrity.js, verify.js.
  constants/       Roles, statuses, the appointment state machine, booking rules.
  models/          User, Clinic, Specialty, Treatment, ClinicService, Doctor, DoctorSchedule,
                   DoctorLeave, Appointment, SlotReservation, Review, SavedClinic, Notification, Migration.
  validators/      zod request schemas (same rules and messages as the frontend forms).
  middleware/      requestId (MTN-3), validate, authenticate, optionalAuth, requireRole, originGuard,
                   rateLimit, requestLogger, notFoundHandler, errorHandler.
  routes/          URL → middleware → controller.
  controllers/     HTTP only: read req.valid, call a service, send the response.
  services/        Business logic and database access (no Express objects): availability, slotLock,
                   appointment, appointmentViews, notification, review, clinic, doctor, treatment,
                   recommendation, account, auth, delivery (outbound messages).
  utils/           ApiError, response envelope, pagination, passwords, session cookie, Riyadh time,
                   clock, logger (JSON lines), requestContext (AsyncLocalStorage).
seed/              Development seed (loads src/data/*.js from the frontend).
scripts/           db-setup, db-verify, db-migrate, sync-indexes (+ lib/cli.js).
test/              node:test suites over real HTTP and MongoDB.
```

## Sessions (60-day inactivity timeout)

Each sign-in creates a record in the `sessions` collection; the HttpOnly session cookie (a signed
JWT) names it. On every request the API checks that the record exists, that its **absolute end** has
not passed (12 hours, or `REMEMBER_ME_DAYS` = 90 with "Remember me"), that it has had **qualifying
activity within the last 60 days**, and that the account is active (not suspended, same token
version, not a demo account on a production server).

- **Qualifying activity:** an authenticated request the user causes — opening a page that loads
  data, submitting a form. `lastActivityAt` is written at most every 5 minutes, with a conditional
  update (concurrent requests cannot move it backwards).
- **Not activity:** the session check when the app starts (`GET /auth/me`), requests marked
  `X-Session-Activity: background` (the frontend marks the header's notification feed), health checks
  and unauthenticated requests.
- **Ended on the server:** logout deletes the record (a copied cookie stops working); a password
  change ends the other sessions and keeps this one; a password reset ends all of them; an idle or
  expired record is refused and removed. Sessions are shared by every API instance (they live in
  MongoDB) and survive restarts.
- Tokens issued before Phase 7 name no session: those users sign in once more.
- Demo mode (mock data) has no server sessions; the timeout applies to the API.

## Password reset e-mail (SMTP)

With `PASSWORD_RESET_DELIVERY=smtp` and the `SMTP_*` settings, reset links are e-mailed through your
SMTP server (nodemailer). The request answers immediately and identically for every address; the
e-mail is sent in the background, so neither the answer nor its timing reveals whether an account
exists or how the mail server behaved. The page therefore says a link **is being e-mailed** — never
that it arrived. The log records "accepted by the SMTP server" (acceptance, not proof of delivery to
the inbox) or the SMTP error code; never the link, token, address or credentials. If the server does
not accept the message, the token is removed and the person can request a new link at once.

Check a configuration (connects and logs in; sends one message only with `--to`):

```bash
npm run smtp:check:api                                  # from the repository root
npm run smtp:check:api -- --to=you@your-domain          # one test message to your own address
```

Automated tests never send real e-mail: they use a local SMTP server (`test/smtp-server.js`).

## Password reset in development

There is no e-mail in development by default. With `PASSWORD_RESET_DELIVERY=outbox`, request a reset
in the app ("Forgot your passcode?") — the page says that no email was sent — then open the newest
file in `server/.dev-outbox/`. The log only names that file; the link and token are never logged:

```json
{"level":"info","msg":"password reset message written to the development outbox (not e-mailed)","requestId":"…","userId":"usr-…","file":".dev-outbox/2026-…-password-reset-usr-….txt"}
```

Links look like `http://localhost:5173/reset-password#token=…` (the token is in the fragment, which
browsers never send to a server). A link works once and expires after 30 minutes; using it signs
every session of that account out. Expired messages are removed from the outbox automatically. To
try SMTP locally, point `SMTP_HOST`/`SMTP_PORT` at a local mail catcher and set
`SMTP_REQUIRE_TLS=false` (development only).

## Adding real clinic data safely

Real records enter through the application's validated workflows — never through the demo seed, and
nothing here invents clinics, doctors, prices or patients:

1. Point `MONGODB_URI` at a **new, dedicated** database (never one that was seeded with demo data).
2. `npm run db:setup` (collections, indexes, migrations) and `npm run db:verify` (must be consistent,
   with **0 demo accounts**).
3. Create the first administrator (there is no public admin sign-up):
   `ADMIN_PASSWORD='<strong password>' npm run admin:create -- --name="…" --email=… --confirm=<database>`
   (the password is read from the environment and never printed; an existing e-mail is refused).
4. Each clinic applies at `/clinic/register` (licence numbers validated, unique). Check its MOH
   licence, commercial registration and medical director outside the app (documents are not uploaded
   — decision N), then approve it in **Admin → Clinics**.
5. The clinic signs in, adds its specialists (Clinic → Doctors), sets their weekly hours and leave
   (Clinic → Schedule), and lists treatments with its own prices and durations (Clinic → Services).
6. Check that the clinic shows in search and in the treatment price comparison, and that times are
   offered only within the specialists' hours and opening times.
7. Make a test booking as a real patient account; accept, then cancel it.
8. Restart the API and confirm the records are still there; `npm run db:verify` again.
9. Take a backup and restore it into a separate database (docs/production-readiness.md §7.4).

`test/onboarding.test.js` runs steps 4–7 through the API on every test run.

## Logs and request ids

Every request gets an id: a well-formed incoming `X-Request-Id` header is kept, anything else is
replaced by a UUID. It is returned in the `X-Request-Id` response header, in every error body
(`requestId`), and in every log line of that request. Logs are JSON lines (`time`, `level`, `msg`,
`requestId`, …); access logs (on by default in development, `LOG_REQUESTS`) record method, path
without the query string, status and duration. Secret-looking fields are masked.

## Security

- **Access**: every booking operation is authenticated; role and record ownership are checked on the
  server for every read and write. Other people's records answer 404 (their existence is not revealed).
  Admins can view appointments but not change them.
- **Passwords** (GP1 SEC-2): Argon2id from Node's built-in crypto (RFC 9106 profile: 64 MiB, 3
  passes, 4 lanes), 16-byte salt per hash, PHC string format, constant-time comparison; a decoy check
  for unknown accounts; credential fields are `select: false` and never serialised. Accounts created
  before Phase 6 hold scrypt hashes: they still sign in, and the hash is replaced by Argon2id at that
  sign-in (compare-and-set, sessions untouched). `db:verify` counts the remaining legacy hashes.
- **Demo accounts**: seeded accounts (`isDemo`) cannot sign in, keep a session or get a reset link on
  a production server.
- **Sessions**: HS256 JWT in the HttpOnly `ach_session` cookie (SameSite=Lax, Secure in production)
  naming a server-side session record; it ends after **60 days without activity** or at its absolute
  end (12 h, or 90 days with "Remember me"), at sign-out, or when the password changes; the user is
  reloaded on every request and suspension ends sessions at once. See "Sessions (60-day inactivity
  timeout)" above.
- **CSRF / CORS**: state-changing requests from an `Origin` outside `CLIENT_ORIGINS` get 403; CORS
  allows only `CLIENT_ORIGINS` with credentials.
- **Rate limits**: sign-in, registration, clinic registration, forgot/reset password and password
  change share 20 / 15 min per IP; booking submissions 30 / 10 min per IP. `RATE_LIMIT_STORE`:
  `mongodb` (the production default, Phase 7) keeps the counters in the `ratelimitcounters`
  collection, so every instance shares one budget and a restart does not reset it (one atomic update
  per request; if MongoDB is unreachable the limited routes answer 503, never "allowed");
  `memory` (the development default) keeps them per process. In development every request through
  the Vite proxy comes from 127.0.0.1, so all local users share one budget. Behind a production proxy
  set `TRUST_PROXY` to the number of proxies, or every visitor shares the proxy's address.
- **Account security**: profile edits only touch the signed-in account's permitted fields; a
  password change needs the current password and ends other sessions; reset tokens are random,
  stored only as SHA-256 hashes, expire, work once (atomic update) and end every session.
- **Input**: every body, query and parameter is validated; unknown fields (e.g. `role`, `status`,
  `priceCharged`) are dropped; search text is escaped; bodies are limited to 100 kB.
- **Errors**: the standard envelope everywhere; no stack traces or database messages; duplicate keys
  → 409; database outage → 503 `DATABASE_UNAVAILABLE`.
- **Secrets**: only `server/.env` (git-ignored) or the host's secret store; nothing secret in `VITE_*`.
- **Not implemented**: payment processing (mocked by decision — only a payment preference is stored);
  SMS / WhatsApp / push delivery and e-mail other than password reset (notifications are in-app);
  phone verification at sign-up (the API has no code step; demo mode shows a labelled simulation);
  HTTPS termination (needs a deployment).

## Tests

```bash
npm run test:api      # reads MONGODB_URI from server/.env, or set MONGODB_URI_TEST
```

The suites use a separate database whose name ends in `_test` (they refuse any other name, and a
non-local server unless `MONGODB_URI_TEST` names it deliberately), seed it, run 174 tests over real
HTTP and MongoDB, and drop that test database at the end:

- **booking** — availability (working blocks, opening hours, closed days, leave, past dates, Riyadh
  day boundaries, 30-minute lead time, reserved/booked states), booking validation against the
  database, overlapping visits of different lengths, 10 simultaneous requests for one time, racing
  overlapping requests, idempotent retries, clinic-staff bookings, accept/decline/cancel/reschedule/
  propose/complete, invalid transitions, ownership, concurrent decisions, notifications.
- **domains** — reviews (FR-8 eligibility, uniqueness, moderation, derived ratings, replies), clinic
  menu/profile/dashboard/registration, doctor roster/schedules/leave/workstation, admin oversight.
- **database** — idempotent setup, unknown indexes reported but kept, migrations ledger, repeatable
  seed, broken-reference detection, orphan reservation repair and self-healing, 503 when MongoDB is down.
- **account** — profile edits (protected fields ignored, uniqueness, other accounts untouched),
  password change (current password, other sessions end, this one kept), password reset (generic
  answers, hashed single-use tokens in the link fragment, expiry, racing resets, cooldown, suspended
  accounts, 503 when delivery is disabled); links read from the test outbox and **never present in
  the logs**; the development outbox file is owner-only and the log names only the file.
- **password** — Argon2id PHC hashes with unique salts, legacy scrypt hashes still verify and are
  upgraded at sign-in without ending sessions, malformed/tampered/oversized hashes rejected, new
  accounts never demo accounts.
- **authorization** — the route list read from the live router: every route is a reviewed public
  route or needs a session; all 55 session routes answer 401 anonymously and with a forged token;
  all 14 admin routes refuse patients, clinic staff and doctors; patient-only routes refuse staff;
  34 cross-tenant attempts (IDOR) are refused and change no record; owners still have access.
- **contract** — all 80 frontend `http()` calls reach 80 distinct routes with the same method; only
  the health checks are API-only.
- **catalog** — treatment list/search/sort/pagination, offers only from bookable listings at verified
  clinics, popular row, suggestions, admin CRUD rules; the discovery assistant (rule table identical
  to the frontend's, availability-based counts, empty results, validation).
- **tracing** — request ids (generated, accepted, rejected), structured access logs without query
  strings, id propagation into nested log lines, secret masking.
- **readiness** — the app with production settings (Secure/HttpOnly/SameSite cookies, HSTS and
  other headers, unsafe production config refused, reset answers 503 without a provider), expired
  sessions rejected, no passwords/cookies/tokens in logs, **seeded demo accounts refused on
  production** (sign-in and existing tokens) but allowed in development, rate limiting behind a proxy
  (and forged `X-Forwarded-For` ignored without `TRUST_PROXY`), graceful SIGTERM shutdown, data and
  sessions surviving a server restart.
- **session** (Phase 7) — the 60-day inactivity timeout with a controlled clock on every protected
  route; activity moves the window, background requests do not; throttled and concurrent activity
  writes; 12 h / 90-day absolute ends; legacy and unknown tokens refused; sign-out revokes;
  password change keeps only the current session; password reset ends all; suspension; roles.
- **smtp** (Phase 7) — against a local SMTP server (`test/smtp-server.js`): the reset e-mail and
  link, identical immediate answers for unknown addresses and a slow server, a refused message
  clears the token, unreachable server, TLS required but not offered.
- **ratelimit** (Phase 7) — two app instances share one MongoDB budget (memory stores do not); 429
  with `Retry-After` and window reset; forged proxy headers ignored; exact counts under concurrency.
- **payments** (Phase 7) — payment status, amounts, transactions and card data sent by a client are
  never stored; only `clinic`/`installments`; no paid status, payment field or payment route exists.
- **onboarding** (Phase 7) — first administrator; a new clinic from application to approval,
  specialist, hours, priced listing, search, comparison, slots, booking at the listing's price,
  acceptance and suspension — through the API only.
- **api / config / security** — Phase 2 coverage (auth, roles, clinic search, CORS, CSRF, rate limits,
  configuration failures incl. production refusing outbox/memory/log delivery and `memory` outside tests).

Browser tests for the whole system (demo mode, production build on the API, outage, password reset
by e-mail through a local SMTP server, accessibility)
are in [`e2e/`](../e2e/README.md) (`npm run test:e2e` from the repository root).

## Performance and readiness checks

`perf/` (repository root) holds the load test (`npm run perf:load`, Node built-ins only) and the
page-load measurement (`npm run perf:pages`, needs `npm run perf:install` once). How to run them
safely, the results and the production checklist: [`docs/production-readiness.md`](../docs/production-readiness.md).
Open business decisions: [`docs/supervisor-decisions.md`](../docs/supervisor-decisions.md).

## Troubleshooting

| Message | Fix |
| --- | --- |
| `Invalid server configuration` / `Invalid configuration` | Read the list printed below it, then fix `server/.env`. |
| `Could not connect to MongoDB` | Is `mongod` running (`brew services list`), or is your IP allowed in Atlas? Check `MONGODB_URI`. |
| `Refusing to load formula … from untrusted tap` | Homebrew 7+: `brew trust --formula mongodb/brew/mongodb-community`, then install again. |
| `db:verify` lists problems | Each line names the record. Orphan or missing reservations: `npm run db:verify -- --repair-reservations`. Missing indexes or migrations: `npm run db:setup`. |
| `Port 5000 is already in use` | Stop the other process or set `PORT`. On macOS the AirPlay Receiver uses port 5000: change `PORT` and `API_PROXY_TARGET` together. |
| Seed reports problems | The listed ids point at missing records, or two active seeded/app appointments overlap. |
