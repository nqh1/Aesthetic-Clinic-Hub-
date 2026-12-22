# Production readiness

Aesthetic Clinic Hub · Phase 5 audit. Companion documents:
[`supervisor-decisions.md`](supervisor-decisions.md) (decisions awaiting approval) and
[`backend-mapping.md`](backend-mapping.md) (implementation and GP1 status).

## 1. Verdict

**Not production-ready.** The application logic is complete and well tested, but there is no
production infrastructure yet (persistent MongoDB with backups, HTTPS, log collection), no
password-reset delivery provider, several UI texts promise messages or behaviour the system does not
have, and four GP1 targets lack an agreed definition. §9 lists the blockers in order of severity.

Audit environment: macOS 26.6 (Apple M4, 10 cores, 16 GB), Node 24.18.0, MongoDB 8.0.16 standalone
running locally from a temporary binary (no permanent MongoDB is installed on this machine), Google
Chrome 155. Everything below was **executed** here unless marked otherwise; local results are
indicative, not a substitute for staging measurements.

---

## 2. Checks executed in Phase 5

| Check | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | pass |
| Frontend build | `npm run build` | pass |
| API and database tests (existing) | `npm run test:api` | 110/110 before changes |
| Readiness tests (new, `server/test/readiness.test.js`) | `npm run test:api` | 8/8 — total **118/118** |
| Database setup and verification | `npm run db:setup:api`, `npm run db:verify:api` | consistent (14 collections, 49 indexes) |
| Load test, 500 concurrent users | `npm run perf:load -- …` (§4.1) | 0 errors; search p95 6 ms; booking p95 12 ms |
| Database integrity after the load test | `db:verify` on the load-test database | consistent (305 appointments, no overlaps) |
| Page load, production build | `npm run perf:pages -- …` (§4.2) | desktop Fast 4G: LCP 1.2–2.8 s ✔ · mobile Slow 4G: LCP 4.4–9.1 s ✘ |
| Backup and restore drill | `mongodump` / `mongorestore` 100.12.2 (§7.4) | restored copy verified; identical content hashes for all 14 collections |

---

## 3. Requirement classification

Legend: **Verified** = by an executed test · **Partial** = executed, but locally / for part of the
requirement · **Not tested** · **Blocked** = needs infrastructure, configuration or a decision.

### 3.1 Non-functional requirements

| GP1 | Classification | Evidence / what is missing |
| --- | --- | --- |
| PER-1 pages ≤ 3 s | **Partial** | Production build: LCP ≤ 2.8 s on every measured page with Fast 4G desktop; 4.4–9.1 s with Slow 4G + 4× CPU (fails). "Standard connection" undefined (decision G). |
| PER-2 confirmation ≤ 2 s | **Partial** | Booking p95 12 ms, max 24 ms under 500 concurrent users — local machine, loopback network, small dataset. |
| PER-3 500 concurrent users | **Partial** | 500 concurrent virtual users for 2 min, 26,902 requests, 0 errors — single local process; not on production-equivalent hardware or data volume. |
| PER-4 search ≤ 2 s | **Partial** | Search p95 6 ms (filtered search incl. availability 6 ms) under the same load — same caveats. |
| PER-5 payment ≤ 5 s | **Out of scope** | No payments (decision H). |
| SEC-1 restricted access · SEC-6 roles | **Verified** | ownership/role tests (booking, domains, account suites). |
| SEC-2 hashed passwords | **Verified** | scrypt with per-hash salt (`security.test.js`). |
| SEC-3 HTTPS | **Blocked** | No HTTPS deployment. Verified in production mode: `Secure; HttpOnly; SameSite=Lax` cookies, HSTS header, production refuses insecure cookies (`readiness.test.js`). TLS termination itself untested. |
| SEC-4 injection / XSS / CSRF | **Verified** (API) | validation, escaped search, Origin guard, helmet headers. The static frontend host's own headers (CSP) are a deployment item. |
| SEC-5 session expiry | **Verified** (fixed lifetime) | expired tokens rejected and cleared (`readiness.test.js`); 12 h / 30 days. No inactivity-based timeout. |
| REL-1 minimal downtime | **Partial** | graceful SIGTERM shutdown, health/readiness endpoints, fail-fast startup tested; no deployment, monitoring or redundancy. |
| REL-2 no loss of confirmed appointments | **Partial** | restore drill passed locally; no production backup schedule; RPO/RTO undefined (decision G). |
| REL-3 error logging | **Verified** | structured JSON logs with request ids; unexpected errors logged with stack (`tracing.test.js`). Persistence depends on the host. |
| REL-4 data consistency | **Verified** | slot lock, compare-and-set updates, `db:verify` audit, load-test integrity check. |
| USE-1 / USE-2 / USE-4 | **Verified** | browser E2E and route sweeps at 4 widths (Phase 3/4). |
| USE-3 / USE-5 | **Not tested** | needs user testing. |
| SCL-1 / SCL-2 | **Partial** | modular domains; districts are Riyadh-only data. |
| MTN-1 / MTN-2 / MTN-3 | **Verified** | layered architecture, lint clean, request ids (`tracing.test.js`). |
| AVL-1 24/7 | **Blocked** | no deployment / uptime monitoring. |
| AVL-2 maintenance notices | **Not implemented** | no broadcast feature (decision G). |

### 3.2 Functional requirements

All GP1 functional requirements in scope are implemented and covered by executed tests (see
[`backend-mapping.md` §7.1](backend-mapping.md#71-functional-requirements)), with two exceptions:
password reset works but **delivery is blocked** in production (decision D), and FR-6's response
deadline is **undefined** (decision B). FR-7 payments is out of scope (decision H).

---

## 4. Performance

### 4.1 API load test (PER-2, PER-3, PER-4)

`perf/load-test.js` (Node built-ins only). Each virtual user browses with a 1–3 s pause between
requests: clinic search, filtered search (keyword + availability), a clinic profile, availability
for a listing and date, the treatment catalog, the discovery assistant. 10 % of users also sign in
and make up to five bookings. `--client-ips` gives each user its own `X-Forwarded-For` address so
the production rate limits apply per user, as behind a real reverse proxy (`TRUST_PROXY=1`).
Safety: only localhost unless `--allow-remote`; never an API reporting `production` except a local
production-mode process with `--local-production-mode`.

Setup used:

```bash
MONGODB_URI=mongodb://127.0.0.1:27017/aesthetic_clinic_hub_loadtest npm --prefix server run seed -- --reset
# API with production settings (secure cookies, production rate limits, access logs) on port 5050:
cd server && NODE_ENV=production MONGODB_URI=mongodb://127.0.0.1:27017/aesthetic_clinic_hub_loadtest \
  PORT=5050 TRUST_PROXY=1 LOG_REQUESTS=true node --env-file=.env src/server.js
# in another terminal, from the repository root:
npm run perf:load -- --base=http://localhost:5050 --users=500 --duration=120 --ramp=30 --think=2000 \
  --bookers=0.1 --client-ips --local-production-mode --out=load-500.json
```

Result (clean run, fresh database and API process):

| Endpoint | Requests | Errors | p50 | p95 | p99 | Max |
| --- | --- | --- | --- | --- | --- | --- |
| search | 4,597 | 0 | 4 ms | 6 ms | 8 ms | 64 ms |
| search (filtered, incl. availability) | 4,499 | 0 | 4 ms | 6 ms | 9 ms | 61 ms |
| clinic profile | 4,417 | 0 | 4 ms | 6 ms | 9 ms | 49 ms |
| availability | 4,656 | 0 | 3 ms | 4 ms | 6 ms | 50 ms |
| treatments | 4,253 | 0 | 3 ms | 4 ms | 6 ms | 57 ms |
| recommendation | 4,180 | 0 | 3 ms | 5 ms | 6 ms | 66 ms |
| sign-in | 50 | 0 | 128 ms | 131 ms | 138 ms | 138 ms |
| booking | 250 (all 201) | 0 | 8 ms | 12 ms | 16 ms | 24 ms |

26,902 requests in 123 s (219 req/s), peak 500 concurrent users, 0 errors; no API error lines;
`db:verify` afterwards: consistent. Two earlier runs are recorded honestly: the first had 1.17 %
errors caused by the **test** workload (booking users submitting ~60 bookings in two minutes were
correctly stopped by the per-client booking limit; one seeded patient account is suspended), the
second reused client addresses while the limiter's 10-minute window was still open.

**Caveats (why this is "Partial"):** one Node process on a fast laptop, loopback network, 8 clinics
and ~300 appointments. Search and "next available" work grows with the number of clinics, doctors
and bookings. **Remaining:** run the same scenario for 10 minutes on staging hardware equal to
production, with a production-sized dataset, across the real network, and agree the acceptance
criteria (decision G).

### 4.2 Page load (PER-1)

`perf/page-load.js` drives Chrome against a **production build** served by `vite preview` (gzip on),
with the API behind its proxy, a fresh browser profile per run (cold cache), three runs per page,
medians reported. Profiles: *desktop-fast-4g* (≈ 8.1 Mbps down, 165 ms RTT, no CPU slowdown) and
*mobile-slow-4g* (≈ 1.44 Mbps down, 563 ms RTT, 4× CPU slowdown).

```bash
npm run perf:install                                   # once (puppeteer-core in perf/ only)
VITE_USE_MOCK_API=false npx vite build --outDir /tmp/dist-api --emptyOutDir
API_PROXY_TARGET=http://localhost:5050 npx vite preview --outDir /tmp/dist-api --port 4173
npm run perf:pages -- --base=http://localhost:4173 --runs=3 --out=page-load.json
```

| Page | Desktop Fast 4G — LCP / load / data ready | Mobile Slow 4G — LCP / load / data ready |
| --- | --- | --- |
| Home | 2.10 s / 0.60 s / 3.9 s | **9.08 s** / 2.52 s / 10.8 s |
| Clinic search | 1.69 s / 0.59 s / 4.0 s | **6.18 s** / 2.52 s / 13.4 s |
| Clinic profile | 2.82 s / 0.60 s / 4.0 s | **7.40 s** / 2.51 s / 13.2 s |
| Treatments | 1.16 s / 0.60 s / 3.0 s | **4.38 s** / 2.52 s / 9.6 s |
| Treatment comparison | 1.37 s / 0.60 s / 3.0 s | **5.05 s** / 2.52 s / 9.6 s |
| Booking: date & time | 1.53 s / 0.60 s / 2.6 s | **5.28 s** / 2.51 s / 7.0 s |
| Sign in | 1.50 s / 0.60 s / 2.0 s | **5.83 s** / 2.52 s / 6.5 s |

("data ready" = network idle, i.e. API data and images loaded, including a 0.5 s idle margin.)

**Diagnosis.** Each page downloads ~240 KB of gzipped JavaScript (≈ 820 KB before compression:
`react` 311 KB, app 215 KB, `motion` 124 KB, `forms` 91 KB) plus large JPEGs: the hero image
153 KB, clinic covers 124–219 KB each, the Riyadh map 379 KB on clinic profiles. API JSON is not
compressed (≈ 9–21 KB per call). On Slow 4G the images alone take several seconds.

**Remediation options (asset/delivery changes, no design change — need approval to implement):**
responsive images (`srcset`/`sizes`, WebP/AVIF, mobile-sized covers, a lighter map), lazy-loading
below-the-fold images and preloading the LCP image, deferring the animation library on first
paint, HTTP compression for API responses at the proxy, long-lived caching for hashed assets and
`/media` through a CDN. Then re-measure with the agreed PER-1 profile.

---

## 5. Password-reset e-mail integration plan

**Status:** no provider exists in the repository. The reset logic is complete; delivery is
`log` (development) or `disabled` (production default → 503). Decision D chooses the provider.

**Properties to keep (all covered by tests today):** 32-byte random token; only `SHA-256(token)`
stored; 30-minute expiry; single use enforced by one atomic update; identical response for every
address; one link per account per minute; every session ends after a reset; production refuses log
delivery.

**Interface** (`server/src/services/delivery.service.js`, the only place to change):

```js
// Resolves when the provider ACCEPTED the message; rejects with DeliveryError otherwise.
deliverPasswordReset(config, { user, link, expiresAt }) → Promise<{ channel: 'email', messageId }>
```

**Configuration (names proposed; not read by the server until implemented):**

| Variable | Purpose |
| --- | --- |
| `PASSWORD_RESET_DELIVERY=email` | enables the provider (startup fails if any setting below is missing) |
| `MAIL_FROM` | sender, e.g. `"Aesthetic Clinic Hub <no-reply@<approved-domain>>"` |
| `SMTP_URL` *or* provider API settings (`MAIL_API_URL`, `MAIL_API_KEY`) | depends on the approved provider |
| `MAIL_TIMEOUT_MS` | upper bound per send (e.g. 5000) |
| `APP_URL` | the public HTTPS frontend address used in links (exists) |

Credentials only in `server/.env` or the host's secret store; placeholders only in `.env.example`.
The sending domain needs SPF, DKIM and DMARC records.

**Behaviour**
1. Store the token hash, then send with a timeout.
2. Provider accepted → log `{ msg: 'password reset sent', userId, messageId }` — never the link,
   token, address or e-mail body.
3. Provider failed or timed out → log `{ msg: 'password reset delivery failed', userId, error }`
   (no token), clear the stored token, and still return the **same** response as for any address
   (a different response would reveal that the account exists). Alerting on these log lines is
   required, because the person will not receive the e-mail.
4. Links: put the token in the URL **fragment** (`/reset-password#token=…`) so it never reaches web
   server access logs or `Referer` headers, and read it in `ResetPasswordPage` (today it is a query
   parameter: `src/pages/auth/ResetPasswordPage.jsx:24`). The static host should send
   `Referrer-Policy: no-referrer` on that page. *Frontend change — needs approval.*
5. Development: decision F (dev outbox, or a local SMTP sink once SMTP exists).

**Tests to add with the integration:** configuration validation (missing settings refuse startup;
production refuses `log`); adapter test with a fake transport (recipient, subject, link format,
expiry text); failure and timeout paths return the generic response and clear the token; logs
contain no token/link/address (extend `readiness.test.js`); fragment-based link accepted by the
reset page (browser test); one manual end-to-end send through the provider's sandbox.

---

## 6. Security readiness

| Area | Status | Evidence / remaining |
| --- | --- | --- |
| Session cookie | HttpOnly, SameSite=Lax, Secure in production, `Path=/` | `readiness.test.js` (production mode) |
| Session lifetime and revocation | 12 h / 30 days; expired or tampered tokens rejected; suspension, password change and reset end sessions | api, account, readiness tests |
| HTTPS | **Blocked** — no deployment. HSTS sent (`max-age` 1 year, includeSubDomains); production refuses insecure cookies and placeholder secrets | readiness tests. Remaining: TLS at the proxy/host, HTTP→HTTPS redirect, `APP_URL`/`CLIENT_ORIGINS` on https, SSL Labs-style scan |
| CORS / CSRF | credentials only for `CLIENT_ORIGINS`; state-changing requests from other origins → 403 | api tests |
| Security headers (API) | nosniff, frame-ancestors, referrer-policy no-referrer, CSP, no `X-Powered-By` | api + readiness tests. Remaining: equivalent headers on the **static frontend host** |
| Rate limiting | per IP, in memory: 20 / 15 min for sign-in, registration, password reset and change; 30 / 10 min for bookings | security + readiness tests (incl. `TRUST_PROXY` honouring the proxy and ignoring forged `X-Forwarded-For` when 0). Limitations: per process (resets on restart, not shared across instances). Multi-instance: a MongoDB-backed counter (TTL index) behind the same middleware |
| Logs | JSON lines with request ids; no passwords, cookies, session tokens or query strings | readiness + tracing tests. Exception: development reset delivery writes the reset link (decision F) |
| Secrets | `server/.env` git-ignored, `600`; production validates the config without printing values | config tests |
| Dependency audit | **Not tested** in this phase | run `npm audit` (root and `server/`) in CI |
| Frontend build mode | **Risk:** `npm run build` defaults to **mock mode** (in-browser demo data and demo sign-in buttons) unless `VITE_USE_MOCK_API=false` is set at build time | blocker #2 in §9 |

---

## 7. Reliability and recovery

### 7.1 Health and lifecycle (tested)
- `GET /api/health` (liveness, includes database state) and `GET /api/health/db` (readiness, 503
  when MongoDB is unreachable) — `api.test.js`.
- Startup refuses invalid configuration and an unreachable database (exit 1, clear message) —
  `config.test.js`.
- `SIGTERM`/`SIGINT`: stops accepting connections, closes MongoDB, exits 0 (forced exit after 10 s)
  — `readiness.test.js` measured < 5 s.
- Database outage while running: requests answer **503 `DATABASE_UNAVAILABLE`** immediately (no
  command buffering), the driver reconnects automatically — `database.test.js`.

### 7.2 Logs
JSON lines on stdout/stderr. **Persistence is the host's job:** a process manager or container
runtime must capture them, ship them to central storage with retention, and alert on
`"level":"error"`, `database unavailable` and (once e-mail exists) `delivery failed`.

### 7.3 Data safety
Each booking change is one committed write; the slot lock is derived data that `db:verify` audits and
`db:verify -- --repair-reservations` rebuilds. Without backups, a lost database loses everything.

### 7.4 Backup and restore

**Drill executed locally** (MongoDB Database Tools 100.12.2, checksum verified):

```bash
mongodump   --uri="mongodb://127.0.0.1:27017/aesthetic_clinic_hub" --gzip --archive=backup.archive.gz
mongorestore --uri="mongodb://127.0.0.1:27017" --gzip --archive=backup.archive.gz \
  --nsFrom='aesthetic_clinic_hub.*' --nsTo='aesthetic_clinic_hub_restore_drill.*'
MONGODB_URI=mongodb://127.0.0.1:27017/aesthetic_clinic_hub_restore_drill npm --prefix server run db:verify
```

Backup 0.03 s (40 KB archive), restore 1.8 s, `db:verify` on the copy consistent, `dbHash` equal for
all 14 collections, all 49 indexes restored, drill database dropped afterwards. (Development data
only — production volume will take longer.)

**Production procedure (to adopt):**
- *Atlas:* enable cloud backups (continuous / point-in-time if the RPO needs it); restore into a
  **new** cluster or database, run `npm run db:verify` against it, then switch `MONGODB_URI`.
- *Self-hosted:* a replica set (not a single standalone server); scheduled `mongodump --gzip
  --archive` (or volume snapshots) copied off the host and encrypted; retention per policy.
- Every release: run `db:setup` (idempotent), keep the previous backup until `db:verify` passes.
- Restore drill at a fixed interval, recorded (time taken vs RTO).

**Proposed acceptance criteria (decision G):** backups at the agreed RPO; a documented restore
completes within the RTO; the restored database passes `db:verify` and identical counts.

### 7.5 Availability and maintenance (AVL-1, AVL-2)
Blocked by the absence of a deployment. Needed: external uptime monitoring of `/api/health/db`,
at least two API instances behind a load balancer for zero-downtime deploys (then a shared rate-limit
store), and an agreed maintenance-notice mechanism (decision G).

---

## 8. Deployment configuration review

| Item | Ready? | Notes |
| --- | --- | --- |
| Persistent MongoDB / Atlas | ✘ | none provisioned; Atlas recommended (backups, replica set). `db:setup` + `db:verify` work against any URI. |
| HTTPS + secure cookies | ✘ / ✔ | needs TLS at the host; the API enforces Secure cookies and sends HSTS in production. |
| Frontend production build | ✘ | must be built with `VITE_USE_MOCK_API=false` and served with SPA fallback, compression, long cache for `/assets`, security headers. |
| API proxying | ✔ | Vite proxy in development; in production put the API and the frontend under one site (e.g. `/api` routed to Node) so the cookie stays first-party and SameSite=Lax works; set `TRUST_PROXY`. |
| Password-reset delivery | ✘ | provider not chosen (decision D); production answers 503 meanwhile. |
| Logs | ✘ | stdout JSON ready; collection/retention/alerting not set up. |
| Rate limiting across instances | ✘ (single instance ✔) | in-memory per process. |
| Environment validation | ✔ | zod validation at startup; refuses unsafe production values; never prints secrets. |
| Setup / migration / backup docs | ✔ | `server/README.md` (setup, `db:*` commands), §7.4 here. |
| Media files | ⚠ | seeded images served from the frontend asset folder via `/media`; uploads not implemented; production should use object storage/CDN. |

---

## 9. Production blockers (most severe first)

1. **No production database with backups** — persistent MongoDB/Atlas, backup schedule, agreed
   RPO/RTO, restore drill on the real deployment. *(REL-2, decision G)*
2. **Frontend production build defaults to mock mode** — a build without `VITE_USE_MOCK_API=false`
   ships the in-browser demo database and demo sign-in buttons. Needs a build/deploy safeguard
   (e.g. production builds fail unless the API mode is explicit) — *needs approval, changes build
   behaviour*.
3. **No HTTPS deployment** — TLS termination, redirect, https `APP_URL`/`CLIENT_ORIGINS`. *(SEC-3)*
4. **Password reset cannot reach users** — provider, domain authentication, credentials. *(decision D)*
5. **UI claims messages that are never sent**, including the fake "Reminder sent" success, and
   "instant confirmation" wording that contradicts the workflow. *(decisions E, A)*
6. **Mobile page performance** — Slow 4G LCP 4.4–9.1 s against a 3 s target. *(PER-1, decision G)*
7. **Operational visibility** — log collection, alerting, uptime monitoring. *(REL-1, REL-3, AVL-1)*
8. **Staging load test** on production-equivalent infrastructure and data volume. *(PER-2/3/4)*
9. **Multi-instance readiness** — shared rate-limit store, `TRUST_PROXY` set for the real proxy chain.
10. **Registration phone verification** is a demo (no SMS) — phone ownership is not verified.
11. **Open business rules** — response deadline, cancellation policy. *(decisions B, C)*
12. **Dependency audit** (`npm audit`) and a security scan of the deployed site — not yet run.

---

## 10. Reproduce the checks

```bash
# prerequisites: MongoDB running locally (see server/README.md), server/.env configured
npm run lint && npm run build
npm run test:api                                  # 118 tests, isolated *_test database
npm run db:setup:api && npm run db:verify:api

# load test (§4.1) — dedicated database, production-mode API on port 5050, then:
npm run perf:load -- --base=http://localhost:5050 --users=500 --duration=120 --ramp=30 --think=2000 \
  --bookers=0.1 --client-ips --local-production-mode --out=load-500.json
MONGODB_URI=mongodb://127.0.0.1:27017/aesthetic_clinic_hub_loadtest npm --prefix server run db:verify

# page load (§4.2)
npm run perf:install
VITE_USE_MOCK_API=false npx vite build --outDir /tmp/dist-api --emptyOutDir
API_PROXY_TARGET=http://localhost:5050 npx vite preview --outDir /tmp/dist-api --port 4173
npm run perf:pages -- --base=http://localhost:4173 --runs=3

# backup / restore drill (§7.4) — needs MongoDB Database Tools (mongodump, mongorestore)
```

On Windows use the same commands in PowerShell, with environment variables set via
`$env:NAME="value"` (or `cross-env`), and `CHROME_PATH` if Chrome is not in the default location.
