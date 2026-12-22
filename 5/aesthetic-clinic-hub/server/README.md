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

- Node.js **22.9 or newer** (uses the built-in `--env-file-if-exists`, `--watch` and `node:test`).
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
(e.g. `npm run seed:api -- -- --reset`).

| Command | What it does | Safe on real data? |
| --- | --- | --- |
| `npm run db:setup` | Creates missing collections, creates missing indexes (**never drops**), applies pending migrations, then runs the verification report. | Yes — run it on every deploy. |
| `npm run db:verify` | Read-only report: connection, server version and topology, every collection, missing / unexpected indexes, pending migrations, broken references, inconsistent appointment fields, and slot-lock consistency. | Yes (read-only). |
| `npm run db:verify -- --repair-reservations` | Rebuilds the slot lock from the active appointments (derived data), e.g. after a crash left an orphan reservation. | Yes, while bookings are quiet. |
| `npm run db:migrate` | Applies pending data migrations (also part of `db:setup`), each once, recorded in `migrations`. | Yes. |
| `npm run db:indexes` | Creates missing indexes; lists indexes the models no longer declare. `-- --drop-extra` removes those deliberately. | Yes (without `--drop-extra`). |
| `npm run seed` | Development data: setup, then **upsert by id** of the frontend seed data, slot lock rebuild and verification. Repeatable without duplicates; keeps data created in the app and existing passwords. Refuses `NODE_ENV=production`. | Development only. |
| `npm run seed -- --reset` | Empties the seeded collections first. | Development only. |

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
| `npm run seed:api` | `npm run seed` | Development data (upsert; `-- --reset` to empty first). |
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
| `SESSION_TTL_HOURS` | `12` | Session length without "Remember me". |
| `REMEMBER_ME_DAYS` | `30` | Persistent cookie and token lifetime with "Remember me". |
| `CLIENT_ORIGINS` | `http://localhost:5173` | Comma-separated origins allowed for CORS with credentials and for state-changing requests. |
| `COOKIE_SECURE` | `true` in production | Must be `true` in production (HTTPS). |
| `COOKIE_SAME_SITE` | `lax` | `none` requires `COOKIE_SECURE=true`. |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front of the API, for correct client IPs. |
| `MEDIA_DIR` | `../src/assets/images` | Folder served at `/media` (seeded images). |
| `LOG_REQUESTS` | `true` in development | One line per request: method, path, status and time. |
| `SEED_PASSWORD` | frontend demo password | Password for new seeded accounts (seed script only). |
| `APP_URL` | first `CLIENT_ORIGINS` entry | Public frontend address used in password-reset links. |
| `PASSWORD_RESET_DELIVERY` | `log` (development/test), `disabled` (production) | `log` writes reset links to the server log (development only; refused in production). `disabled` makes `POST /auth/forgot-password` answer 503 instead of pretending to send. No e-mail/SMS provider is integrated yet. |
| `PASSWORD_RESET_TTL_MINUTES` | `30` | Reset-link lifetime (the reset page says 30 minutes). |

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

## Password reset in development

There is no e-mail provider yet. With the default `PASSWORD_RESET_DELIVERY=log`, request a reset in
the app ("Forgot your passcode?"), then copy the link from the API's log — a JSON line like:

```json
{"level":"info","msg":"password reset link (development delivery — no e-mail is sent)","requestId":"…","userId":"usr-…","link":"http://localhost:5173/reset-password?token=…"}
```

The link works once and expires after 30 minutes; using it signs every session of that account out.
To enable real delivery, implement a provider in `src/services/delivery.service.js` (SMTP or an
e-mail API), add its credentials to `server/.env`, and add a delivery value for it in
`src/config/env.js`.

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
- **Passwords**: scrypt (N=2^15, r=8, p=3), 16-byte salt per hash, `timingSafeEqual`; a decoy check
  for unknown accounts; credential fields are `select: false` and never serialised.
- **Sessions**: HS256 JWT in the HttpOnly `ach_session` cookie (SameSite=Lax, Secure in production);
  12 h, or 30 days with "Remember me"; the user is reloaded on every request and suspension ends
  sessions at once.
- **CSRF / CORS**: state-changing requests from an `Origin` outside `CLIENT_ORIGINS` get 403; CORS
  allows only `CLIENT_ORIGINS` with credentials.
- **Rate limits**: sign-in, registration, clinic registration, forgot/reset password and password
  change share 20 / 15 min per IP; booking submissions 30 / 10 min per IP. Limitations: the counters
  live **in memory, per process** (they reset on restart and are not shared between instances), and
  in development every request through the Vite proxy comes from 127.0.0.1, so all local users
  share one budget. Behind a production proxy set `TRUST_PROXY`. If you run more than one instance,
  the smallest change is a MongoDB-backed counter (a collection keyed by `prefix:ip:window` with a
  TTL index) behind the same `rateLimit()` middleware — no new infrastructure.
- **Account security**: profile edits only touch the signed-in account's permitted fields; a
  password change needs the current password and ends other sessions; reset tokens are random,
  stored only as SHA-256 hashes, expire, work once (atomic update) and end every session.
- **Input**: every body, query and parameter is validated; unknown fields (e.g. `role`, `status`,
  `priceCharged`) are dropped; search text is escaped; bodies are limited to 100 kB.
- **Errors**: the standard envelope everywhere; no stack traces or database messages; duplicate keys
  → 409; database outage → 503 `DATABASE_UNAVAILABLE`.
- **Secrets**: only `server/.env` (git-ignored) or the host's secret store; nothing secret in `VITE_*`.
- **Not implemented**: payment processing; SMS / e-mail / WhatsApp / push delivery (notifications are
  in-app; reset links go to the development log); the registration verification code is still the
  frontend demo; HTTPS termination (needs a deployment).

## Tests

```bash
npm run test:api      # reads MONGODB_URI from server/.env, or set MONGODB_URI_TEST
```

The suites use a separate database whose name ends in `_test` (they refuse any other name), seed it,
run 118 tests over real HTTP and MongoDB, and drop that test database at the end:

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
  answers, hashed single-use tokens, expiry, racing resets, cooldown, suspended accounts, 503 when
  delivery is disabled).
- **catalog** — treatment list/search/sort/pagination, offers only from bookable listings at verified
  clinics, popular row, suggestions, admin CRUD rules; the discovery assistant (rule table identical
  to the frontend's, availability-based counts, empty results, validation).
- **tracing** — request ids (generated, accepted, rejected), structured access logs without query
  strings, id propagation into nested log lines, secret masking.
- **readiness** — the app with production settings (Secure/HttpOnly/SameSite cookies, HSTS and
  other headers, unsafe production config refused, reset answers 503 without a provider), expired
  sessions rejected, no passwords/cookies/tokens in logs, rate limiting behind a proxy (and forged
  `X-Forwarded-For` ignored without `TRUST_PROXY`), graceful SIGTERM shutdown of the real process.
- **api / config / security** — Phase 2 coverage (auth, roles, clinic search, CORS, CSRF, rate limits,
  configuration failures incl. production refusing log delivery).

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
