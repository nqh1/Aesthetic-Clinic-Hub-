# Backend mapping — frontend entities → MongoDB models → REST endpoints

Updated in Phase 4 (remaining API domains). This document records how the frontend's service
functions map onto the Express + MongoDB API in `server/`, what is implemented and tested, how the
booking engine, account security and catalog work, and the GP1 requirement status.

Status legend: ✅ implemented and covered by automated tests · ⚠️ partial or not verified · ❌ not
implemented.

---

## 1. Status at a glance

The frontend makes **80** REST calls (`src/services/*Service.js`); **all 80 are implemented** on
the API (82 Express routes including the two health checks). A script matches every `http()` call
to a route by method and path (80/80). Domains are switched with `VITE_API_DOMAINS`, or all at once
with `VITE_USE_MOCK_API=false` (see `.env.example`).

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

**Full API mode** (`VITE_USE_MOCK_API=false`) was exercised in the browser this phase (route sweep
for every role, booking, account and catalog flows). The project default is still mock mode;
switching the default is a deployment decision (it needs a reachable API and MongoDB).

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

14 collections, 49 indexes (14 `_id` + 35 secondary). `npm run db:setup` creates both;
`npm run db:verify` checks them.

| Collection (model) | Purpose and key rules | Indexes |
| --- | --- | --- |
| `users` (User) | Accounts. `passwordHash`, `tokenVersion`, `passwordResetTokenHash` (SHA-256 of the reset token) and `passwordResetExpiresAt` are `select: false` and never serialised. Clinic accounts need `clinicId`, doctor accounts `doctorId`. | `email` unique · `phone` unique (partial) · `role+status+createdAt` · `clinicId` · **new** `passwordResetTokenHash` unique (partial) |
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
| `migrations` (Migration) | **New.** Ledger of applied data migrations. | `_id` |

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

## 5. Account security, catalog and discovery (Phase 4)

### 5.1 Profile and password change

- `PATCH /me` changes only `name`, `email`, `phone`, `district` and `preferences` of the **signed-in**
  account (the session is the identity; ids, `role`, `status`, `clinicId`, credentials in the body are
  dropped). E-mail and mobile stay unique (400 with field errors).
- `PATCH /me/password` needs the current password (rate limited like sign-in), rejects reusing it,
  stores a new scrypt hash, and bumps `tokenVersion`: **every other session ends**, and the current
  session cookie is re-issued (keeping its "Remember me" lifetime).

### 5.2 Password reset (UC-1 A2 "Forgotten password → Reset")

| Property | Implementation |
| --- | --- |
| Token | 32 random bytes (`crypto.randomBytes`), base64url, sent only in the link |
| Storage | only `SHA-256(token)` in `passwordResetTokenHash`, with `passwordResetExpiresAt` |
| Expiry | `PASSWORD_RESET_TTL_MINUTES`, default **30** (the reset page says 30 minutes) |
| Single use, races | checking the token, setting the new password, clearing the token and bumping `tokenVersion` is **one** atomic `findOneAndUpdate`; of two simultaneous resets with one link exactly one succeeds |
| Sessions | a reset ends every session (the reset page says "other devices have been signed out") |
| Enumeration | `POST /auth/forgot-password` answers `{ sent: true }` for every address (unknown, suspended or real); a new link replaces the previous one; at most one link per account per minute (same answer) |
| Rate limits | both endpoints share the sign-in limiter (20 / 15 min per IP) |
| Delivery | `PASSWORD_RESET_DELIVERY`: `log` (development/test only — the link is written to the server log) or `disabled` (production default — the endpoint answers **503 `RESET_UNAVAILABLE`** instead of pretending an e-mail was sent). Production refuses `log`. **No e-mail or SMS provider is integrated**; `services/delivery.service.js` is the single place to add one. |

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

---

## 6. Endpoints

All 80 frontend calls are implemented. Auth: **public** · **session** · **optional** (a session
changes the result) · a role. Ownership is checked on the server; other people's records answer 404.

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

---

## 7. GP1 requirements status

### 7.1 Functional requirements

| Requirement | Status | Evidence |
| --- | --- | --- |
| FR-1 Registration (unique e-mail; password rule) | ✅ Implemented & tested. Passwords need ≥ 8 characters with a letter and a digit — stricter than GP1's "≥ 6". | `test/api.test.js` |
| FR-2 Authentication (credentials → session/JWT; session expiry) | ✅ HttpOnly JWT cookie, 12 h or 30 days with "Remember me" | api tests |
| UC-1 A2 Forgotten password → reset | ✅ Implemented & tested (secure single-use token). ⚠️ **No e-mail delivery** — development delivers to the server log; production answers 503 until a provider is configured. | `test/account.test.js`, browser E2E |
| Profile and password management (UI) | ✅ | account tests, E2E |
| FR-3 Clinic registration & approval; only approved clinics visible/bookable | ✅ | domains, booking, catalog tests |
| FR-4 Search & filtering (keyword, price, rating, location, treatment) | ✅ | api tests, parity |
| FR-5 Booking (created Pending; slot must be available) | ✅ | booking tests, E2E |
| FR-6 Clinic accept / reject / reschedule; user notified | ✅ — ⚠️ "respond within defined time" not implemented (undefined, §8) | booking tests, E2E |
| FR-8 Reviews after a completed visit; rating updated | ✅ | domains tests |
| FR-9 Admin management (clinics, doctors, users, catalog, reviews, overview) | ✅ | domains, catalog tests, E2E |
| Comparison & decision support (price comparison, discovery assistant) | ✅ rule-based | catalog tests, parity, E2E |

### 7.2 Non-functional requirements

| Requirement | Status |
| --- | --- |
| REL-1 minimal downtime / high availability | ⚠️ Partial — graceful shutdown, health/readiness checks and fail-fast startup are tested (Phase 5); no deployment, monitoring or redundancy |
| REL-2 no loss of confirmed appointments | ⚠️ Partial — single committed writes, repairable slot lock, and a **local backup/restore drill** passed (Phase 5); no production backups; RPO/RTO undefined |
| REL-3 automatic error logging | ✅ structured JSON logs; unexpected errors logged with stack and request id |
| REL-4 data consistency across modules | ✅ slot lock, compare-and-set updates, reference audit (`db:verify`), domain dependency rule |
| USE-1 book within 5 steps · USE-2 clear messages · USE-4 responsive | ✅ (unchanged UI; route sweeps at 4 widths) |
| USE-3 usable without training · USE-5 consistent UI | ⚠️ Not verified by user testing |
| PER-1 pages < 3 s | ⚠️ Partial — production build: LCP ≤ 2.8 s on desktop Fast 4G; 4.4–9.1 s on mobile Slow 4G (fails); "standard connection" undefined |
| PER-2 confirmation < 2 s · PER-4 search < 2 s | ⚠️ Partial — under 500 concurrent users locally: booking p95 12 ms, search p95 6 ms; not on production infrastructure |
| PER-3 500 concurrent users | ⚠️ Partial — 500 concurrent users for 2 min locally, 26,902 requests, 0 errors (production settings, per-user rate limits); staging run pending |
| PER-5 payment validation < 5 s | ❌ out of scope (no payments) |
| SEC-1 authenticated access · SEC-6 role separation | ✅ server-side role and ownership checks |
| SEC-2 one-way password hashing | ✅ scrypt (GP1 names bcrypt/Argon2; scrypt is an equivalent memory-hard KDF built into Node) |
| SEC-3 HTTPS | ⚠️ Blocked — no HTTPS deployment; production mode verified to send Secure cookies and HSTS (Phase 5 tests) |
| SEC-4 injection / XSS / CSRF | ✅ zod validation, escaped search, Origin guard, helmet headers; React escapes output |
| SEC-5 session expiry | ✅ fixed lifetime; expired tokens rejected (Phase 5 test); no inactivity-based timeout |
| SCL-1 other cities · SCL-2 modular | ⚠️ Districts are Riyadh-only data; modules are separated by domain |
| MTN-1/2 cohesion and clean code | ✅ route → validation → auth → controller → service layering; lint clean |
| MTN-3 central trace identifier | ✅ request ids in headers, error bodies and every log line |
| AVL-1 24/7 · AVL-2 downtime notices | ❌ not implemented (no deployment / broadcast feature) |

### 7.3 Out of scope (GP1 "Phase 2" or excluded by the project brief)

Payment processing (FR-7), push notifications, SMS/WhatsApp/e-mail delivery, AI-based
recommendations, chat/messaging, advanced analytics, mobile app, multi-city expansion,
registration OTP verification (the code step is still the frontend demo).

---

## 8. Business decisions requiring supervisor confirmation

The full register — current behaviour with file and endpoint references, options, consequences,
recommendations and the approval each needs — is [`supervisor-decisions.md`](supervisor-decisions.md)
(Phase 5). It adds items E–I found in the Phase 5 audit: UI texts that claim messages are sent
(including a fake "Reminder sent" success), development delivery of reset links, the undefined
performance/recovery targets, payment scope, and three smaller items. Production readiness: [`production-readiness.md`](production-readiness.md).
Summary of the original four:

1. **"Instant confirmation" vs GP1 Pending.** Every place it appears:
   - Clinic search filter **"Instant Confirmation Only"** (`ClinicFilters.jsx`, desktop and mobile) →
     `instantOnly` query → `features.instantConfirmation`;
   - Badge **"Instant Confirmation"** on treatment price comparison (`PriceComparison.jsx`);
   - Clinic profile booking dock **"Instant MOH Confirmation"** and button **"Proceed to Instant
     Booking"** (`BookingDock.jsx`);
   - Clinic portal toggle **"Instant confirmation — Bookings are confirmed automatically when a slot
     is free"** (`ClinicProfilePage.jsx`) → `PATCH /clinics/:id` `features.instantConfirmation`;
   - Data: `Clinic.features.instantConfirmation` (4 of 8 seeded clinics).

   **Current behaviour (unchanged):** every patient booking starts **Pending** (GP1 FR-5). The flag is
   stored, editable and filterable but does not change the workflow, so the copy over-promises.
   **Smallest consistent resolution (recommended):** treat the flag as the clinic's standing FR-6
   decision — in `createAppointment`, a patient booking at such a clinic is created Pending and
   accepted at once on the clinic's behalf (`decision: accepted`, a "confirmed" notification). It is
   one guarded branch in the service (mock and API), keeps all Stitch copy true, and preserves the
   FR-5/FR-6 audit trail. Alternative: keep behaviour and change the four labels. **Not implemented
   until confirmed.**
2. **Clinic response deadline (FR-6 "within defined time").** No duration is defined. Pending
   requests do not expire and keep holding their time. Making it configurable would need a periodic
   job (or a `npm run` task scheduled by cron) that declines overdue requests and notifies patients;
   there is no scheduler in the current architecture, so it is documented, not built. Needed: the
   duration and what happens at expiry.
3. **Cancellation rule.** Patients may cancel until the visit starts; clinics may cancel confirmed
   bookings until the start; no fee (GP1 defines neither a deadline nor a fee; payments are out of
   scope). Needs confirmation.
4. **Password-reset channel.** GP1 says only "Password reset functionality is provided"; the UI says
   "Check your inbox … secure link". An e-mail provider (SMTP or an e-mail API) and its credentials
   are needed before reset can work in production.
5. **Clinic staff patient picker** lists all active patients (name, phone, e-mail); a search-by-phone
   flow would expose less data.
6. **Patients may hold overlapping appointments with different doctors** (not prohibited by GP1).

---

## 9. Verification

| Check | Result |
| --- | --- |
| `npm run test:api` | 118/118 (API 32, booking 23, domains 14, database 10, catalog 9, account 9, readiness 8, config 7, security 3, tracing 3) |
| Frontend call ↔ route check | 80/80 calls matched |
| API vs mock parity (browser, full API mode) | 67/67 functions/combinations; assistant counts identical for 15/15 |
| Browser E2E, full API mode | Phase 4 flows 17/17 (assistant incl. empty result, catalog, detail, profile, password change, forgot/reset incl. reuse, admin catalog incl. 409); booking 19/19; clinic booking + reschedule 7/7 |
| Route sweep | full API mode 86 visits, 0 problems; mock mode 172 visits, 0 problems, 0 API calls; mock booking flow 6/6 |
| `npm run db:setup` / `seed` / `db:verify` | consistent; 49 indexes; no pending migrations |
| Phase 5: load test, page load, backup drill | see [`production-readiness.md` §2](production-readiness.md#2-checks-executed-in-phase-5) |
