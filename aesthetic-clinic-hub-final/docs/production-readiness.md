# Production readiness

Aesthetic Clinic Hub · Phase 5 audit, updated in Phase 6 and **Phase 7** (system hardening, SMTP,
sessions). Companion documents: [`audit-report.md`](audit-report.md) (findings, GP1 traceability),
[`supervisor-decisions.md`](supervisor-decisions.md) (decisions and approvals) and
[`backend-mapping.md`](backend-mapping.md) (endpoints, implementation and GP1 status).

## 1. Verdict

**Not production-ready.** The application is functionally complete for its approved scope and
heavily tested (174 API tests, 9 frontend build tests, 23 browser tests). Phase 7 added the approved
**60-day session inactivity timeout** with server-side sessions, **SMTP** password-reset e-mail
(tested against a local SMTP server), shared rate limiting for several instances, payment-mock
isolation tests, real-data onboarding tests, a first-administrator bootstrap, and removed the
remaining unsupported compliance claims. What still blocks production: no production database,
backups or HTTPS deployment; no SMTP provider account (live e-mail unverified); no monitoring;
mobile pages still miss 3 s on Slow 4G; legal texts are drafts; and the open decisions in
`supervisor-decisions.md`. §9 lists the blockers in order.

**Audit environment.** macOS 26.6 (Apple M4, 16 GB), Node 24.18.0, MongoDB 8.0.16 standalone from a
temporary binary in the session's scratch folder (no permanent MongoDB is installed — the user
declined a Homebrew install in Phase 3), Google Chrome. The machine was **on mains power** for the
Phase 7 measurements (`caffeinate -s`), so no run was interrupted by sleep. The repository is **not a
Git repository**; the audited copy is `/Users/absarhassan/Desktop/abc/aesthetic-clinic-hub` (the
Windows path in the briefs does not exist here). Local results are indicative, not staging evidence.

---

## 2. Checks executed

### 2.1 Phase 7

| Check | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | pass |
| Frontend build-configuration tests | `npm run test:web` | **9/9** (production build refuses unsafe settings; production bundle has no demo data; demo build keeps it) |
| API and database tests | `npm run test:api` | **174/174** in ~31 s — 135 from Phase 6 (none removed or weakened) + 39 new: sessions 14, SMTP 6, onboarding 7, rate limiting 5, payments 3, config +3, readiness +1 |
| Browser tests | `npm run test:e2e` | **23/23** on the final code — demo mode 10 (0 API requests), production build on the API + outage 8, SMTP reset 3, layout/accessibility 2 (36 pages × 3 widths: 0 overflow, 0 serious/critical axe findings; keyboard focus). One earlier rerun had 22/23: the keyboard-focus test's navigation hit a detached browser frame (Chrome swapped the tab mid-navigation; no assertion failed). It passed 3/3 alone; the navigation helper now retries up to three times (`e2e/lib.js`), and the full suite passed |
| Database setup / verification | `npm run db:setup`, `npm run db:verify` | consistent: **16 collections, 54 indexes** (+`sessions`, +`ratelimitcounters`); upgrade of an existing database verified (§7.3) |
| Load test, 500 users × 2 min | `npm run perf:load` | **26,755 requests, 0 errors**, peak 500 users; p95 search 6 ms, booking 14 ms, sign-in 42 ms (§4.1) |
| Page load, 5 cold runs per page | `npm run perf:pages -- --runs=5` | desktop Fast 4G **0.92–1.79 s ✔** · mobile Slow 4G **3.13–4.76 s ✘** (§4.2) |
| Backup and restore drill | `mongodump` / `mongorestore` (Database Tools 100.12.2) | restored into a new database: **16 collections, 54 indexes, 253 documents, `dbHash` identical, `db:verify` consistent**; a second restore without `--drop` changed nothing (§7.4) |
| Dependency audit | `npm audit` ×4 | server 0 · perf 0 · e2e 0 · root 7 build-time (Tailwind 3); **Vite 7.3.6 dev-server advisories fixed by 7.3.7** (§6.2) |
| SMTP check command | `npm run smtp:check:api [-- --to=…]` against the local test SMTP server | connect-only and one-message modes both work from the repository root (the root script now forwards `--to=`, which npm had been dropping; `admin:create:api` fixed the same way and exercised on a disposable database) |
| SMTP live delivery | `npm run smtp:check:api -- --to=…` | **not run — no SMTP account exists** (blocked by credentials) |

### 2.2 Development database incident (Phase 7)

The development database lived in the session's temporary folder, because no permanent MongoDB was
installed. Between 17 and 21 October, macOS's periodic cleanup of `/tmp` deleted files that had not
been used for three days — the MongoDB binary, the backup tools, and part of the database directory
(the WiredTiger version file and most index files). MongoDB refused to start on it.
**The damaged directory was not modified.** A copy was repaired (`mongod --repair` on the copy
only): all 14 collections with their original document counts (38 users, 56 appointments, 15
reviews …) and all 49 indexes were recovered, `db:verify` reported it consistent, and `db:setup`
upgraded the copy to the Phase 7 schema without loss. Both remain in the temporary folder.
**Recommendation:** keep development data in a durable MongoDB (an installed server, Docker with a
volume, or a free Atlas cluster) and re-seed it; never in `/tmp`. The same rule applies to any
production database (§8.2).

---

## 3. Requirement classification

Full traceability (Phase 7): [`audit-report.md` §16.4](audit-report.md#164-gp1-requirement-traceability-phase-7).

| Status | GP1 requirements |
| --- | --- |
| **Verified by executed test** | FR-1, FR-2 (incl. 60-day inactivity expiry), FR-3 (except document upload), FR-4, FR-5, FR-8, FR-9; SEC-1, SEC-2, SEC-4 (API), SEC-5, SEC-6; REL-3, REL-4; USE-1, USE-2, USE-4; MTN-3 |
| **Partially verified** | FR-6 (response deadline undefined), PER-1 (desktop pass, mobile fail), PER-2, PER-3, PER-4 (local machine only), REL-1, REL-2, SCL-1, SCL-2 |
| **Verified by code inspection only** | MTN-1, MTN-2 (lint clean, layered modules) |
| **Blocked by missing infrastructure** | SEC-3 (no HTTPS deployment), AVL-1 (no deployment or monitoring); live SMTP delivery (credentials) |
| **Not tested** | USE-3 (usability study), USE-5 (visual consistency review) |
| **Not implemented** | AVL-2 (maintenance notices); FR-3 document upload/storage (decision N) |
| **Out of scope — intentionally mocked** | FR-7, PER-5 (payments; decision H) |
| **Requires supervisor decision** | A, B, C, G, I, J2, L, M, N, O (and legal-text approval, K) |

---

## 4. Performance

### 4.1 API load test (PER-2, PER-3, PER-4)

`perf/load-test.js` (Node built-ins). Each virtual user browses with a 1–3 s pause: clinic search,
filtered search (keyword + availability), a clinic profile, availability, the treatment catalog, the
discovery assistant; 10 % also sign in and make up to five bookings. `--client-ips` gives each user
its own `X-Forwarded-For` address (`TRUST_PROXY=1`), so per-client rate limits apply as behind a real
proxy. Safety: localhost only unless `--allow-remote`; never an API reporting `production` except a
local production-mode process with `--local-production-mode`.

**Phase 7 run** (21 Oct 2026, mains power, disposable database `aesthetic_clinic_hub_loadtest_test`,
API with production rate limits, `RATE_LIMIT_STORE=mongodb` and server-side sessions, access logs on;
development `NODE_ENV` because a production API refuses the seeded demo accounts the bookers use):

| Endpoint | Requests | Errors | p50 | p95 | p99 | Max |
| --- | --- | --- | --- | --- | --- | --- |
| search | 4,563 | 0 | 4 ms | 6 ms | 8 ms | 65 ms |
| search (filtered, incl. availability) | 4,482 | 0 | 4 ms | 6 ms | 8 ms | 67 ms |
| clinic profile | 4,413 | 0 | 4 ms | 6 ms | 8 ms | 79 ms |
| availability | 4,636 | 0 | 3 ms | 4 ms | 6 ms | 49 ms |
| treatments | 4,225 | 0 | 3 ms | 4 ms | 6 ms | 49 ms |
| recommendation | 4,136 | 0 | 3 ms | 4 ms | 6 ms | 62 ms |
| sign-in (Argon2id + session record) | 50 | 0 | 31 ms | 42 ms | 70 ms | 70 ms |
| booking | 250 (all 201) | 0 | 9 ms | 14 ms | 16 ms | 43 ms |

26,755 requests in 122.9 s (217.6 req/s), peak 500 concurrent users, **0 errors**; no error log
lines and no 5xx in the API log; `db:verify` afterwards consistent (305 appointments, 50 sessions,
100 shared rate-limit counters); database dropped afterwards. Sign-in p95 is 42 ms vs 131 ms with
scrypt in Phase 5. (The three Phase 6 attempts were invalid — the laptop slept on battery.)

**Limits — why PER-2/3/4 stay "Partial":** one Node process on a laptop, loopback network, 8 clinics
and ~300 appointments. **Remaining:** 10 minutes on staging hardware equal to production, a
production-sized dataset, the real network, and agreed criteria (decision G). Production-scale
performance is **not verified**.

### 4.2 Page load (PER-1)

`perf/page-load.js`: Chrome against a **production build** served by `vite preview` (gzip), API in
production mode behind its proxy, a fresh profile per run (cold cache), **5 runs per page**, medians.
*desktop-fast-4g*: ≈ 8.1 Mbps, 165 ms RTT, no CPU slowdown, 1440 px. *mobile-slow-4g*: ≈ 1.44 Mbps,
563 ms RTT, 4× CPU slowdown, 390 px. All 70 runs succeeded first time.

| Page | Desktop LCP: Phase 6 → **Phase 7** | Mobile LCP: start of Phase 6 → Phase 6 → **Phase 7** | Mobile "data ready" |
| --- | --- | --- | --- |
| Home | 1.53 → **1.19 s** | 9.00 → 5.72 → **4.62 s** | 8.9 s |
| Clinic search | 1.05 → **1.02 s** | 6.00 → 4.01 → **3.98 s** | 11.0 s |
| Clinic profile | 1.80 → **1.79 s** | 7.30 → 4.56 → **4.68 s** | 8.2 s |
| Treatments | 0.94 → **0.92 s** | 4.21 → 3.24 → **3.13 s** | 8.4 s |
| Treatment comparison | 1.11 → **1.11 s** | 4.90 → 3.98 → **4.03 s** | 8.6 s |
| Booking: date & time | 1.31 → **1.34 s** | 5.11 → 4.43 → **4.76 s** | 6.4 s |
| Sign in | 1.36 → **1.18 s** | 5.70 → 5.44 → **4.67 s** | 5.3 s |

Spread between runs ≤ 1 % (one desktop run at 1.84 s). **Phase 7 change:** the largest image of the
home and sign-in pages is requested as soon as the app's code runs (`src/main.jsx`), instead of after
the page's code has loaded: home −1.1 s, sign-in −0.8 s on mobile. The booking page measured
consistently ~0.3 s slower than in Phase 6 (all five runs 4.76–4.78 s); the cause was not
investigated.

**Mobile still fails 3 s.** The largest content depends on a chain of round trips (HTML → ≈ 210 KB
gzip of JavaScript → page code → API data → images) at 563 ms each, plus 4× CPU. Remaining options,
all architectural: pre-render or server-render the public pages; an image CDN with responsive sizes
and WebP/AVIF for **API-served** clinic photos; HTTP/2 or HTTP/3 at the edge (`vite preview` is
HTTP/1.1); compress API JSON at the proxy; defer the animation library (41 KB gzip, used by the root
layout's toasts, menus and drawers — a UI rework). Which profile is "standard internet" is decision G.

```bash
npm run perf:install                                   # once (puppeteer-core in perf/ only)
VITE_USE_MOCK_API=false VITE_API_BASE_URL=/api npx vite build --outDir /tmp/dist-api --emptyOutDir
API_PROXY_TARGET=http://localhost:5050 npx vite preview --outDir /tmp/dist-api --port 4173
npm run perf:pages -- --base=http://localhost:4173 --runs=5 --out=page-load.json
```

---

## 5. Password-reset e-mail (SMTP)

**Status: implemented and tested with a local test SMTP server; live delivery NOT verified** (no
provider account or credentials have been supplied, and none was chosen or created).

| Channel (`PASSWORD_RESET_DELIVERY`) | Where | Behaviour |
| --- | --- | --- |
| `smtp` | production (approved mechanism) | e-mail through the configured SMTP server (nodemailer 10.0.16) |
| `disabled` | production default until SMTP is configured | `POST /auth/forgot-password` → **503 `RESET_UNAVAILABLE`**; nothing claimed |
| `outbox` | development default | message written to `server/.dev-outbox/` (git-ignored, mode 600, pruned after expiry); the log names the file only |
| `memory` | automated tests only | kept in-process for the tests |

Production accepts only `smtp` or `disabled`; the development outbox is never a silent fallback.

**How it behaves**
- The request answers **immediately and identically** for every address (`{ sent: true, delivery: 'email', expiresInMinutes: 30 }`) and the e-mail is sent in the background, so neither the answer nor its timing reveals whether an account exists or what the mail server said (tested: the answer arrives before a 1.5 s SMTP greeting).
- The page says "If an account exists for …, we are emailing it a secure link" — never "sent" or "check your inbox", because it cannot know (browser test).
- **Accepted** = the SMTP server answered 250 for the recipient. That is not proof of delivery to the inbox; the log says so: `password reset email accepted by the SMTP server (delivery to the inbox is not confirmed)`.
- **Not accepted** (rejected recipient, refused connection, timeout, missing STARTTLS, bad login): the log records the SMTP error code only (`code`, `responseCode`, `command`), with the request id; the stored token is removed (compare-and-set, so a newer request's token is kept); the person can request a new link immediately.
- Links are built from `APP_URL` (validated; https required in production), never from the request's Host header; the token is in the fragment and removed from the address bar.
- Kept from Phase 6: 32-byte random token, only its SHA-256 stored, 30-minute expiry, single use under concurrency, one link per account per minute, every session ends after a reset, demo accounts never reset on production.
- Graceful shutdown waits (≤ 8 s) for e-mails still being handed to the SMTP server.
- E-mail content: why it was sent, the link, "works once and expires in 30 minutes", "if you did not ask for this, ignore this email"; no name or other account details.

**Exact configuration still needed** (placeholders in `server/.env.example`; real values only in `server/.env` or the host's secret store):

| Setting | Value needed from the approver |
| --- | --- |
| `PASSWORD_RESET_DELIVERY=smtp` | enables SMTP |
| `SMTP_HOST`, `SMTP_PORT` | the provider's SMTP endpoint (as documented by the provider — not chosen here) |
| `SMTP_SECURE` | `true` for implicit TLS, `false` for STARTTLS (then `SMTP_REQUIRE_TLS` stays `true`) |
| `SMTP_USER`, `SMTP_PASS` | the SMTP account (both, or neither for an IP-authenticated relay) |
| `SMTP_FROM` | an address the account may send as, e.g. `"Aesthetic Clinic Hub <no-reply@<domain>>"` |
| `SMTP_TIMEOUT_MS` | optional (default 10000) |
| `APP_URL` | the public **https** frontend address |
| DNS for the sending domain | SPF, DKIM and DMARC records as the provider specifies |

**Live verification procedure** (once the above exists): `npm run smtp:check:api` (connect + login,
no message) → `npm run smtp:check:api -- --to=<your own address>` (one test message; prints
ACCEPTED/REJECTED and the message id) → a real reset in the app → check the inbox and spam folder,
and the API log for "accepted by the SMTP server".

**Automated tests (no real e-mail):** `server/test/smtp.test.js` against `server/test/smtp-server.js`
(a local SMTP server: real SMTP conversation, AUTH PLAIN login, message content, rejected recipient,
unreachable server, TLS required but not offered, log scan for token/link/password/address) and
`e2e/smtp-reset.test.js` (browser → API → SMTP → link → new password).

Other messages: appointment confirmations and reminders remain **in-app notifications** (no e-mail
workflow is defined or approved); SMTP is not used for SMS or WhatsApp; sign-up has no verification
code with the API.

---

## 6. Security readiness

### 6.1 Controls

| Area | Status | Evidence / remaining |
| --- | --- | --- |
| Password hashing (SEC-2) | **Argon2id** (Node built-in, 64 MiB/t=3/p=4, PHC); legacy scrypt hashes verify and are upgraded at sign-in without ending sessions | `password.test.js`, `security.test.js`, `api.test.js` |
| Sessions (FR-2, SEC-5) | **Server-side records** + signed HttpOnly cookie. Ends after **60 days without qualifying activity** (approved), at the absolute end (12 h / 90 days with "Remember me" — J2), on logout (server-side), password change (other devices), password reset (all devices), suspension. Background requests never extend a session | `session.test.js` (14 tests, controlled clock), `readiness.test.js`, e2e background-header test |
| Session cookie | HttpOnly, SameSite=Lax, Secure in production, `Path=/`; holds no personal data | `readiness.test.js` |
| Demo accounts | `isDemo` accounts refused on production (sign-in, existing sessions, reset links); production bundle has no demo credentials | `readiness.test.js`, `test/build-env.test.js` |
| Authorization (SEC-1, SEC-6, IDOR) | 55 session routes → 401 without a valid session; 14 admin routes → 403 for other roles; 34 cross-tenant attempts refused with no data change | `authorization.test.js` |
| Password reset | hashed single-use token in the URL fragment, 30 min, generic answers, never logged; SMTP failures leave no usable token | `account.test.js`, `smtp.test.js`, e2e |
| SMTP | TLS certificates always verified; STARTTLS required unless implicit TLS (production cannot disable); credentials only from the environment, never logged or returned | `config.test.js`, `smtp.test.js` |
| Payments | mocked: preference only; no paid status, payment fields or routes; client-sent payment data dropped | `payments.test.js` |
| HTTPS (SEC-3) | **Blocked** — no deployment. HSTS sent; production refuses insecure cookies, placeholder secrets and an http `APP_URL` with SMTP | readiness + config tests; checklist §8.1 |
| CORS / CSRF | credentials only for `CLIENT_ORIGINS`; cross-origin writes → 403; SameSite=Lax | api tests |
| XSS / injection | zod validation (unknown fields dropped), escaped search, React escaping, CSP on the API; no `dangerouslySetInnerHTML` | api tests; code inspection |
| Rate limiting | per client IP (`TRUST_PROXY`-aware); **shared across instances** with `RATE_LIMIT_STORE=mongodb` (production default) | `ratelimit.test.js` (2 instances share a budget, window reset, 429 + Retry-After, forged XFF ignored, exact counting under concurrency) |
| Logs | JSON with request ids; no passwords, cookies, session tokens, reset tokens/links, SMTP credentials or recipient addresses | readiness, tracing, account, smtp tests |
| Secrets | `server/.env` git-ignored, mode 600, never printed; build refuses secret-like `VITE_` names | config + build-env tests; repository scan |
| Regulatory / marketing claims | platform-wide MOH/PDPL/SFDA/NCA/"256-bit"/"24/7"/SLA claims removed or qualified, including the "licensed by the Saudi Ministry of Health" text generated for new clinics; legal pages marked draft. Not legal certification | `e2e/mock-mode.test.js`, `onboarding.test.js`; decision register K |
| File uploads | none (licence documents are not uploaded — decision N) | code inspection |

### 6.2 Dependency audit (`npm audit`, Phase 7)

| Package | Result | Notes |
| --- | --- | --- |
| `server/` | 0 | `nodemailer` 10.0.16 added (1 package, no dependencies, MIT-0) |
| `perf/` | 0 | `puppeteer-core` 25.12.0 (test tooling) |
| `e2e/` | 0 | `puppeteer-core` 25.12.0, `axe-core` 4.13.0 (test tooling) |
| root | 7 (5 high, 2 moderate) — **accepted, documented** | **New in Phase 7:** Vite 7.3.6 had five dev-server advisories (launch-editor command handling on Windows, `server.fs.allow` bypass, cross-origin script via middleware) → **upgraded to 7.3.7** (patch release, 6 Oct 2026); lint, build tests and the browser suite pass. Remaining: the **Tailwind CSS 3 build toolchain** (`braces`, `micromatch`, `chokidar`, `fast-glob`, `postcss-selector-parser`, `postcss-nested`) — build-time only, never in the bundle, input is our own source. `braces` has no patched release and Tailwind 3.4.19 is the last 3.x; the only fix is Tailwind 4 (`npm audit fix --force`, breaking — not run). |

**Tailwind 4 migration — impact analysis (not performed):** v4 replaces `tailwind.config.js` with
CSS-first configuration (`@theme`), changes the PostCSS plugin (`@tailwindcss/postcss`) and some
utility names/defaults (e.g. ring and border defaults, `shadow`/`blur` scales), and drops
`theme()`-in-CSS patterns this project uses (`src/index.css` focus ring). The Stitch design tokens
(~150 custom colours, type scale, spacing) would need porting. Risk: visual regressions across 36
pages. Plan: a separate task with the automated tool (`npx @tailwindcss/upgrade`), then the
layout/accessibility browser suite and a visual comparison of every page at three widths.

### 6.3 Repository secret scan

No `.env` value is printed or copied anywhere. The development `JWT_SECRET` occurs nowhere outside
`server/.env` (mode 600; checked by value); test SMTP credentials are obvious test strings; the
production bundle contains no server setting or demo credential (`test/build-env.test.js`).

---

## 7. Reliability and recovery

### 7.1 Health and lifecycle (tested)
- `GET /api/health` (liveness) and `GET /api/health/db` (readiness, 503 when MongoDB is unreachable).
- Start-up refuses invalid configuration, an unreachable database and Node < 24.7; it logs the reset-delivery channel, the rate-limit store and the inactivity timeout, and checks the SMTP server in the background.
- `SIGTERM`/`SIGINT`: stops accepting connections, lets password-reset e-mails in flight finish (≤ 8 s), closes MongoDB, exits 0 — `readiness.test.js`.
- **Data persists across restarts** — a real server process registers a patient and saves a clinic, is stopped, restarted: sign-in, the saved clinic and the old session still work (`readiness.test.js`).
- Database outage: **503 `DATABASE_UNAVAILABLE`**, automatic reconnect; the rate limiter fails closed (503), never "allowed".
- API outage seen from the browser: error/retry states, never demo data (`e2e/api-mode.test.js`).

### 7.2 Logs
JSON lines with request ids. Persistence, retention and alerting are the host's job (§8.3).

### 7.3 Data safety and schema changes
- Each booking change is one committed write; the slot lock is derived data audited by `db:verify`.
- Phase 7 schema change: **two new collections** — `sessions` (indexes `userId`, TTL `expiresAt`) and `ratelimitcounters` (TTL `expiresAt`) — and one optional field `User.isDemo` (Phase 6). **No data migration**: `npm run db:setup` creates them (never drops); verified on the recovered development database (14 → 16 collections, 49 → 54 indexes, consistent).
- Destructive commands are guarded: `seed --reset` needs `--confirm=<database>` and refuses production; `admin:create` needs `--confirm=<database>` and refuses an existing e-mail; tests use only `*_test` databases on this machine; browser tests only a local `*_e2e_test` database; the load test refuses non-local and production targets. No database other than disposable `*_test` copies was reset or dropped in Phase 7.
- Temporary folders are not storage — see the incident in §2.2.

### 7.4 Backup and restore

**Drill executed locally in Phase 7** (22 Oct 2026; MongoDB Database Tools 100.12.2, SHA-256 checked
against MongoDB's release manifest). Source: the recovered development database (§2.2), already
upgraded to the Phase 7 schema, read only. Target: a **new** database on a different server.

```bash
mongodump   --uri="mongodb://127.0.0.1:27018/aesthetic_clinic_hub" --gzip --archive=backup.archive.gz
# Restore into a NEW database — never `--drop` onto a live one:
mongorestore --uri="mongodb://127.0.0.1:27017" --gzip --archive=backup.archive.gz \
  --nsFrom='aesthetic_clinic_hub.*' --nsTo='aesthetic_clinic_hub_restore_drill_test.*'
MONGODB_URI=mongodb://127.0.0.1:27017/aesthetic_clinic_hub_restore_drill_test npm --prefix server run db:verify
```

| Step | Result |
| --- | --- |
| Backup | 0.08 s, 40 KB compressed archive, 16 collections |
| Restore | 1.6 s, **253 documents, 0 failed**, all 54 indexes (incl. the TTL indexes of `sessions` and `ratelimitcounters`) |
| Comparison (document counts, index counts, `dbHash` per collection) | **identical for all 16 collections** |
| `db:verify` on the restored copy | consistent (references, slot reservations, indexes, migrations) |
| Restoring the same archive again onto the populated copy | 0 restored, 253 refused as duplicates; data unchanged — without `--drop`, a restore never replaces existing documents (it would still **add** missing ones, hence: only into a new database) |
| Clean-up | drill database dropped, archive deleted; the source was only read |

Scale: a development-sized database on one machine. Not verified: a production-sized restore time,
Atlas/cloud backups, point-in-time recovery, encrypted off-site copies.

**Unresolved (decision G — no policy exists, none was invented):** backup frequency, retention
period, RPO, RTO, restore-drill interval, and who performs restores.

**Production procedure (to adopt once decided):** Atlas cloud backups (point-in-time if the RPO
needs it) restored into a **new** cluster/database, verified with `db:verify`, then `MONGODB_URI`
switched; or, self-hosted, a replica set with scheduled `mongodump --gzip --archive` or volume
snapshots, encrypted and copied off the host. Every release: `db:setup`, keeping the previous backup
until `db:verify` passes.

### 7.5 Availability and maintenance (AVL-1, AVL-2)
Blocked by the absence of a deployment: external uptime monitoring of `/api/health/db`, at least two
API instances for zero-downtime deploys (now possible — sessions and rate limits are shared, §8.4),
and a maintenance-notice mechanism (not implemented; decision G).

---

## 8. Deployment readiness (nothing deployed, purchased or configured)

### 8.1 HTTPS and security headers — checklist (not executed)

1. Certificate for the production domain (ACME or the host's managed TLS).
2. TLS at the reverse proxy/platform; every `http://` request redirected to `https://` (301).
3. One https origin for the frontend and `/api` (+ `/media`); `APP_URL` and `CLIENT_ORIGINS` on https; `COOKIE_SECURE` unset (true in production); `TRUST_PROXY` = number of proxies.
4. HSTS on both the API (already `max-age=31536000; includeSubDomains`) and the static host; `preload` only once the whole domain is HTTPS-only.
5. Static-host headers: CSP, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `frame-ancestors 'self'`.
6. **Verify on the deployed site:** TLS scan, the redirect, HSTS on both hosts, `Set-Cookie` flags after a real sign-in, a header scan, `/api/health/db`. Only then is SEC-3 verified.

### 8.2 Persistent database and recovery — checklist

| Item | Requirement |
| --- | --- |
| Hosting | MongoDB Atlas (or a self-hosted **replica set**) in the deployment region — never a single standalone server, and never a temporary folder (see §7.3) |
| Credentials | a dedicated database user with read/write on the application database only (no cluster admin); a separate read-only user for reporting; secrets in the host's secret store |
| Network | IP allow-list / private networking to the API hosts only |
| TLS | `mongodb+srv://` (TLS) for Atlas; TLS required on self-hosted |
| Backups | automated (Atlas cloud backups or scheduled `mongodump --gzip --archive` / snapshots), encrypted, stored off-host |
| Retention, RPO, RTO, drill interval | **undefined — decision G** (no values invented) |
| Restores | always into a **new** database or cluster (`--nsFrom/--nsTo`), `npm run db:verify` before switching `MONGODB_URI` |
| Schema changes | `npm run db:setup` on every release (creates collections/indexes, never drops; applies migrations once) |
| Monitoring | alert on failed backups and on restore-drill failures |

### 8.3 Monitoring and alerting — requirements (no monitoring service exists yet)

| Signal | Source today | Alert on (thresholds to agree — decision G) |
| --- | --- | --- |
| API availability | `GET /api/health` (liveness), `/api/health/db` (readiness) | external check failing |
| Database connectivity | `/api/health/db` 503; log `database unavailable` | any occurrence |
| Error rate | JSON logs `"level":"error"`, HTTP 5xx | rate above agreed budget |
| Request latency | access log `ms` field | p95 above PER targets |
| Booking failures | access log `POST /api/appointments` status ≠ 201/200/409 | spikes |
| Authentication failures | 401/429 on `/api/auth/*` | spikes (credential stuffing) |
| SMTP failures | `password reset email not sent` / `rejected by the SMTP server` | any occurrence; SMTP start-up check failed |
| Backups | backup job / Atlas | missed or failed backup |
| Resources | host metrics (CPU, memory, disk, connections) | sustained high use |

Requires a log collector and an alerting/uptime service chosen by the operator; **monitoring is not
in place** and is not claimed.

### 8.4 Multi-instance readiness

Sessions (MongoDB records) and rate-limit counters (`RATE_LIMIT_STORE=mongodb`, the production
default) are shared by every API instance — verified by tests with two instances. In-process state
that remains: password-reset e-mails in flight (finished on graceful shutdown) and the memory store if
it is selected explicitly. Not tested: an actual multi-instance deployment behind a load balancer.

### 8.5 Configuration review

| Item | Ready? | Notes |
| --- | --- | --- |
| Persistent MongoDB / Atlas | ✘ | §8.2 |
| Backups | ✘ / ✔ | restore procedure verified locally (§7.4); production backups, retention, RPO/RTO missing (decision G) |
| HTTPS + secure cookies | ✘ / ✔ | TLS needed at the host; the API enforces Secure cookies and HSTS in production |
| Frontend production build | ✔ | `VITE_USE_MOCK_API=false VITE_API_BASE_URL=/api npm run build`; anything else refused |
| Node.js | ✔ | 24.7+ (start-up check) |
| SMTP | ✘ / ✔ | implemented and tested locally; provider, credentials, domain DNS and a live test missing |
| Sessions | ✔ | 60-day inactivity, absolute end, server-side revocation; J2 to confirm |
| Rate limiting across instances | ✔ (tested locally) | MongoDB store; untested on a real multi-instance deployment |
| Logs / monitoring | ✘ | §8.3 |
| Environment validation | ✔ | refuses unsafe production values; never prints secrets |
| Seed/demo data | ✔ guarded | the seed refuses production; production refuses demo accounts; `db:verify` reports demo accounts |
| Real-data onboarding | ⚠ | workflow tested end to end; gaps: practitioner checks (M), document storage (N), clinic map location (O); `npm run admin:create` bootstraps the first administrator |
| Media files | ⚠ | seeded images served from the frontend folder; production needs object storage + CDN |

---

## 9. Production blockers (most severe first)

1. **No production database with backups** (and no agreed retention, RPO, RTO) — §8.2. *(REL-2, decision G)*
2. **No HTTPS deployment** — §8.1. *(SEC-3)*
3. **SMTP provider not configured** — implementation tested locally; account, credentials, sending domain (SPF/DKIM/DMARC), https `APP_URL` and a live test missing. Until then reset answers 503. *(decision D)*
4. **Legal texts are drafts** and a few business claims need confirmation. *(decision K)*
5. **"Instant confirmation" wording** contradicts the Pending workflow; six "24 hours" cancellation texts. *(decisions A, C)*
6. **Real-data gaps:** practitioners go live without a credential check (M); licence documents are not uploaded (N); new clinics get a default map location (O).
7. **Monitoring and alerting** — none configured — §8.3. *(REL-1, REL-3, AVL-1)*
8. **Mobile page speed** — Slow 4G LCP 3.1–4.8 s against 3 s. *(PER-1, decision G)*
9. **No staging load test** on production-equivalent infrastructure and data. *(PER-2/3/4)*
10. **Absolute session lifetime (J2)** — 90 days set as the default to let the approved 60-day rule apply; confirm.
11. **Open business rules** — response deadline. *(decision B)*
12. **Build-tool advisories** (Tailwind 3, build-time only) — plan the Tailwind 4 migration; a security scan of the deployed site.

Resolved in Phase 7: session inactivity timeout (now 60 days, enforced server-side, revocable
sessions); SMTP delivery implemented; multi-instance rate limiting; platform-wide compliance claims;
Vite dev-server advisories; first-administrator bootstrap. Resolved in Phase 6: production build
safety, false delivery claims, logged reset links, SEC-2, demo credentials on production, WCAG
contrast.

---

## 10. Reproduce the checks

```bash
# prerequisites: Node 24.7+, MongoDB on localhost (server/README.md), server/.env configured
npm install && npm run install:api && npm run e2e:install && npm run perf:install
npm run lint
npm run test:web                                  # 9 tests, incl. real production/demo builds
npm run build                                     # must FAIL: refuses mock/unset configuration
VITE_USE_MOCK_API=false VITE_API_BASE_URL=/api npm run build   # production build
npm run build:demo                                # offline demo build (mock data on purpose)
npm run test:api                                  # 174 tests, isolated *_test database
npm run db:setup:api && npm run db:verify:api     # 16 collections, 54 indexes
npm run routes:api                                # route inventory (82 routes)
npm run test:e2e                                  # 23 browser tests (Chrome + local MongoDB)
npm run smtp:check:api                            # SMTP settings (connect + login only)
npm run smtp:check:api -- --to=you@your-domain    # one live test message to your own address
for d in . server perf e2e; do (cd $d && npm audit); done
# load test (§4.1), page load (§4.2), backup drill (§7.4): commands in those sections.
```

On Windows use PowerShell with `$env:NAME="value"` (e.g. `$env:VITE_USE_MOCK_API="false";
$env:VITE_API_BASE_URL="/api"; npm run build`) and set `CHROME_PATH` if Chrome is elsewhere. Run
long measurements on mains power so the machine does not sleep.
