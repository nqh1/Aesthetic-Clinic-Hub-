# Supervisor decision register

Aesthetic Clinic Hub · created in Phase 5, updated in Phase 6 and **Phase 7**. Each entry states the
current behaviour (with files and endpoints), the GP1 requirement, the conflict, the options and
their consequences, a **recommendation** (a proposal, not an approved decision), and the approval
needed before anything changes. Line numbers refer to the repository as audited.

**Decisions confirmed in the Phase 7 brief:** demo data and demo mode are preserved; the backend must
support real data; **SMTP** is the e-mail mechanism; **payments stay mocked**; the **session
inactivity timeout is 60 days**.

| # | Decision | Status | Blocks production? |
| --- | --- | --- | --- |
| A | Instant confirmation vs Pending bookings | **Awaiting decision** — unchanged | Yes — UI promises behaviour the system does not have |
| B | Clinic response deadline (FR-6) | **Awaiting decision** | No — but a GP1 rule cannot be implemented without it |
| C | Cancellation policy | **Awaiting decision** — six "24 hours" texts (unchanged) | No |
| D | Password-reset delivery | **Decided: SMTP** (Phase 7) — implemented and tested against a local SMTP server; **provider account, credentials, sending domain and a live test still needed** | **Yes** until a real SMTP account is configured |
| E | Messages the UI says were sent | **Done** (Phase 6) | — |
| F | Development delivery of reset links | **Done** (Phase 6): development outbox | — |
| G | Performance and recovery targets GP1 leaves undefined | **Awaiting decision** | Yes — acceptance cannot be signed off |
| H | Payments (FR-7, PER-5) | **Decided: mocked** (Phase 7) — preference only; tests prove no paid status can exist | No |
| I | Smaller items (patient picker, e-mail change, overlapping bookings) | **Awaiting decision** | No |
| J | Session inactivity timeout | **Decided: 60 days** (Phase 7) — implemented and tested. **New sub-question J2:** absolute lifetime of remembered sessions | J2: no (an engineering default is in place) |
| K | Unverified compliance and marketing claims | **Done for platform-wide claims** (Phase 7) — removed or qualified; legal pages marked as drafts. Remaining: business confirmation of the items listed in K | Yes until legal texts are approved |
| L | Publishing a public demo site | **Awaiting decision** (safeguards implemented) | No |
| M | Practitioner credentials checked before listing | **New** (Phase 7) | Yes for real data |
| N | Clinic licence documents: upload and storage | **New** (Phase 7) | Yes for real data |
| O | Clinic map location for newly registered clinics | **New** (Phase 7) | No (map pins only) |

What Phase 7 did **not** change: the booking state machine, cancellation rules and texts, response
deadlines, expiry of pending requests, fees, or the instant-confirmation wording.

---

## A. Instant confirmation

**GP1.** FR-5 Output: "Appointment created (Pending)". FR-6: clinic Accept / Reject / Reschedule;
"User notified".

**Current behaviour (unchanged).** Every patient booking is created `pending`; clinic-staff bookings
start `confirmed`. Server: `server/src/services/appointment.service.js:199`
(`status = source === 'clinic' ? 'confirmed' : 'pending'`), `POST /api/appointments`. Mock:
`src/services/appointmentService.js:149`. The clinic flag `Clinic.features.instantConfirmation`
(`server/src/models/Clinic.js:21`; 4 of 8 seeded clinics) is stored, editable and filterable but has
no effect on the workflow. The Phase 6 browser tests confirm it: booking DermaArt (an "instant"
clinic) shows "This clinic offers instant confirmation" and then "Request Received".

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

**Options**

1. **Auto-accept for clinics that opt in.** When a patient books at a clinic with
   `instantConfirmation: true`, the booking is created Pending and immediately accepted on the
   clinic's behalf (`decision: accepted`, `decidedBy: null` = clinic policy, "confirmed"
   notification). FR-5's Pending creation and FR-6's acceptance both remain in the audit trail.
   *Consequences:* every label becomes true; one guarded branch in `createAppointment` (API and mock)
   plus tests; clinics take responsibility for unattended acceptance.
2. **Keep everything Pending and change the wording** in the six places above (UI text only).
3. **Keep the current state** — the UI keeps over-promising; not acceptable for production.

**Recommendation (not approved): option 1.** **Approval needed:** the option; for option 1,
confirmation that an opted-in clinic's standing setting counts as its FR-6 response; for option 2,
the replacement wording.

---

## B. Clinic response deadline (FR-6 "Clinic must respond within defined time")

**Current behaviour.** No deadline. Pending requests never expire and keep holding their time until
the clinic accepts/declines or the patient cancels. GP1 gives no duration.

**Phase 6 change (wording only).** The booking confirmation step said "The clinic reviews new
requests and **typically confirms within 2 hours**" — a figure that appears nowhere in GP1 or the
code. It now reads "The clinic reviews new requests and will accept, decline or propose another time.
You will be notified in the app." (`BookingConfirmationPage.jsx:184`); the success page no longer says
"shortly" (`BookingSuccessPage.jsx:66`). No duration was invented and nothing expires.

**Technical implications of any deadline:** a periodic job (no scheduler exists today — an
`npm run` task run by cron, or an in-process interval with a lock); expiry through the existing
compare-and-set update so it cannot race an acceptance; releasing the slot and notifying both sides;
whether the clock pauses outside opening hours and is capped by the visit start.

**Options:** (1) a fixed deadline → auto-decline + notify; (2) flag overdue requests in the clinic
portal only; (3) no deadline (operational expectation).

**Recommendation (not approved): option 2 first, then option 1 once a duration is agreed.**
**Approval needed:** the duration (if any) and what happens at expiry.

---

## C. Cancellation policy

**GP1.** "Appointment management (view/cancel)". No deadline or fee is defined. Payments (FR-7) are
out of scope.

**Current behaviour (unchanged).** Patients may cancel a pending, confirmed or rescheduled booking
**until its start time**, no fee, optional reason (`server/src/services/appointment.service.js:365-368`,
`PATCH /api/appointments/:id/cancel`; mock `src/services/appointmentService.js:203-209`). Clinic staff
and the treating doctor may decline a pending request at any time and cancel a confirmed booking
until its start (`appointment.service.js:466-474`; UI guard `src/utils/appointmentRules.js:34`).
Cancelling releases the time and notifies the other side in the app.

**Conflicting texts (unchanged — they depend on this decision).** Six places state
a 24-hour rule the system does not apply (cancellation stays possible — and free — until the start):

| Text | File |
| --- | --- |
| "Cancellation is complimentary up to 24 h…" | `src/components/appointment/AppointmentDialogs.jsx:67` |
| "Zero cancellation fee up to 24 hours prior" | `src/components/clinic/BookingDock.jsx:216` |
| "Complimentary cancellation up to 24h before appointment" | `src/pages/booking/BookingConfirmationPage.jsx:138` |
| "…Complimentary cancellation up to 24 hours before." | `src/pages/patient/PatientAppointmentsPage.jsx:68` |
| "Cancel or reschedule free of charge up to 24 hours before." | `src/pages/patient/PatientAppointmentDetailPage.jsx:234` |
| Terms of Service: "most allow complimentary cancellation up to 24 hours before" (draft legal text) | `src/data/content.js` (`LEGAL_PAGES.terms`) |

**Options:** (1) keep the behaviour and reword the five texts to "free cancellation until your
visit"; (2) a cut-off of X hours (inside it the patient contacts the clinic) — the texts then become
true; (3) a cut-off plus a fee (needs payments — out of scope).

**Recommendation (not approved): option 1 for launch.** **Approval needed:** the option (and, for
option 2, the number of hours and what the UI shows inside the cut-off).

---

## D. Password-reset delivery — **decided: SMTP (Phase 7)**

**Implemented.** `PASSWORD_RESET_DELIVERY=smtp` sends the reset e-mail through the configured SMTP
server (`server/src/services/delivery.service.js`, nodemailer 10.0.16): certificate checks always on,
STARTTLS required unless implicit TLS is used (production cannot turn TLS off), timeouts, no
credentials or addresses in logs. The request answers identically for every address *before* the
mail server replies (so neither the answer nor its timing reveals accounts); the page says a link is
being e-mailed, never that it arrived. If the server does not accept the message, the token is
removed and a new request works at once. Tests: `server/test/smtp.test.js` (local SMTP server: real
SMTP conversation, login, rejection, unreachable server, TLS required), `e2e/smtp-reset.test.js`
(browser → API → SMTP → link → new password).

**Still needed (cannot be done without the approver):** an SMTP provider account and credentials;
the sending address and domain with SPF, DKIM and DMARC; an https `APP_URL`; then
`npm run smtp:check:api -- --to=<your address>` and one real reset. Exact settings:
[`production-readiness.md` §5](production-readiness.md#5-password-reset-e-mail-smtp). **Live delivery
is not verified.**

---

## E. Messages the UI said were sent — **done in Phase 6**

The Phase 6 brief directed: remove false success claims, use truthful messaging, label simulated
delivery in demo mode, and add no fake integrations. No WhatsApp, SMS, e-mail or push provider exists;
notifications are in-app only (and are real in both modes). Changes (text only — no layout change):

| Before | After | File |
| --- | --- | --- |
| "Send Reminder" → success toast **"Reminder sent — WhatsApp prep instructions sent to …"** (nothing was sent) | info toast "Reminder not sent — WhatsApp and SMS reminders are not connected yet, so nothing was sent to …" | `src/pages/clinic/components/useQueueActions.jsx:42` |
| "Call to Suite" → "*Name* called — Please proceed to …" | "Call *Name* to *suite* — The app does not page patients…" | same file `:43` |
| VIP refreshment → "…requested for the suite" | "…This is a checklist reminder — no request is sent to other staff." | same file `:44` |
| "A WhatsApp confirmation with prep instructions is on its way." / "We will notify you by WhatsApp and in your dashboard." | "You will find the details and prep notes in My Appointments." / "You will be notified in the app when the clinic responds." | `src/pages/booking/BookingSuccessPage.jsx:65-66` |
| "…You will be notified by WhatsApp and in-app." | "…You will be notified in the app." | `src/pages/booking/BookingConfirmationPage.jsx:184` |
| Sign-up "We sent a 6-digit code to +966 …", "Code re-sent", hint "The code expires in 5 minutes" (API mode) | **API mode:** the code step is skipped (the API never had one; GP1 FR-1 does not require it). **Demo mode:** "Verify Your Mobile (Demo) — Demo mode: no SMS is sent…", "Demo mode — no SMS sent" | `src/pages/auth/SignupPage.jsx` |
| Forgot password "Check your inbox / Reset link sent" | per channel (see D) | `src/pages/auth/ForgotPasswordPage.jsx` |
| Error page "Our team has been notified." (no error reporting exists) | removed | `src/pages/public/RouteErrorPage.jsx:24` |
| "Your clinic will send tailored aftercare instructions via WhatsApp." / "…sent by your clinic on WhatsApp." | "…will give you tailored aftercare instructions." / "…your clinic gave you." | `TreatmentDetailPage.jsx:71`, `PatientAppointmentDetailPage.jsx:237` |
| WhatsApp reminder preference "Prep instructions, confirmations…"; dashboard "✓ WhatsApp concierge reminders on" | "Saved as your preference for when WhatsApp reminders launch. No WhatsApp messages are sent yet…"; "✓ WhatsApp reminders requested (not active yet)" | `SignupPage.jsx`, `PatientProfilePage.jsx:109`, `PatientDashboardPage.jsx:261` |
| "…has been notified", "patients are notified instantly" | "…notified in the app" (true: an in-app notification is created in API and mock mode) | queue, workflow, appointments pages |
| Intake "Message sent to patient" (also shown for the patient's *own* reason) | "Reason shown to the patient (in the app)" / "Patient's cancellation reason" | `src/pages/doctor/components/IntakeModal.jsx:112` |

Proven by browser tests in both modes (`e2e/mock-mode.test.js`, `e2e/api-mode.test.js`): no
"Reminder sent", no "Check your inbox", no "We sent a 6-digit code", and a failed booking (503)
stays a failure. The "WhatsApp Concierge / Chat Now" buttons remain: they open a `wa.me` link the
visitor uses themselves (real) — but see K for the "available 24/7" claim.

**Still open:** a real reminder feature (in-app reminder notification, or WhatsApp/SMS through an
approved provider) needs a product decision.

---

## F. Development delivery of reset links — **done in Phase 6 (option 2)**

The development server no longer writes reset links or tokens to the log. With
`PASSWORD_RESET_DELIVERY=outbox` (the development default) each message is written as a file to the
git-ignored `server/.dev-outbox/` (owner-only permissions; expired messages are pruned) and the log
line names only the file. The old value `log` still starts the server but behaves as `outbox`, with a
deprecation warning. Automated tests read links from an in-memory channel (`memory`, refused outside
`NODE_ENV=test`). Production refuses both (`server/src/config/env.js`). Tests:
`account.test.js` (the log never contains the token or link; file mode 600),
`config.test.js`, `readiness.test.js`, and the browser test that resets a password from the outbox.
Option 3 (a local SMTP sink) becomes relevant once SMTP delivery exists (D).

---

## G. Performance and recovery targets GP1 leaves undefined

| GP1 | Missing definition | Proposed acceptance criterion (for approval) |
| --- | --- | --- |
| PER-1 "pages load within 3 s on standard internet connections" | which connection/device; which metric | LCP ≤ 3 s at the 75th percentile, production build, cold cache, on a stated profile. Phase 6 measured **desktop Fast 4G: pass**; **mobile Slow 4G (1.6 Mbps, 4× CPU): still fails** — see production-readiness §4.2 |
| PER-3 "at least 500 concurrent users" | workload, error budget, infrastructure | 500 concurrent users with the documented mix for 10 min on staging hardware equal to production, error rate < 1 %, p95 < 2 s |
| REL-1 / AVL-1 "high availability", "24/7" | uptime target, maintenance window | a monthly availability target measured by an external check of `/api/health/db` |
| REL-2 "no data loss of confirmed appointments" | RPO / RTO, backup frequency, retention | RPO, RTO, backup frequency and retention to be set; a restore drill each release |
| AVL-2 "down-time notifications broadcast in advance" | channel and lead time | e.g. an in-app banner ≥ 24 h before planned maintenance |

**Approval needed:** the numbers and the measurement method for each. (No figure in this table has
been adopted — they are examples to decide on.)

---

## H. Payments (FR-7, PER-5) — **decided: mocked (Phase 7)**

The app records a payment **preference** only (`paymentMethod`: pay at clinic or installments) and
says "Online card payment launches in Phase 2. No payment is taken now." There is no payment route,
no paid status, no transaction, amount or card field. `server/test/payments.test.js` proves that
payment fields sent with a booking are dropped, that `card` is refused, that the schema has only the
preference and the listed price, that no route mentions payments, and that clinic staff cannot set a
"paid" status. Phase 7 also removed "installments approved immediately" from the sign-up page. A
future gateway must live behind its own service (e.g. `server/src/services/payment.service.js`) with
a separate approval of provider, scope and PCI responsibilities.

---

## I. Smaller items

1. **Clinic staff patient picker** (`GET /api/clinics/:id/patients`) lists every active patient's
   name, phone and e-mail to every clinic's staff (verified as the clinic's own staff only — other
   clinics and patients get 403). Recommendation: search by phone/e-mail instead of a full list.
2. **E-mail change** (`PATCH /api/me`) takes effect without verifying the new address.
   Recommendation: verify once an e-mail provider exists (D).
3. **Overlapping bookings for one patient** with different doctors are allowed (GP1 is silent).
   Recommendation: keep unless the supervisor wants it prevented.

---

## J. Session inactivity timeout (SEC-5, FR-2) — **decided: 60 days (Phase 7)**

**Implemented.** Sessions are now server-side records (`sessions` collection); the cookie names one.
A session ends after **60 days without qualifying activity** (`SESSION_IDLE_DAYS=60`), at its
absolute end, on logout (the record is deleted — a copied cookie stops working), on a password
change (other devices) and on a password reset (all devices). Qualifying activity = an authenticated
request the user causes; the start-up session check (`GET /auth/me`) and requests marked
`X-Session-Activity: background` (the header's notification feed) never extend a session.
Tests: `server/test/session.test.js` (controlled clock).

**J2 — absolute lifetime of remembered sessions (needs confirmation).** It was 30 days; with a
30-day cap every remembered session ended before the approved 60-day inactivity rule could apply.
Phase 7 set the default to **90 days** — the previous configured maximum, not a new figure — so the
60-day rule is the effective limit for active users. Browser-session sign-ins (no "Remember me")
still end after 12 hours. *Approval needed:* confirm 90 days or give another value above 60 (or no
absolute cap); `REMEMBER_ME_DAYS` changes it, and the server warns if it is ≤ 60.

---

## K. Unverified compliance and marketing claims — **platform-wide claims fixed (Phase 7)**

An individual clinic's credential (its MOH licence number on its own page, reviewed when an admin
approves the clinic) is kept. Platform-wide legal, security or certification statements without
evidence were removed or replaced with what the product actually does:

| Before | After | File |
| --- | --- | --- |
| "Saudi MOH Authorized Platform", "256-Bit SSL", "PDPL Compliant" | "Clinics reviewed before listing", "One-way hashed passwords", "No card details collected" | `SignupPage.jsx` |
| "256-bit AES Encrypted • MOH Health Data Protected" | "Passwords stored only as one-way hashes" | `LoginPage.jsx` |
| "MOH & SFDA Verified Secure Gateway", "MOH & SFDA Compliant Platform • 256-bit SSL", "board-certified surgeons" | "Clinics reviewed before listing", "Clinic accounts go live after our team's review", "surgeons" | `ProviderLoginPage.jsx` |
| "MOH Saudi Compliant Platform" | "Clinics reviewed before listing" | `Footer.jsx` |
| "Complies with Saudi NCA encryption standards." | "Stored only as a one-way hash (Argon2id)." | `AuthWidgets.jsx` |
| Hero "100% MOH Certified", "15 Min VIP Concierge", "Verified Portals", "Strict PDPL & MOH Privacy" | live counts: verified clinics, patient rating, verified reviews; "Clinics reviewed by our team"; "Private by design" | `ClinicsPage.jsx` |
| "Instant WhatsApp assistance available 24/7" | "Message our concierge on WhatsApp" | `BookingSummary.jsx` |
| "Confidential Care Guarantee … Saudi Health Information Exchange regulations"; "Shared only with your treating clinic, in line with PDPL/MOH"; "visible to the treating clinic only (PDPL)" | who can actually see intake notes: the clinic, the doctor **and platform administrators** | `BookingDock.jsx`, `BookingDateTimePage.jsx`, `IntakeModal.jsx`, `AppointmentDetailsModal.jsx` |
| "Guaranteed all-female attendance", "Absolute public avoidance" | requests "where the clinic offers them" | `BookingDateTimePage.jsx` |
| "Board-Certified Aesthetic Specialists", "N Board-Certified Specialists", "assigns a board-certified specialist" | without the unverified credential | `DoctorsPage.jsx`, `ClinicDetailPage.jsx`, `BookingDoctorPage.jsx` |
| "100% MOH Licensed — strict compliance", "MOH-audited", "case logs and machine specifications", "digital health records", "installments approved immediately", "Encrypted before/after vault" | what exists: licence-checked clinics, price/duration/review comparison, moderated reviews, pay at clinic or installments where offered, "your bookings in one place" | `src/data/content.js` |
| Clinic application: "SAUDI ARABIA HEALTHCARE PROVIDER ACCREDITATION", "certified MOH compliance", "verified against the MOH Facility Health Database", "24 to 48 hours", "Average Approval SLA 36 Hours", "84% of bookings…", an endorsement quote from a demo persona, "we will notify {email} within 24–48 hours" | "Platform listing application"; what the team checks; "Review time: not yet published"; the quote removed; "No email is sent when the review is done"; a note that document files are not uploaded | `ClinicRegisterPage.jsx`, `AdminClinicsPage.jsx` |
| Clinic search page description "Explore Ministry of Health-licensed clinics …" | "Explore clinics reviewed by our team …" | `ClinicsPage.jsx` |
| Profile text generated for every newly registered clinic: "… licensed by the Saudi Ministry of Health." (the platform has not verified it — decision N) | "… clinic in {district}, Riyadh." | `server/src/services/clinic.service.js`, `src/services/clinicService.js` |
| Legal pages "Last updated …" with PDPL/NCA compliance, data download, account deletion, "re-checked annually" | marked **"Draft — not yet reviewed by a legal adviser"**; statements corrected to current behaviour | `LegalPage.jsx`, `src/data/content.js` |

Guarded by `e2e/mock-mode.test.js` (none of these phrases on 9 pages; legal pages marked draft) and
`server/test/onboarding.test.js` (the generated profile text of a new clinic).

**Attestations kept for the legal review:** the patient sign-up checkbox ("…conforms to … Ministry of
Health (MOH) patient registration guidelines", `SignupPage.jsx`) and the clinic application charter
("…adhere to the SCFHS code of ethics, PDPL and Ministry of Health regulations",
`ClinicRegisterPage.jsx`) are statements the user or clinic agrees to, not platform claims; their
wording belongs to the legal texts awaiting approval. The descriptions of the **seeded demo clinics**
(e.g. "board-certified") are demo fixtures and are kept unchanged, as the brief requires.

**Still needs the business owner:** approval of the legal texts (terms, privacy, licences); the
brand WhatsApp number (`src/constants/brand.js`) and the concierge-service description on the clinic
search page ("medical liaison team … itineraries"); "Discreet & Instant" on the home page (decision
A); and any certification the platform actually holds, with evidence, if it should be claimed.

---

## L. Publishing a public demo site — new

**Implemented safeguards (Phase 6).** `npm run build` is now a production build that **refuses** to
build without `VITE_USE_MOCK_API=false` and an explicit `VITE_API_BASE_URL`; it ships no demo
accounts, demo password or mock data (tested). The offline demo is built only on purpose with
`npm run build:demo`. Seeded demo accounts carry `isDemo` and a production API refuses to sign them
in, keep their sessions or issue reset links for them.

**Decision needed:** whether a demo build may be published (for example for a project showcase) and,
if so, where (a separate, clearly labelled address, never the production domain). Recommendation:
allowed only on a separate address with a visible "demo" label.

---

## M. Practitioner credentials checked before listing — new (Phase 7)

**Current behaviour.** A clinic adds a doctor and the profile is public at once
(`server/src/services/doctor.service.js:171`, `status: 'active'`); the SCFHS number is the clinic's
declaration (format validated, unique). Admins can suspend a doctor afterwards
(`PATCH /api/admin/doctors/:id/status`). GP1 FR-3 requires approval for clinics, not explicitly for
doctors. **Options:** (1) keep (clinic responsibility, admin can suspend); (2) new doctors start
`pending` until an admin checks the SCFHS registration. **Recommendation (not approved): option 2
before real data.** *Approval needed:* the option.

## N. Clinic licence documents — upload and storage — new (Phase 7)

**Current behaviour.** The application form has document drop zones, but only each file's name and
size reach the server (`registerClinicBody.documents`); no file is uploaded or stored, so an admin
cannot open a licence in the app (the page now says so). FR-3 lists "documents" as an input.
**Options:** (1) secure upload to object storage (access-controlled, size/type limits, malware
scanning, retention) — needs a storage decision; (2) verify licences outside the app (e.g. MOH
registry lookup) and record the check. **Recommendation (not approved): option 2 for launch, option 1
later.** *Approval needed:* the option and, for option 1, the storage provider.

## O. Map location of newly registered clinics — new (Phase 7)

**Current behaviour.** New clinics are stored at Riyadh's city-centre coordinates
(`server/src/services/clinic.service.js:457`) and neither the application nor the clinic profile lets
anyone change them, so their map pin is wrong. **Options:** (1) add latitude/longitude (or a map
picker) to the clinic profile; (2) place new clinics at their district's centre until (1). Either is
a UI change. *Approval needed:* the option.
