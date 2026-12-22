# Backend mapping — frontend entities → MongoDB models → REST endpoints

Updated in Phase 7 (hardening, SMTP, 60-day inactivity timeout). This document records how the frontend's service functions
map onto the Express + MongoDB API in `server/`, what is implemented and tested, how the booking
engine, account security and catalog work, and the GP1 requirement status. The full audit
(audit table, GP1 traceability, demo-data inventory, integrations, Phase 7 update) is
[`audit-report.md`](audit-report.md); deployment readiness is
[`production-readiness.md`](production-readiness.md).

Status legend: ✅ implemented and covered by automated tests · ⚠️ partial or not verified · ❌ not
implemented.

---

## 1. Status at a glance

The frontend makes **80** REST calls (`src/services/*Service.js`); **all 80 are implemented** on
the API (82 Express routes including the two health checks). `server/test/contract.test.js` (Phase 6)
reads every `http()` call and the live router and checks that each call reaches a distinct route with
the same method (80/80) and that only the health checks are API-only. A matching path only proves the
call reaches a handler; behaviour is covered by the other suites. Domains are switched with
`VITE_API_DOMAINS`, or all at once with `VITE_USE_MOCK_API=false` (see `.env.example`).

| Domain | Calls | On the API | Brings along |
| --- | --- | --- | --- |
| `auth` | 9 | 9 ✅ | — (live whenever any domain is live) |
| `appointments` | 15 | 15 ✅ | `clinics`, `doctors`, `notifications` |
| `reviews` | 8 | 8 ✅ | `appointments` |
| `treatments` | 9 | 9 ✅ | `clinics` |
| `recommendations` | 1 | 1 ✅ | `treatments`, `appointments` |
| `clinics` | 14 | 14 ✅ | — |
| `doctors` | 16 | 16 ✅ | — |
| `notifications` | 2 | 2 ✅ | — |
| `users` | 3 | 3 ✅ | — |
| `favorites` | 3 | 3 ✅ | — |

**Modes (Phase 6).** The development server defaults to mock data. A **production build**
(`npm run build`) refuses to build unless `VITE_USE_MOCK_API=false` and `VITE_API_BASE_URL` are set
and `VITE_API_DOMAINS` is empty, and it ships no mock data or demo accounts; `npm run build:demo` is
the deliberate offline demo build (`config/build-env.js`, `test/build-env.test.js`). Full API mode is
covered by `e2e/api-mode.test.js` (production build, real API, disposable database).

**Dependency rule** (`src/constants/config.js`): a domain whose data another domain reads goes live
with it, so a partial configuration never mixes API and mock copies of the same data.

---

## 2. Conventions

- **Ids.** String `_id`s. Seeded records keep their frontend ids (`dermaart`, `usr-sara-al-muqrin`,
  `apt-1001`); new records get `<prefix>-<ObjectId hex>`. Responses expose `id`, never `_id`/`__v`.
- **Envelope.** `{ success: true, data }` / `{ success: false, message, code, errors?, details?, requestId }`.
  Codes: `VALIDATION` 400, `UNAUTHORIZED` 401, `FORBIDDEN`/`WRONG_PORTAL` 403, `NOT_FOUND` 404,
  `CONFLICT`/`SLOT_TAKEN`/`STALE_UPDATE` 409, `PAYLOAD_TOO_LARGE` 413, `RATE_LIMITED` 429,
  `DATABASE_UNAVAILABLE`/`RESET_UNAVAILABLE` 503, `INTERNAL` 500.
- **Request ids (MTN-3).** Every response has an `X-Request-Id` header (a well-formed incoming one
  is kept, anything else replaced by a UUID); errors repeat it as `requestId`; every log line of the
  request carries it.
- **Pagination.** `{ items, total, page, pageSize, totalPages }`; queues add `counts`.
- **Ordering.** Every list has an explicit order with a final tie-break (listing order, then id;
  people by name), so the API and the mock return identical pages.
- **Time.** Clinics run on Riyadh time (UTC+3, no DST). Dates travel as `YYYY-MM-DD` and times as
  `HH:mm` in Riyadh time; `scheduledAt` is stored in UTC. Server: `src/utils/time.js` (mirrors the
  frontend `src/utils/date.js`); "now" comes from `src/utils/clock.js` (pinnable in tests).
- **Records other people own are 404, not 403** (no existence leak): another patient's appointment,
  another clinic's review, a doctor outside your clinic.

---

## 3. Data model

16 collections, 54 indexes (16 `_id` + 38 secondary; Phase 7 added `sessions` and
`ratelimitcounters`). `npm run db:setup` creates both and never drops anything; `npm run db:verify`
checks them.

| Collection (model) | Purpose and key rules | Indexes |
| --- | --- | --- |
| `users` (User) | Accounts. `passwordHash` (Argon2id; pre-Phase 6 accounts scrypt until their next sign-in), `tokenVersion`, `passwordResetTokenHash` (SHA-256 of the reset token) and `passwordResetExpiresAt` are `select: false` and never serialised. `isDemo` (Phase 6, never serialised) marks seeded accounts, which a production server refuses. Clinic accounts need `clinicId`, doctor accounts `doctorId`. | `email` unique · `phone` unique (partial) · `role+status+createdAt` · `clinicId` · **new** `passwordResetTokenHash` unique (partial) |
| `clinics` (Clinic) | Profile, `openingHours {open, close, closedDays}`, verification (`pending/verified/rejected/suspended`), `featuredRank`. Ratings are derived, never stored. | `licenseNumber` unique (case-insensitive) · `verificationStatus+districtId` · `ownerId` |
| `specialties`, `treatments` | Catalog. `Treatment.durationMinutes` is the typical duration only; a clinic listing owns the bookable price and duration. | `treatments.name` unique (ci) · `specialtyId+popular` |
| `clinicservices` (ClinicService) | A clinic's listing of a treatment: price (≥1, max ≥ min), `durationMinutes`, `doctorIds` (who performs it — source of truth for eligibility), `isAvailable` (paused), `isArchived` (removed but kept for history). | `(clinicId, treatmentId)` unique among non-archived · `treatmentId+isAvailable` · `doctorIds` |
| `doctors` | Profile, `clinicIds`, `primaryClinicId`, `status` (`active` = listed and bookable). | `scfhsLicense` unique (partial, ci) · `userId` unique (partial) · `clinicIds+status` |
| `doctorschedules` | Weekly blocks per doctor per clinic (`dayOfWeek`, `start`, `end`; end > start; no overlaps on a day). | `(doctorId, clinicId)` unique |
| `doctorleaves` | Leave ranges (`startDate ≤ endDate`). | `doctorId+startDate+endDate` |
| `appointments` | See below. | `(doctorId, scheduledAt)` unique where `holdsSlot` · `(userId, idempotencyKey)` unique · `clinicId+scheduledAt` · `userId+scheduledAt` · `doctorId+scheduledAt` · `status+scheduledAt` · `clinicServiceId+status` |
| `slotreservations` (SlotReservation) | **New.** The slot lock: one document per doctor per Riyadh day holding the time ranges of that doctor's active appointments. | `_id = "<doctorId>\|<date>"` · `doctorId+dateKey` |
| `reviews` | One per patient per visit, moderated (`pending/approved/rejected`), optional clinic reply. | `(appointmentId, userId)` unique · `clinicId+status+createdAt` · `doctorId+status` · `status+createdAt` |
| `notifications` | In-app notifications; **new** `appointmentId`, `event`, `eventKey`. | `userId+createdAt` · `userId+read+createdAt` · `(userId, eventKey)` unique (partial) · `appointmentId` (partial) |
| `savedclinics` | Favourites. | `(userId, clinicId)` unique |
| `sessions` (Session) | **Phase 7.** One record per signed-in browser: `userId`, `remember`, `createdAt`, `lastActivityAt`, `expiresAt` (absolute end). The JWT cookie carries only its id (`sid`); signing out, a password change or reset, or 60 days without activity deletes it — §5.6. | `userId` · TTL `expiresAt` |
| `ratelimitcounters` (RateLimitCounter) | **Phase 7.** Shared request counters so several API instances enforce one limit (`RATE_LIMIT_STORE=mongodb`, the production default). | `_id = "<limiter>:<ip>"` · TTL `expiresAt` |
| `migrations` (Migration) | Ledger of applied data migrations. | `_id` |

### Appointment fields

`clinicId`, `clinicServiceId`, `treatmentId`, `userId` (patient), `doctorId`, `scheduledAt` (UTC),
`durationMinutes` and `priceCharged`/`vatAmount`/`currency` (copied from the listing at booking
time), `status`, `holdsSlot` (derived), `idempotencyKey`, `patientNotes`, `preferences`,
`paymentMethod` (`clinic`/`installments`, no payment processing), `suite`, `proposal`
(clinic-proposed time), `cancelledAt`/`cancellationReason`, and — new in Phase 3 — `cancelledBy`
(`patient`/`clinic`), `decision`/`decidedAt`/`decidedBy` (FR-6 accept/decline), `source`
(`patient`/`clinic`), `createdBy`, `previousScheduledAt` and `revision` (compare-and-set counter).
`idempotencyKey`, `revision`, `holdsSlot`, `createdBy`, `decidedBy` are never returned to clients.

### Relationships

```
User ─┬─< Appointment >── ClinicService >── Treatment >── Specialty
      │        │  └────── Clinic ──< ClinicService.doctorIds >── Doctor ─< DoctorSchedule (per clinic)
      │        └───────── Doctor                                        ─< DoctorLeave
      ├─< Review (appointmentId → completed Appointment) ──> Clinic, Doctor
      ├─< Notification (appointmentId → Appointment)
      ├─< SavedClinic >── Clinic
      ├── clinicId (clinic staff) → Clinic · doctorId (practitioner) → Doctor
SlotReservation (doctorId, day) ──holds──> active Appointment time ranges
```

References are validated by the services on every write (MongoDB has no foreign keys) and audited by
`npm run db:verify` (`src/db/integrity.js`).

---

## 4. Booking engine

### 4.1 Availability (`server/src/services/availability.service.js`)

A time is **offered** when it is one of the booking grid's start times (`BOOKING_RULES.slotStartTimes`,
the Stitch grid) and the whole visit (`ClinicService.durationMinutes`) fits inside one of the doctor's
weekly blocks at that clinic **and** inside the clinic's opening hours, on a day the clinic is open
and the doctor is not on leave, and the date is not in the past (Riyadh time). It is then:

- `available` — no overlap with any active appointment of that doctor (at any clinic) and, today,
  starting more than 30 minutes from now (`minLeadMinutes`);
- `reserved` — overlaps only pending requests (held while the clinic decides);
- `booked` — overlaps a confirmed or in-progress visit, or too soon to book.

Only verified clinics, available non-archived listings and active doctors who are in the listing's
`doctorIds` and the clinic's roster are bookable. A valid date with nothing to offer returns `[]`.
"Next available" (discovery cards, clinic and doctor profiles, the `availability` search filter)
uses the same engine over 10 days with each doctor's shortest treatment there.

Unlike the frontend mock, the API never marks slots as taken at random; every status comes from data.

### 4.2 Status workflow

GP1 FR-5: a patient's booking is created **Pending**. FR-6: the clinic **accepts** (→ `confirmed`,
`decision: accepted`) or **declines** (→ `cancelled`, `decision: declined`, `cancelledBy: clinic`) or
**proposes another time** (`proposal`; the patient accepts → moved and confirmed, or declines →
a pending request closes / a confirmed booking keeps its time). A booking made by clinic staff for a
patient is the clinic's own decision and starts `confirmed`.

```
pending ──accept──> confirmed ──check-in──> checked_in ──start──> in_session ──finish──> completed
   │                   │  ▲                     └──────────────no-show / finish────────────┘
   └─decline─> cancelled   └─patient moves it─> rescheduled ──confirm──> confirmed
confirmed/rescheduled ──cancel (before start)──> cancelled · after start ──> no_show
```

Visit-day guards: check-in only on the visit day; start/finish not before the visit day; no-show only
after the start time; a started visit cannot be cancelled. Repeating a change that already happened
returns the appointment unchanged (no duplicate notifications).

Statuses that **hold the time**: `pending`, `confirmed`, `rescheduled`, `checked_in`, `in_session`.
`cancelled` (incl. declined), `completed` and `no_show` release it.

### 4.3 Concurrency protection (`server/src/services/slotLock.js`)

"Check, then insert" allows two requests to book overlapping times. Every active appointment
therefore claims its `[start, end)` range in a per-doctor-per-day `SlotReservation` document with one
atomic conditional update:

```js
updateOne({ _id: '<doctor>|<day>', intervals: { $not: { $elemMatch: { appointmentId: { $ne: id }, start: { $lt: end }, end: { $gt: start } } } } },
          { $push: { intervals: { appointmentId: id, start, end, reservedAt } } }, { upsert: true })
```

MongoDB applies single-document updates atomically, so of two overlapping claims exactly one wins,
whatever the start times or durations; the loser gets `409 SLOT_TAKEN` ("Selected time slot is no
longer available."). This works on a **standalone** server, a replica set and Atlas (no transactions
needed). Write order: claim → insert/update appointment → release the old range (reschedule) or the
range (cancel/complete). If the appointment write fails the claim is released. A crash between the
steps leaves an orphan range: ranges older than 60 s whose appointment no longer holds them are
pruned automatically on the next conflict, `npm run db:verify` reports them and
`npm run db:verify -- --repair-reservations` rebuilds the lock. The partial unique index
`(doctorId, scheduledAt)` is a second guard for identical starts.

Changes to an appointment are **compare-and-set** on `revision` (and `scheduledAt` when moving it):
two people acting at once cannot overwrite each other — the loser gets `409 STALE_UPDATE`.

### 4.4 Idempotency

`POST /appointments` requires the client's `idempotencyKey` (the booking store generates one per
booking attempt). The same patient + key returns the booking it already made (`200` instead of
`201`), including when identical submissions race; the same key with different details is `409`.
Notifications are keyed `"<appointment>:<event>:<revision>"`, unique per recipient, so retries never
notify twice.

### 4.5 Notifications (in-app only)

| Event | Recipients |
| --- | --- |
| `booking_requested` / `booking_received` (UC-4 "alert clinic") | patient / clinic staff + treating doctor |
| `booked_by_clinic` | patient |
| `appointment_confirmed`, `appointment_declined`, `appointment_cancelled` (by clinic) | patient |
| `appointment_cancelled` (by patient), `appointment_rescheduled`, `proposal_accepted`, `proposal_declined` | clinic staff + treating doctor |
| `time_proposed`, `visit_completed` (review invitation) | patient |

No SMS, e-mail, WhatsApp or push provider is configured.

### 4.6 Other integrity rules

- A listing or a doctor cannot be removed while an active booking today or later needs it (409).
- A listing with booking history is archived, not deleted; its treatment cannot change.
- Leave cannot start in the past, overlap other leave, or cover active bookings (409).
- Price, duration, status and patient are always decided by the server; such request fields are dropped.

---

## 5. Account security, catalog and discovery (Phases 4–7)

### 5.1 Profile and password change

- `PATCH /me` changes only `name`, `email`, `phone`, `district` and `preferences` of the **signed-in**
  account (the session is the identity; ids, `role`, `status`, `clinicId`, credentials in the body are
  dropped). E-mail and mobile stay unique (400 with field errors).
- `PATCH /me/password` needs the current password (rate limited like sign-in), rejects reusing it,
  stores a new Argon2id hash, and bumps `tokenVersion`: **every other session ends** (their records
  are deleted, Phase 7), and the current session cookie is re-issued (same session, same end date).
- **Password hashing (GP1 SEC-2, Phase 6):** Argon2id from Node's built-in crypto (64 MiB, t=3, p=4,
  PHC format). Legacy scrypt hashes still verify and are replaced at the next successful sign-in by a
  compare-and-set update that leaves `tokenVersion` (sessions) untouched (`test/password.test.js`).

### 5.2 Password reset (UC-1 A2 "Forgotten password → Reset")

| Property | Implementation |
| --- | --- |
| Token | 32 random bytes (`crypto.randomBytes`), base64url, sent only in the link — in its **fragment** (`/reset-password#token=…`, Phase 6), which browsers never send to a server; the page removes it from the address bar |
| Storage | only `SHA-256(token)` in `passwordResetTokenHash`, with `passwordResetExpiresAt` |
| Expiry | `PASSWORD_RESET_TTL_MINUTES`, default **30** (returned as `expiresInMinutes` and shown by the page) |
| Single use, races | checking the token, setting the new password, clearing the token and bumping `tokenVersion` is **one** atomic `findOneAndUpdate`; of two simultaneous resets with one link exactly one succeeds |
| Sessions | a reset ends every session (§5.6) — all session records are deleted (Phase 7) and `tokenVersion` is bumped (the reset page says "other devices have been signed out") |
| Enumeration | `POST /auth/forgot-password` answers `{ sent: true, delivery, expiresInMinutes }` identically for every address (unknown, suspended, demo-on-production or real) — `delivery` is the server's channel, not account data; a new link replaces the previous one; at most one link per account per minute (same answer) |
| Rate limits | both endpoints share the sign-in limiter (20 / 15 min per IP) |
| Delivery | `PASSWORD_RESET_DELIVERY`: **`smtp`** (Phase 7 — e-mail through the SMTP server in `SMTP_*`, see below), `outbox` (development default — the message is written to a git-ignored, owner-only file in `server/.dev-outbox/`; the log names the file only), `memory` (automated tests), or `disabled` (production default — the endpoint answers **503 `RESET_UNAVAILABLE`** instead of pretending an e-mail was sent). `log` is the old name of `outbox` (links are **no longer logged**). Production accepts only `smtp` or `disabled`. |
| SMTP (Phase 7) | `services/delivery.service.js` with nodemailer: STARTTLS required unless `SMTP_SECURE=true` (implicit TLS); certificates always validated (TLS ≥ 1.2); connection/greeting/socket timeouts (`SMTP_TIMEOUT_MS`); no file/URL access; the library's own logging off. The message is sent **in the background**, so the answer is identical and immediate for every address. "Sent" is logged only when the server **accepted** the message ("delivery to the inbox is not confirmed"); a refusal or connection error is logged with the SMTP code only (never the link, address or credentials) and **removes the stored token** (compare-and-set), so no link that never arrived stays valid. `npm run smtp:check` tests the settings. Tested against a local SMTP server (`test/smtp.test.js`, `e2e/smtp-reset.test.js`); **not yet tested against a real provider** (no account — decision D). |

### 5.3 Treatments (`server/src/services/treatment.service.js`)

- Catalog list (search over name, summary and keywords; specialty filter; sort by popularity, price
  or name; pagination), popular row, detail with a **price comparison** across clinics, search
  suggestions, and admin create / update / delete.
- **Source of truth:** prices and durations come from clinic listings. Offers, `priceFrom`/`priceTo`
  and `clinicCount` use only listings that are available, not archived, at **verified** clinics.
- Admin rules: unique names (case-insensitive); the category follows the specialty; a treatment
  cannot be deleted while any listing (archived ones keep appointment history) or a discovery rule
  refers to it (409).
- `getPopularTreatments` moved from `/treatments?popular=true` (which returned a different shape
  than the catalog list) to `GET /treatments/popular`.

### 5.4 Recommendations — the discovery assistant (`server/src/services/recommendation.service.js`)

GP1 lists "AI-based clinic recommendations" under **Phase 2**; the existing feature is the
home-page assistant: focus area × objective → one catalog treatment (15 fixed rules,
`server/src/constants/recommendations.js`, kept identical to `src/data/recommendations.js` by a test).
It is **rule-based and not personalised** — no user data, no AI. The figures are computed from the
database and back the UI copy "N Verified Doctors across M clinics can perform this matching
treatment this week": active specialists on an available listing at a verified clinic who have at
least one bookable time in the next 7 days, the clinics where that holds, and the lowest public
price. When nobody qualifies the counts are 0 and `priceFrom` is `null` (two of the 15 rules point to
treatments no clinic lists yet).

### 5.5 Observability (MTN-3)

`middleware/requestId.js` assigns the id, `utils/requestContext.js` (AsyncLocalStorage) makes it
available to every function of the request, and `utils/logger.js` writes one JSON line per event
with `time`, `level`, `msg` and `requestId`. Access logs record method, path (no query string),
status and duration; unexpected errors are logged with their stack and returned as a generic 500
with the `requestId`. Keys that look like secrets (`password`, `token`, `cookie`, `hash`…) are masked.

### 5.6 Sessions and the 60-day inactivity timeout (Phase 7, GP1 FR-2/SEC-5)

| Property | Implementation |
| --- | --- |
| Session record | `sessions` collection; the HttpOnly cookie holds a signed JWT with the record id (`sid`), the account and `tokenVersion`. A token without `sid` (issued before Phase 7) or whose record is gone is refused (401, cookie cleared) |
| Inactivity timeout | **60 days** (`SESSION_IDLE_DAYS`, approved). Enforced on the server for every protected route: if `now − lastActivityAt` exceeds it the request is refused and the record is deleted ("session ended after inactivity" is logged with the internal account id only) |
| What counts as activity | any authenticated request the person makes — **except** passive ones: `GET /auth/me` (the page checking who is signed in) and requests with `X-Session-Activity: background` (the notification poll). Polling a tab left open therefore never keeps a session alive |
| Write cost | `lastActivityAt` is written at most once per 5 minutes per session, with a conditional `$max` update (concurrent requests cannot move it backwards) |
| Absolute lifetime | separate from inactivity: 12 h (`SESSION_TTL_HOURS`) without "Remember me", **90 days** (`REMEMBER_ME_DAYS`, was 30) with it — the Phase 7 default so the 60-day rule can apply; to confirm (decision J2). The record has a TTL index on `expiresAt` |
| Ending sessions | sign-out deletes the record (the token stops working even if copied); a password change deletes all others; a password reset deletes all. A suspended or deleted account, a changed `tokenVersion` or a demo account on production is refused on the next request |
| Clock | `utils/clock.js`; JWT checks use the same clock, so tests move time deterministically (`test/session.test.js`, 14 tests) |

---

## 6. Endpoints

All 80 frontend calls are implemented. Auth: **public** · **session** · **optional** (a session
changes the result) · a role. Ownership is checked on the server; other people's records answer 404.

### 6.1 By domain and frontend function

| Domain | Method & path | Frontend function | Auth |
| --- | --- | --- | --- |
| health | GET `/health`, `/health/db` | — | public |
| auth | POST `/auth/login`, `/auth/register/check`, `/auth/register`, `/auth/forgot-password`, `/auth/reset-password` (all rate limited), `/auth/logout`; GET `/auth/me` | `login`, `checkRegistrationAvailability`, `register`, `requestPasswordReset`, `resetPassword`, `logout`, `getCurrentUser` | public / session |
| auth | PATCH `/me`, `/me/password` (rate limited) | `updateProfile`, `changePassword` | session (own account) |
| appointments | GET `/availability`, `/availability/slots` | `getMonthAvailability`, `getSlots` | public |
| appointments | POST `/appointments` (rate limited) | `createAppointment` | patient; clinic staff for their clinic |
| appointments | GET `/me/appointments`; GET `/appointments/:id` | `getPatientAppointments`, `getAppointmentById` | patient (own) / owner, clinic, doctor, admin |
| appointments | PATCH `/appointments/:id/cancel`, `/reschedule`, `/proposal`; GET `/appointments/:id/reschedule-slots` | `cancelAppointment`, `rescheduleAppointment`, `respondToProposal`, `getRescheduleSlots` | patient (own) |
| appointments | PATCH `/appointments/:id/status`, `/propose` | `updateAppointmentStatus`, `proposeNewTime` | clinic staff (own clinic), doctor (own visits) |
| appointments | GET `/clinics/:id/appointments`, `/clinics/:id/patients`, `/doctors/:id/appointments`, `/admin/appointments` | `getClinicAppointments`, `getBookablePatients`, `getDoctorAppointments`, `getAdminAppointments` | clinic staff / doctor / admin |
| notifications | GET `/me/notifications`, PATCH `/me/notifications/read` | `getNotifications`, `markAllNotificationsRead` | session |
| reviews | GET `/reviews/featured`, `/clinics/:id/reviews`; GET `/me/reviews`, `/me/reviewable-appointments`; POST `/reviews`, `/reviews/:id/reply`; GET/PATCH `/admin/reviews…` | `getFeaturedReviews`, `getClinicReviews`, `getPatientReviews`, `getReviewableAppointments`, `createReview`, `replyToReview`, `getAdminReviews`, `moderateReview` | public / patient / clinic staff / admin |
| treatments | GET `/specialties`, `/treatments`, `/treatments/popular`, `/treatments/:id`, `/search/suggestions` | `getSpecialties`, `getTreatments`, `getPopularTreatments`, `getTreatmentById`, `getSearchSuggestions` | public |
| treatments | GET/POST `/admin/treatments`, PATCH/DELETE `/admin/treatments/:id` | `getAdminTreatments`, `saveTreatment`, `deleteTreatment` | admin |
| recommendations | GET `/recommendations?area=&goal=` | `getRecommendation` | public |
| clinics | GET `/clinics`, `/clinics/stats`, `/clinics/featured`, `/clinics/:id`, `/clinics/:id/services`; POST `/clinics/register` | `searchClinics`, `getClinicDirectoryStats`, `getFeaturedClinics`, `getClinicById`, `getClinicServices`, `registerClinic` | public / optional |
| clinics | PATCH `/clinics/:id`; GET `/clinics/:id/dashboard`; POST `/clinics/:id/services`; PATCH `/clinics/:id/services/:sid`; PATCH/DELETE `/clinic-services/:id` | `updateClinicProfile`, `getClinicDashboard`, `saveClinicService`, `setClinicServiceAvailability`, `deleteClinicService` | clinic staff (own) |
| clinics | GET `/admin/clinics`, PATCH `/admin/clinics/:id/status` | `getAdminClinics`, `setClinicStatus` | admin |
| doctors | GET `/doctors`, `/doctors/specializations`, `/doctors/:id` | `getDoctors`, `getSpecializations`, `getDoctorById` | public |
| doctors | roster, schedules, leave, dashboard, own profile, admin (11 calls) | see `doctorService.js` | clinic staff (own) / the doctor / admin |
| users | GET `/admin/users`, PATCH `/admin/users/:id/status`, GET `/admin/overview` | `getUsers`, `setUserStatus`, `getAdminOverview` | admin |
| favorites | GET `/me/saved-clinics`; PUT/DELETE `/me/saved-clinics/:id` | `getSavedClinicIds`, `saveClinic`, `removeSavedClinic` | session |

### 6.2 Route inventory (generated from the live router — `npm run routes:api`)

"Role guard" is the route-level check; record-level rules (own appointment, own clinic, treating
doctor, admin) are enforced in the services and covered by `test/authorization.test.js`, which reads
this same inventory: every session route answers 401 without a valid session (55 routes × anonymous
and forged token), every admin route answers 403 to patients, clinic staff and doctors, patient-only
routes refuse staff, and 34 cross-tenant attempts (another patient's visit, another clinic's
listings/roster/queue/patients/reviews, another doctor's schedule/leave/queue) are refused with
403/404 **and change no record** (collection fingerprint before/after).

| # | Method | Path | Access | Role guard | Validation | Rate limit | Handler |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | GET | `/api/health` | public | — | — | — | `health.controller.health` |
| 2 | GET | `/api/health/db` | public | — | — | — | `health.controller.databaseHealth` |
| 3 | POST | `/api/auth/login` | public | — | body | auth: 20 per 15 min | `auth.controller.login` |
| 4 | POST | `/api/auth/register/check` | public | — | body | auth: 20 per 15 min | `auth.controller.registerCheck` |
| 5 | POST | `/api/auth/register` | public | — | body | auth: 20 per 15 min | `auth.controller.register` |
| 6 | POST | `/api/auth/logout` | public | — | — | — | `auth.controller.logout` |
| 7 | GET | `/api/auth/me` | session | — | — | — | `auth.controller.me` |
| 8 | POST | `/api/auth/forgot-password` | public | — | body | auth: 20 per 15 min | `auth.controller.forgotPassword` |
| 9 | POST | `/api/auth/reset-password` | public | — | body | auth: 20 per 15 min | `auth.controller.resetPassword` |
| 10 | PATCH | `/api/me` | session | — | body | — | `auth.controller.updateProfile` |
| 11 | PATCH | `/api/me/password` | session | — | body | auth: 20 per 15 min | `auth.controller.changePassword` |
| 12 | GET | `/api/specialties` | public | — | — | — | `clinic.controller.specialties` |
| 13 | GET | `/api/treatments` | public | — | query | — | `treatment.controller.list` |
| 14 | GET | `/api/treatments/popular` | public | — | query | — | `treatment.controller.popular` |
| 15 | GET | `/api/treatments/:id` | public | — | params | — | `treatment.controller.getById` |
| 16 | GET | `/api/search/suggestions` | public | — | query | — | `treatment.controller.suggestions` |
| 17 | GET | `/api/recommendations` | public | — | query | — | `treatment.controller.recommend` |
| 18 | GET | `/api/clinics` | public | — | query | — | `clinic.controller.search` |
| 19 | GET | `/api/clinics/stats` | public | — | — | — | `clinic.controller.stats` |
| 20 | GET | `/api/clinics/featured` | public | — | query | — | `clinic.controller.featured` |
| 21 | POST | `/api/clinics/register` | public | — | body | auth: 20 per 15 min | `clinic.controller.register` |
| 22 | GET | `/api/clinics/:id` | optional session | — | params | — | `clinic.controller.getById` |
| 23 | GET | `/api/clinics/:clinicId/services` | optional session | — | params, query | — | `clinic.controller.services` |
| 24 | POST | `/api/clinics/:clinicId/services` | session | — | params, body | — | `clinic.controller.createService` |
| 25 | PATCH | `/api/clinics/:clinicId/services/:serviceId` | session | — | params, body | — | `clinic.controller.updateService` |
| 26 | DELETE | `/api/clinic-services/:id` | session | — | params | — | `clinic.controller.deleteService` |
| 27 | PATCH | `/api/clinic-services/:id` | session | — | params, body | — | `clinic.controller.serviceAvailability` |
| 28 | PATCH | `/api/clinics/:clinicId` | session | — | params, body | — | `clinic.controller.updateProfile` |
| 29 | GET | `/api/clinics/:clinicId/dashboard` | session | — | params | — | `clinic.controller.dashboard` |
| 30 | GET | `/api/doctors` | public | — | query | — | `doctor.controller.list` |
| 31 | GET | `/api/doctors/specializations` | public | — | — | — | `doctor.controller.specializations` |
| 32 | GET | `/api/doctors/:id` | public | — | params | — | `doctor.controller.getById` |
| 33 | PATCH | `/api/doctors/:doctorId` | session | — | params, body | — | `doctor.controller.updateProfile` |
| 34 | GET | `/api/doctors/:doctorId/dashboard` | session | — | params | — | `doctor.controller.dashboard` |
| 35 | GET | `/api/doctors/:doctorId/schedule` | session | — | params | — | `doctor.controller.schedule` |
| 36 | PUT | `/api/doctors/:doctorId/schedule` | session | — | params, body | — | `doctor.controller.updateSchedule` |
| 37 | POST | `/api/doctors/:doctorId/leave` | session | — | params, body | — | `doctor.controller.addLeave` |
| 38 | DELETE | `/api/doctor-leave/:id` | session | — | params | — | `doctor.controller.removeLeave` |
| 39 | GET | `/api/clinics/:clinicId/doctors` | session | — | params | — | `doctor.controller.roster` |
| 40 | POST | `/api/clinics/:clinicId/doctors` | session | — | params, body | — | `doctor.controller.addToRoster` |
| 41 | PATCH | `/api/clinics/:clinicId/doctors/:doctorId` | session | — | params, body | — | `doctor.controller.updateOnRoster` |
| 42 | DELETE | `/api/clinics/:clinicId/doctors/:doctorId` | session | — | params | — | `doctor.controller.removeFromRoster` |
| 43 | GET | `/api/clinics/:clinicId/schedules` | session | — | params, query | — | `doctor.controller.clinicSchedules` |
| 44 | GET | `/api/availability` | public | — | query | — | `appointment.controller.month` |
| 45 | GET | `/api/availability/slots` | public | — | query | — | `appointment.controller.slots` |
| 46 | POST | `/api/appointments` | session | — | body | booking: 30 per 10 min | `appointment.controller.create` |
| 47 | GET | `/api/me/appointments` | session | patient | query | — | `appointment.controller.mine` |
| 48 | GET | `/api/appointments/:id` | session | — | params | — | `appointment.controller.getById` |
| 49 | PATCH | `/api/appointments/:id/cancel` | session | — | params, body | — | `appointment.controller.cancel` |
| 50 | PATCH | `/api/appointments/:id/reschedule` | session | — | params, body | — | `appointment.controller.reschedule` |
| 51 | GET | `/api/appointments/:id/reschedule-slots` | session | — | params, query | — | `appointment.controller.rescheduleSlots` |
| 52 | PATCH | `/api/appointments/:id/proposal` | session | — | params, body | — | `appointment.controller.respond` |
| 53 | PATCH | `/api/appointments/:id/status` | session | — | params, body | — | `appointment.controller.setStatus` |
| 54 | PATCH | `/api/appointments/:id/propose` | session | — | params, body | — | `appointment.controller.propose` |
| 55 | GET | `/api/clinics/:clinicId/appointments` | session | — | params, query | — | `appointment.controller.clinicQueue` |
| 56 | GET | `/api/clinics/:clinicId/patients` | session | — | params | — | `appointment.controller.patientsForBooking` |
| 57 | GET | `/api/doctors/:doctorId/appointments` | session | — | params, query | — | `appointment.controller.doctorQueue` |
| 58 | GET | `/api/reviews/featured` | public | — | query | — | `review.controller.featured` |
| 59 | GET | `/api/clinics/:clinicId/reviews` | optional session | — | params, query | — | `review.controller.forClinic` |
| 60 | GET | `/api/me/reviews` | session | patient | — | — | `review.controller.mine` |
| 61 | GET | `/api/me/reviewable-appointments` | session | patient | — | — | `review.controller.reviewable` |
| 62 | POST | `/api/reviews` | session | — | body | — | `review.controller.create` |
| 63 | POST | `/api/reviews/:id/reply` | session | — | params, body | — | `review.controller.reply` |
| 64 | GET | `/api/me/notifications` | session | — | — | — | `appointment.controller.myNotifications` |
| 65 | PATCH | `/api/me/notifications/read` | session | — | — | — | `appointment.controller.markNotificationsRead` |
| 66 | GET | `/api/me/saved-clinics` | session | — | — | — | `account.controller.savedClinicIds` |
| 67 | PUT | `/api/me/saved-clinics/:clinicId` | session | — | params | — | `account.controller.saveClinic` |
| 68 | DELETE | `/api/me/saved-clinics/:clinicId` | session | — | params | — | `account.controller.removeSavedClinic` |
| 69 | GET | `/api/admin/users` | session | admin | query | — | `account.controller.listUsers` |
| 70 | PATCH | `/api/admin/users/:id/status` | session | admin | params, body | — | `account.controller.setUserStatus` |
| 71 | GET | `/api/admin/overview` | session | admin | — | — | `account.controller.overview` |
| 72 | GET | `/api/admin/treatments` | session | admin | query | — | `treatment.controller.adminList` |
| 73 | POST | `/api/admin/treatments` | session | admin | body | — | `treatment.controller.create` |
| 74 | PATCH | `/api/admin/treatments/:id` | session | admin | params, body | — | `treatment.controller.update` |
| 75 | DELETE | `/api/admin/treatments/:id` | session | admin | params | — | `treatment.controller.remove` |
| 76 | GET | `/api/admin/clinics` | session | admin | query | — | `clinic.controller.adminList` |
| 77 | GET | `/api/admin/doctors` | session | admin | query | — | `doctor.controller.adminList` |
| 78 | PATCH | `/api/admin/doctors/:id/status` | session | admin | params, body | — | `doctor.controller.setStatus` |
| 79 | PATCH | `/api/admin/clinics/:id/status` | session | admin | params, body | — | `account.controller.setClinicStatus` |
| 80 | GET | `/api/admin/appointments` | session | admin | query | — | `appointment.controller.adminList` |
| 81 | GET | `/api/admin/reviews` | session | admin | query | — | `review.controller.adminList` |
| 82 | PATCH | `/api/admin/reviews/:id/status` | session | admin | params, body | — | `review.controller.moderate` |

82 routes: 24 public, 3 with an optional session, 55 requiring a session.

---

## 7. GP1 requirements status

### 7.1 Functional requirements

| Requirement | Status | Evidence |
| --- | --- | --- |
| FR-1 Registration (unique e-mail; password rule) | ✅ Implemented & tested. Passwords need ≥ 8 characters with a letter and a digit — stricter than GP1's "≥ 6". With the API there is no (fake) SMS-code step; demo mode labels it as simulated. | `test/api.test.js`, `test/password.test.js`, `e2e/api-mode.test.js` |
| FR-2 Authentication (credentials → session/JWT; session expiry) | ✅ HttpOnly JWT cookie naming a server-side session; **ends after 60 days without activity** (approved, Phase 7) and at an absolute end of 12 h, or 90 days with "Remember me" (J2 to confirm); sign-out revokes it | `test/session.test.js`, api, readiness, authorization tests |
| UC-1 A2 Forgotten password → reset | ✅ Implemented & tested (secure single-use token in the link fragment, never logged). **SMTP e-mail delivery** (Phase 7) tested against a local SMTP server, including refusals and outages. ⚠️ Not tested with a real provider (no account — decision D); production answers 503 until SMTP is configured. | `test/account.test.js`, `test/smtp.test.js`, `test/session.test.js`, `e2e/api-mode.test.js`, `e2e/smtp-reset.test.js` |
| Profile and password management (UI) | ✅ | account tests, E2E |
| FR-3 Clinic registration & approval; only approved clinics visible/bookable | ✅ | domains, booking, catalog tests |
| FR-4 Search & filtering (keyword, price, rating, location, treatment) | ✅ | api tests, parity |
| FR-5 Booking (created Pending; slot must be available) | ✅ | booking tests, E2E |
| FR-6 Clinic accept / reject / reschedule; user notified | ✅ — ⚠️ "respond within defined time" not implemented (undefined, §8) | booking tests, E2E |
| FR-8 Reviews after a completed visit; rating updated | ✅ | domains tests |
| FR-9 Admin management (clinics, doctors, users, catalog, reviews, overview) | ✅ — Phase 7: first administrator for a real database (`npm run admin:create`) | domains, catalog, onboarding tests, E2E |
| Real data (Phase 7 brief) | ✅ a new clinic goes from application → approval → specialist, hours, priced listing → search, comparison, slots → booking at the listing's price → acceptance → suspension, through the API only. ⚠️ Gaps needing decisions: practitioner credential review (M), licence document upload (N), map location (O) | `test/onboarding.test.js` |
| Comparison & decision support (price comparison, discovery assistant) | ✅ rule-based | catalog tests, parity, E2E |

### 7.2 Non-functional requirements

| Requirement | Status |
| --- | --- |
| REL-1 minimal downtime / high availability | ⚠️ Partial — graceful shutdown, health/readiness checks and fail-fast startup are tested (Phase 5); data survives a restart (Phase 7 test); multi-instance ready (shared rate limits, server-side sessions); no deployment, monitoring or redundancy |
| REL-2 no loss of confirmed appointments | ⚠️ Partial — single committed writes, repairable slot lock, and a **local backup/restore drill** passed again on the Phase 7 schema (16 collections, 54 indexes, hashes identical); no production backups; RPO/RTO undefined |
| REL-3 automatic error logging | ✅ structured JSON logs; unexpected errors logged with stack and request id |
| REL-4 data consistency across modules | ✅ slot lock, compare-and-set updates, reference audit (`db:verify`), domain dependency rule |
| USE-1 book within 5 steps · USE-2 clear messages · USE-4 responsive | ✅ browser tests: booking in both modes, truthful messages, 36 pages × 390/768/1440 px with no overflow and no serious axe findings (`e2e/`) |
| USE-3 usable without training · USE-5 consistent UI | ⚠️ Not verified by user testing |
| PER-1 pages < 3 s | ⚠️ Partial — Phase 7 production build, 5 runs: LCP 0.92–1.79 s desktop Fast 4G (passes); 3.13–4.76 s mobile Slow 4G (fails; Phase 6 3.24–5.72 s); "standard connection" undefined |
| PER-2 confirmation < 2 s · PER-4 search < 2 s | ⚠️ Partial — under 500 concurrent users locally (Phase 7, shared MongoDB rate-limit store): booking p95 14 ms, search p95 6 ms; not on production infrastructure |
| PER-3 500 concurrent users | ⚠️ Partial — Phase 7: 500 concurrent users for 2 min locally on mains power, 26,755 requests (217.6/s), **0 errors**, database consistent afterwards; staging run on production-equivalent infrastructure pending |
| PER-5 payment validation < 5 s | ❌ out of scope (no payments) |
| SEC-1 authenticated access · SEC-6 role separation | ✅ server-side role and ownership checks; Phase 6 matrix from the live router: 55 session routes → 401 without a session, admin routes → 403 for other roles, 34 cross-tenant attempts refused with no data change (`authorization.test.js`) |
| SEC-2 one-way password hashing | ✅ **Argon2id** (Phase 6; GP1 names bcrypt/Argon2). Legacy scrypt hashes verify and are upgraded at the next sign-in, sessions kept |
| SEC-3 HTTPS | ⚠️ Blocked — no HTTPS deployment; production mode verified to send Secure cookies and HSTS (Phase 5 tests); SMTP refuses unencrypted connections in production (Phase 7) |
| SEC-4 injection / XSS / CSRF | ✅ zod validation, escaped search, Origin guard, helmet headers; React escapes output |
| SEC-5 session expiry | ✅ **60-day inactivity timeout** enforced server-side on every protected route (Phase 7); background polling does not extend it; sign-out, password change and reset revoke sessions; tested with a controlled clock (`test/session.test.js`) |
| SCL-1 other cities · SCL-2 modular | ⚠️ Districts are Riyadh-only data; modules are separated by domain |
| MTN-1/2 cohesion and clean code | ✅ route → validation → auth → controller → service layering; lint clean |
| MTN-3 central trace identifier | ✅ request ids in headers, error bodies and every log line |
| AVL-1 24/7 · AVL-2 downtime notices | ❌ not implemented (no deployment / broadcast feature) |

### 7.3 Out of scope (GP1 "Phase 2" or excluded by the project brief)

Payment processing (FR-7 — **mocked by decision**, `test/payments.test.js` proves no payment can be recorded), push notifications, SMS/WhatsApp delivery and e-mail other than password reset, AI-based
recommendations, chat/messaging, advanced analytics, mobile app, multi-city expansion,
registration OTP verification (no code step with the API; demo mode shows a labelled simulation).

---

## 8. Business decisions requiring supervisor confirmation

The register — current behaviour with file and endpoint references, options, consequences,
recommendations and the approval each needs — is [`supervisor-decisions.md`](supervisor-decisions.md).
**Decided in the Phase 7 brief and implemented:** D (SMTP), H (payments mocked), J (60-day
inactivity timeout). **Done:** E, F (Phase 6), K for platform-wide claims (Phase 7; legal texts are
drafts). **Open:** A instant confirmation vs Pending · B clinic response deadline · C cancellation
policy (six "24 hours" texts) · G performance and recovery targets · I smaller items · J2 absolute
lifetime of remembered sessions (90-day default) · L publishing a demo site · **new** M practitioner
credential review · N licence document storage · O map location of new clinics. Nothing in A–C, G,
I, L–O has been implemented.

---

## 9. Verification

| Check | Result (Phase 7) |
| --- | --- |
| `npm run test:api` | **174/174** (account 10, api 32, authorization 6, booking 23, catalog 9, config 11, contract 1, database 10, domains 14, onboarding 7, password 5, payments 3, ratelimit 5, readiness 12, security 3, session 14, smtp 6, tracing 3) — the 135 Phase 6 tests kept; two helpers now sign in at the pinned test date (sessions idle out after 60 days) with no assertion changed |
| `npm run test:web` | 9/9 — production build refuses mock/unset configuration; production bundle without demo data; demo build keeps it |
| Frontend call ↔ route check | 80/80 (`contract.test.js`) |
| Route inventory | 82 routes (`npm run routes:api`), §6.2 |
| Browser tests (`npm run test:e2e`) | **23/23**: demo mode 10 with 0 API requests; production build on the API + outage 8 (incl. background requests marked passive); password reset by e-mail via a local SMTP server 3; 108 page/width layout + axe checks and keyboard focus 2 |
| `npm run db:setup` / `db:verify` | consistent; 16 collections, 54 indexes; no pending migrations |
| Load test, page load, backup drill, dependency audit | see [`production-readiness.md`](production-readiness.md) §4, §6.2, §7.4 |
| Full audit (tables, traceability, inventories) | [`audit-report.md`](audit-report.md) |
