# Supervisor decision register

Aesthetic Clinic Hub · prepared in Phase 5 (production-readiness audit) · status of every item:
**awaiting decision — nothing below has been implemented.**

Each entry states the current behaviour (with the files and endpoints involved), the GP1
requirement, the conflict, the options and their consequences, a **recommendation** (a proposal
only, not an approved decision), and the approval needed before anything changes. Line numbers
refer to the repository as audited.

| # | Decision | Blocks production? |
| --- | --- | --- |
| A | Instant confirmation vs Pending bookings | Yes — UI promises behaviour the system does not have |
| B | Clinic response deadline (FR-6) | No — but a GP1 rule is unimplementable without it |
| C | Cancellation policy | No |
| D | Password-reset delivery channel and provider | **Yes** — account recovery is disabled in production |
| E | Messages the UI says were sent (WhatsApp, reminders, SMS codes) | **Yes** — includes a fake success message |
| F | Development delivery of reset links (live token written to the dev log) | No (development only) |
| G | Performance and recovery targets GP1 leaves undefined | Yes — acceptance cannot be signed off |
| H | Scope confirmation: payments (FR-7, PER-5) | No |
| I | Smaller items (patient picker, e-mail change, overlapping bookings) | No |

---

## A. Instant confirmation

**GP1.** FR-5 Output: "Appointment created (Pending)". FR-6: clinic Accept / Reject / Reschedule;
"User notified".

**Current behaviour (unchanged).** Every patient booking is created `pending`; clinic-staff bookings
start `confirmed`. Server: `server/src/services/appointment.service.js:199`
(`status = source === 'clinic' ? 'confirmed' : 'pending'`), `POST /api/appointments`. Mock:
`src/services/appointmentService.js:149`. The clinic flag `Clinic.features.instantConfirmation`
(`server/src/models/Clinic.js:21`; 4 of 8 seeded clinics) is stored, editable and filterable but has
no effect on the workflow.

**Where the UI promises instant confirmation**

| Place | Text | File |
| --- | --- | --- |
| Clinic search filter | "Instant Confirmation Only" (desktop and mobile) → `instantOnly` → `GET /api/clinics?instantOnly=true` | `src/components/clinic/ClinicFilters.jsx:165, 236`; `server/src/services/clinic.service.js:94` |
| Treatment price comparison | badge "Instant Confirmation" | `src/components/treatment/PriceComparison.jsx:16` |
| Clinic booking panel | badge "Instant MOH Confirmation"; button "Proceed to Instant Booking" | `src/components/clinic/BookingDock.jsx:66, 212` |
| Booking confirmation step | "This clinic offers instant confirmation — your slot is secured as soon as you confirm." | `src/pages/booking/BookingConfirmationPage.jsx:183` |
| Booking success page | overline "Instant Confirmation" — shown only when the stored status is `confirmed`, so it is accurate today | `src/pages/booking/BookingSuccessPage.jsx:59` |
| Clinic portal setting | toggle "Instant confirmation — Bookings are confirmed automatically when a slot is free." → `PATCH /api/clinics/:id` `features.instantConfirmation` | `src/pages/clinic/ClinicProfilePage.jsx:27`; `server/src/services/clinic.service.js:278` |
| Clinic dashboard | panel subtitle "Instant booking approvals" (refers to staff approving quickly) | `src/pages/clinic/ClinicDashboardPage.jsx:441` |

Note: "your slot is secured as soon as you confirm" is technically true — a pending request holds
its time immediately — but the surrounding wording says "confirmation".

**Options**

1. **Auto-accept for clinics that opt in.** When a patient books at a clinic with
   `instantConfirmation: true`, the booking is created Pending and immediately accepted on the
   clinic's behalf (`decision: accepted`, `decidedBy: null` = clinic policy, "confirmed"
   notification). FR-5's Pending creation and FR-6's acceptance both remain in the audit trail.
   *Consequences:* every Stitch label becomes true; one guarded branch in `createAppointment` (API
   and mock) plus tests; clinics take responsibility for unattended acceptance; the clinic toggle's
   description is already correct.
2. **Keep everything Pending and change the wording.** Rename the filter/badges (e.g. "Fast
   response"), remove "instant" from the confirmation step, success page and dock, and remove or
   relabel the clinic toggle. *Consequences:* strict GP1 reading; changes to Stitch copy in six
   places (UI text only, no layout change); the filter would need a new meaning or be removed.
3. **Keep the current state.** *Consequence:* the UI keeps over-promising — not acceptable for
   production.

**Recommendation (not approved): option 1** — smallest change that makes every UI element true while
keeping the FR-5/FR-6 trail.

**Approval needed:** the chosen option; for option 1, confirmation that an opted-in clinic's standing
setting counts as its FR-6 response; for option 2, the replacement wording.

---

## B. Clinic response deadline (FR-6 "Clinic must respond within defined time")

**Current behaviour.** No deadline. Pending requests never expire and keep holding their time until
the clinic accepts/declines or the patient cancels (`server/src/constants/domain.js`
`ACTIVE_APPOINTMENT_STATUSES`; `server/src/services/appointment.service.js` `updateStatus`). GP1
gives no duration.

**Conflicting UI text.** `src/pages/booking/BookingConfirmationPage.jsx:184`: "The clinic reviews new
requests and **typically confirms within 2 hours**." — a figure that appears nowhere in GP1.

**Technical implications of any deadline**
- A periodic job is required (there is no scheduler today): e.g. a `npm run` task run by cron or the
  host's scheduler every few minutes, or an in-process interval (only safe with a single instance or
  a lock).
- Expiry must use the existing compare-and-set update so it cannot race a clinic accepting at the
  same moment, and must release the slot (`slotLock.release`) and notify the patient (and clinic).
- Decide whether the deadline counts from booking time, is capped by the visit start time, and
  whether it pauses outside opening hours.

**Options:** (1) a fixed deadline (e.g. N hours) → auto-decline + notify; (2) a deadline that only
flags overdue requests in the clinic portal (no status change); (3) no deadline — treat FR-6's rule
as an operational expectation, and remove or qualify the "within 2 hours" text.

**Recommendation (not approved): option 2 first** (visible, reversible, no patient-facing state
change), then option 1 once a duration is agreed.

**Approval needed:** the duration (if any), what happens at expiry, and the wording of the
"typically confirms within 2 hours" sentence.

---

## C. Cancellation policy

**GP1.** User capabilities: "Appointment management (view/cancel)". No deadline or fee is defined.
Payments (FR-7) are out of scope.

**Current behaviour**
- Patients may cancel a pending, confirmed or rescheduled booking **until its start time**, no fee,
  optional reason (`server/src/services/appointment.service.js:365-368`, `PATCH /api/appointments/:id/cancel`;
  mock `src/services/appointmentService.js:203-209`; reasons in
  `src/components/appointment/AppointmentDialogs.jsx:12`).
- Clinic staff and the treating doctor may decline a pending request at any time, and cancel a
  confirmed/rescheduled booking until its start (`statusChangeError`, `appointment.service.js:466-474`;
  UI guard `src/utils/appointmentRules.js:34`). After the start, staff record completed or no-show.
- Cancelling releases the time slot and notifies the other side; repeating it is a no-op.

**Options:** (1) keep as is; (2) a cut-off (e.g. no patient cancellation within X hours of the visit;
the patient must contact the clinic); (3) a cut-off plus a late-cancellation fee or no-show record
(needs payments — out of scope).

**Recommendation (not approved): option 1 for launch**, with any cut-off decided by the clinics; no
fees while payments are out of scope.

**Approval needed:** confirmation of option 1, or the cut-off (hours) and what the UI shows inside it.

---

## D. Password-reset delivery

**GP1.** UC-1 alternative flow "Forgotten password → Reset"; Error handling: "Password reset
functionality is provided". **No delivery channel is specified.**

**Current behaviour.** The reset itself is complete and tested (random 32-byte token, only its
SHA-256 stored, 30-minute expiry, single use under concurrency, identical answers for every
address, all sessions end) — `server/src/services/auth.service.js:137-189`,
`POST /api/auth/forgot-password`, `POST /api/auth/reset-password`. Delivery
(`server/src/services/delivery.service.js`, `PASSWORD_RESET_DELIVERY`):
- production default `disabled` → the request answers **503 `RESET_UNAVAILABLE`** ("not available
  yet — contact support"); nothing is claimed as sent;
- development `log` → see decision F.

**Conflicting UI text.** `src/pages/auth/ForgotPasswordPage.jsx:41, 61`: "Check your inbox · Reset
link sent · If an account exists for …, you will receive a secure link … within a few minutes" and
"we will send you a secure reset link".

**Options:** (1) e-mail through an SMTP relay or a transactional e-mail API (the UI already says
"inbox"); (2) SMS (needs an SMS provider; UI text change); (3) no self-service reset at launch —
support-assisted recovery, UI text changed.

**Recommendation (not approved): option 1** — integration plan, interface, configuration and tests in
[`production-readiness.md` §5](production-readiness.md#5-password-reset-e-mail-integration-plan).

**Approval needed:** the provider (and who pays for it), the sending domain/address, the credentials
(supplied out of band, never in the repository), and the e-mail wording.

---

## E. Messages the UI says were sent (WhatsApp, reminders, SMS codes)

No WhatsApp, SMS or e-mail provider exists; notifications are in-app only. These texts describe
deliveries that do not happen:

| Text | File | Behaviour today |
| --- | --- | --- |
| Clinic queue button **"Send Reminder"** → toast **"Reminder sent — WhatsApp prep instructions sent to …"** | `src/pages/clinic/components/QueueActions.jsx:62`; `src/pages/clinic/components/useQueueActions.jsx:41` | **Fake success:** no API call, nothing is sent (mock and API mode) |
| "A WhatsApp confirmation with prep instructions is on its way." / "We will notify you by WhatsApp and in your dashboard." | `src/pages/booking/BookingSuccessPage.jsx:65-66` | Only the in-app notification is created |
| "You will be notified by WhatsApp and in-app." | `src/pages/booking/BookingConfirmationPage.jsx:184` | In-app only |
| Sign-up: "We sent a 6-digit code to +966 …"; "Code re-sent" toast | `src/pages/auth/SignupPage.jsx:198, 324` | No code is sent; any 6 digits are accepted; the server does not verify phone ownership |
| "Follow the aftercare instructions sent by your clinic on WhatsApp." | `src/pages/patient/PatientAppointmentDetailPage.jsx:237` | Refers to the clinic's own channel (acceptable as guidance) |
| WhatsApp reminder preference toggles | Sign-up, profile, dashboard | Stored preference only |

The "WhatsApp Concierge" buttons open a `wa.me` link the person uses themselves — that is real.

**Options:** (1) integrate a WhatsApp Business / SMS provider (GP1 lists push notifications and
messaging as Phase 2); (2) until then, make the texts truthful: "Send Reminder" creates an in-app
notification for the patient (real) with an accurate toast, or is hidden; WhatsApp/SMS sentences
say "in your dashboard"; the sign-up code step is removed or marked as a demo.

**Recommendation (not approved): option 2 before production**, at minimum removing the fake
"Reminder sent" success.

**Approval needed:** which texts to change (and to what), and whether "Send Reminder" becomes an
in-app notification or is hidden.

---

## F. Development delivery of reset links

**Current behaviour.** With `PASSWORD_RESET_DELIVERY=log` (development/test default),
`server/src/services/delivery.service.js:15` writes the full reset URL — including the live token —
to the server log, so the flow can be exercised without e-mail. Production refuses this setting
(`server/src/config/env.js:76`; tested in `config.test.js` and `readiness.test.js`).

**Conflict.** The Phase 5 brief asks that reset tokens and reset URLs with live tokens are never
logged. If that applies to development as well, the current mechanism must change.

**Options:** (1) keep (development only, refused in production); (2) replace with a development
"outbox": each message written as a file in a git-ignored folder (e.g. `server/.dev-outbox/`), the
log line only says "reset message written to the dev outbox" (no token); (3) a local mail catcher
(SMTP sink) once SMTP delivery exists.

**Recommendation (not approved): option 2 now, option 3 when the e-mail integration lands.**

**Approval needed:** whether the "never log tokens" rule applies to development.

---

## G. Performance and recovery targets GP1 leaves undefined

| GP1 | Missing definition | Proposed acceptance criterion (for approval) |
| --- | --- | --- |
| PER-1 "pages load within 3 s on standard internet connections" | which connection/device; which metric | LCP ≤ 3 s at the 75th percentile on a stated profile (e.g. Fast 4G desktop **and** Slow 4G mid-range mobile), production build, cold cache |
| PER-3 "at least 500 concurrent users" | workload, error budget, infrastructure | 500 concurrent users with the documented browsing/booking mix for 10 min on staging hardware equal to production, error rate < 1 %, p95 < 2 s |
| REL-1 / AVL-1 "high availability", "24/7" | uptime target, maintenance window | monthly availability target (e.g. 99.5 %) measured by an external health check on `/api/health/db` |
| REL-2 "no data loss of confirmed appointments" | RPO / RTO | e.g. RPO ≤ 24 h (or point-in-time on Atlas), RTO ≤ 1 h; a restore drill each release |
| AVL-2 "down-time notifications broadcast in advance" | channel and lead time | e.g. in-app banner ≥ 24 h before planned maintenance |

**Approval needed:** the numbers and the measurement method for each.

---

## H. Scope confirmation: payments (FR-7, PER-5)

GP1 FR-7 (payment processing) and PER-5 (payment validation within 5 s) are in GP1's requirement
lists, while its scope section lists online payments under Phase 2 and the project brief excludes
payment processing. The app records a payment preference only (`paymentMethod`: pay at clinic or
installments). **Approval needed:** confirm FR-7/PER-5 are out of scope for this release.

---

## I. Smaller items

1. **Clinic staff patient picker** (`GET /api/clinics/:id/patients`) lists every active patient's
   name, phone and e-mail to every clinic's staff. Recommendation: search by phone/e-mail instead.
2. **E-mail change** (`PATCH /api/me`) takes effect without verifying the new address.
   Recommendation: verify once an e-mail provider exists (D).
3. **Overlapping bookings for one patient** with different doctors are allowed (GP1 is silent).
   Recommendation: keep unless the supervisor wants it prevented.
