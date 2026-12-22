/**
 * API load test (GP1 PER-2, PER-3, PER-4) — Node built-ins only.
 *
 *   node perf/load-test.js [--users=500] [--duration=60] [--ramp=20] [--think=2000]
 *                          [--bookers=0.1] [--base=http://localhost:5000] [--out=perf-results.json]
 *                          [--client-ips]
 *
 * --client-ips gives every VU its own X-Forwarded-For address, as a reverse proxy would. Use it
 * with an API started with TRUST_PROXY=1 so per-IP rate limits apply per user (as in production)
 * instead of to the single machine running the test.
 *
 * Each virtual user (VU) browses like a person: clinic search, filtered search, a clinic profile,
 * availability, the treatment catalog and the discovery assistant, with a random pause
 * (0.5–1.5 × --think ms) between requests. A share of VUs (--bookers) also signs in once and
 * submits up to --max-bookings bookings (201 = booked, 409 = time taken: both are a timely
 * answer), then browses.
 *
 * SAFETY: refuses any host other than localhost / 127.0.0.1 unless --allow-remote is given (for a
 * disposable staging copy), and any API that reports environment "production" — except a
 * production-mode process on localhost when --local-production-mode is given. Run it
 * against a dedicated, freshly seeded database — it creates bookings. See docs/production-readiness.md.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, value] = arg.replace(/^--/, '').split('=');
    return [key, value ?? 'true'];
  }),
);
const BASE = (args.base ?? 'http://localhost:5000').replace(/\/$/, '');
const USERS = Number(args.users ?? 500);
const DURATION_MS = Number(args.duration ?? 60) * 1000;
const RAMP_MS = Number(args.ramp ?? 20) * 1000;
const THINK_MS = Number(args.think ?? 2000);
const BOOKER_SHARE = Number(args.bookers ?? 0.1);
/** Bookings per booking user — a person books a few times, not continuously (the API allows 30 / 10 min per client). */
const MAX_BOOKINGS = Number(args['max-bookings'] ?? 5);
const PASSWORD = args.password ?? 'Aesthetic@2026';
const ORIGIN = args.origin ?? 'http://localhost:5173';
const TARGETS = { search: 2000, booking: 2000 }; // ms at p95 — PER-4 and PER-2
const CLIENT_IPS = args['client-ips'] === 'true';
const clientIp = (index) => `10.${(index >> 16) & 255}.${(index >> 8) & 255}.${index & 255}`;

const host = new URL(BASE).hostname;
if (!['localhost', '127.0.0.1', '::1'].includes(host) && args['allow-remote'] !== 'true') {
  console.error(`Refusing to load-test ${host}: only localhost by default. Use --allow-remote for a disposable staging copy — never production.`);
  process.exit(1);
}

const samples = new Map();
const record = (name, ms, ok, status) => {
  const entry = samples.get(name) ?? { times: [], errors: 0, statuses: {} };
  entry.times.push(ms);
  if (!ok) entry.errors += 1;
  entry.statuses[status] = (entry.statuses[status] ?? 0) + 1;
  samples.set(name, entry);
};

async function call(name, path, { method = 'GET', body, cookie, okStatuses = [200], ip } = {}) {
  const started = performance.now();
  let status = 0;
  try {
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(CLIENT_IPS && ip ? { 'X-Forwarded-For': ip } : {}), Origin: ORIGIN },
      body: body ? JSON.stringify(body) : undefined,
    });
    status = response.status;
    const text = await response.text();
    record(name, performance.now() - started, okStatuses.includes(status), status);
    return { status, json: text ? JSON.parse(text) : null, cookie: response.headers.getSetCookie?.().find((c) => c.startsWith('ach_session='))?.split(';')[0] };
  } catch (error) {
    record(name, performance.now() - started, false, `network:${error.cause?.code ?? error.message}`);
    return { status: 0, json: null };
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const think = () => sleep(THINK_MS * (0.5 + Math.random()));
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : null);

// ── Fixtures read from the API itself ──
const health = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null);
if (!health?.success) {
  console.error(`No healthy API at ${BASE}/api/health.`);
  process.exit(1);
}
// A deployed production API is never a target. A production-mode process on this machine (to measure with
// production settings) needs an explicit flag, and only on localhost.
const local = ['localhost', '127.0.0.1', '::1'].includes(host);
if (health.data.environment === 'production' && !(local && args['local-production-mode'] === 'true')) {
  console.error('Refusing to load-test an API that reports environment "production" (local production-mode runs need --local-production-mode).');
  process.exit(1);
}
const clinics = (await (await fetch(`${BASE}/api/clinics?pageSize=100`)).json()).data.items;
const profiles = await Promise.all(clinics.map((clinic) => fetch(`${BASE}/api/clinics/${clinic.id}`).then((r) => r.json()).then((j) => j.data)));
const bookable = profiles.flatMap((clinic) => clinic.services.map((service) => ({ clinicId: clinic.id, serviceId: service.id })));
const today = new Date(Date.now() + 3 * 3600_000);
const dates = Array.from({ length: 28 }, (_, i) => new Date(today.getTime() + (i + 3) * 86_400_000).toISOString().slice(0, 10));
const TERMS = ['derma', 'laser', 'botox', 'olaya', 'skin', 'filler'];
const AREAS = ['skin', 'face', 'hair', 'body', 'wellness'];
const GOALS = ['prevent', 'concern', 'consult'];
const PATIENTS = (args.patients ?? 'sara@demo.sa,nouf.b@mail.sa,reema.h@mail.sa,hessa.o@mail.sa,sarah.g@mail.sa,lulwa.k@mail.sa,danah.d@mail.sa,majed.m@mail.sa,munira.k@mail.sa,fahad.a@mail.sa,hanan.m@mail.sa,sultan.g@mail.sa,nouf.h@mail.sa,bander.o@mail.sa,loulwa.s@mail.sa').split(','); // active seeded patients

const deadline = () => Date.now() >= startedAt + DURATION_MS;
let startedAt = 0;
let active = 0;
let peakActive = 0;

async function browser(ip) {
  while (!deadline()) {
    const clinic = pick(clinics);
    const target = pick(bookable);
    const steps = [
      () => call('search', '/api/clinics?pageSize=6', { ip }),
      () => call('search (filtered)', `/api/clinics?q=${pick(TERMS)}&availability=week&pageSize=6`, { ip }),
      () => call('clinic profile', `/api/clinics/${clinic.id}`, { ip }),
      () => call('availability', `/api/availability/slots?clinicId=${target.clinicId}&clinicServiceId=${target.serviceId}&date=${pick(dates)}`, { okStatuses: [200, 400], ip }),
      () => call('treatments', '/api/treatments?pageSize=9', { ip }),
      () => call('recommendation', `/api/recommendations?area=${pick(AREAS)}&goal=${pick(GOALS)}`, { ip }),
    ];
    for (const step of steps) {
      if (deadline()) return;
      await step();
      await think();
    }
  }
}

async function booker(index, ip) {
  const email = PATIENTS[index % PATIENTS.length];
  const login = await call('sign-in', '/api/auth/login', { method: 'POST', body: { identifier: email, password: PASSWORD }, ip });
  if (!login.cookie) return browser(ip);
  let booked = 0;
  while (!deadline() && booked < MAX_BOOKINGS) {
    const target = pick(bookable);
    const date = pick(dates);
    const slots = await call('availability', `/api/availability/slots?clinicId=${target.clinicId}&clinicServiceId=${target.serviceId}&date=${date}`, { okStatuses: [200, 400], ip });
    const free = (slots.json?.data ?? []).filter((slot) => slot.status === 'available');
    if (free.length) {
      await call('booking', '/api/appointments', {
        method: 'POST',
        cookie: login.cookie,
        okStatuses: [201, 200, 409],
        ip,
        body: { clinicId: target.clinicId, clinicServiceId: target.serviceId, doctorId: 'any', dateKey: date, slot: pick(free).slot, idempotencyKey: `load-${randomUUID()}` },
      });
      booked += 1;
    }
    await think();
  }
  // After booking, keep using the site like everyone else.
  if (!deadline()) await browser(ip);
}

console.log(`Load test: ${USERS} virtual users for ${DURATION_MS / 1000}s (ramp ${RAMP_MS / 1000}s, think ~${THINK_MS} ms, ${Math.round(BOOKER_SHARE * 100)}% booking) against ${BASE}`);
startedAt = Date.now();
const bookers = Math.round(USERS * BOOKER_SHARE);
const runs = Array.from({ length: USERS }, (_, index) =>
  sleep((RAMP_MS * index) / USERS).then(async () => {
    active += 1;
    peakActive = Math.max(peakActive, active);
    try {
      await (index < bookers ? booker(index, clientIp(index + 1)) : browser(clientIp(index + 1)));
    } finally {
      active -= 1;
    }
  }),
);
await Promise.all(runs);
const elapsed = (Date.now() - startedAt) / 1000;

// ── Report ──
const rows = [...samples.entries()].map(([name, entry]) => {
  const sorted = [...entry.times].sort((a, b) => a - b);
  return {
    endpoint: name,
    requests: sorted.length,
    errors: entry.errors,
    p50: Math.round(percentile(sorted, 50)),
    p95: Math.round(percentile(sorted, 95)),
    p99: Math.round(percentile(sorted, 99)),
    max: Math.round(sorted.at(-1)),
    statuses: entry.statuses,
  };
});
const total = rows.reduce((sum, row) => sum + row.requests, 0);
const errors = rows.reduce((sum, row) => sum + row.errors, 0);
const p95Of = (prefix) => Math.max(...rows.filter((row) => row.endpoint.startsWith(prefix)).map((row) => row.p95), 0);
const verdicts = {
  'PER-4 search p95 ≤ 2000 ms': p95Of('search') <= TARGETS.search,
  'PER-2 booking p95 ≤ 2000 ms': rows.some((row) => row.endpoint === 'booking') ? p95Of('booking') <= TARGETS.booking : null,
  [`PER-3 ${USERS} concurrent users, error rate < 1%`]: peakActive >= USERS && errors / Math.max(1, total) < 0.01,
};
console.table(rows.map(({ statuses, ...row }) => ({ ...row, statuses: JSON.stringify(statuses) })));
console.log(`${total} requests in ${elapsed.toFixed(1)} s (${(total / elapsed).toFixed(1)} req/s), peak concurrent users ${peakActive}, errors ${errors} (${((errors / Math.max(1, total)) * 100).toFixed(2)}%)`);
Object.entries(verdicts).forEach(([name, pass]) => console.log(`${pass === null ? 'n/a ' : pass ? 'PASS' : 'FAIL'}  ${name}`));
if (args.out) writeFileSync(args.out, JSON.stringify({ base: BASE, users: USERS, durationSeconds: DURATION_MS / 1000, thinkMs: THINK_MS, bookerShare: BOOKER_SHARE, elapsed, total, errors, peakActive, rows, verdicts, finishedAt: new Date().toISOString() }, null, 2));
process.exit(Object.values(verdicts).some((pass) => pass === false) ? 1 : 0);
