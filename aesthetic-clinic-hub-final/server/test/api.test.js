import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import mongoose from 'mongoose';
import { Appointment, User } from '../src/models/index.js';
import { assertNoSecrets, CLIENT_ORIGIN, signIn, startTestServer, TEST_PASSWORD } from './helpers.js';

/**
 * End-to-end API tests: HTTP request → Express → services → MongoDB →
 * response, against a freshly seeded "<db>_test" database.
 */
let ctx;
let api;

before(async () => {
  ctx = await startTestServer();
  api = ctx.api;
});
after(() => ctx?.stop());

describe('health', () => {
  it('reports liveness and database connectivity', async () => {
    const live = await api('/api/health');
    assert.equal(live.status, 200);
    assert.equal(live.body.success, true);
    assert.equal(live.body.data.status, 'ok');
    assert.equal(live.body.data.database, 'connected');

    const db = await api('/api/health/db');
    assert.equal(db.status, 200);
    assert.equal(db.body.data.database, 'connected');
    assert.equal(typeof db.body.data.latencyMs, 'number');
  });

  it('returns 503 from the readiness check when the database is not connected', async () => {
    const { uri } = ctx.config.mongo;
    await mongoose.disconnect();
    try {
      const result = await api('/api/health/db');
      assert.equal(result.status, 503);
      assert.equal(result.body.success, false);
      assert.equal(result.body.code, 'DATABASE_UNAVAILABLE');
      assert.equal((await api('/api/health')).body.data.database, 'disconnected', 'liveness still answers');
    } finally {
      await mongoose.connect(uri);
    }
  });
});

describe('errors and validation', () => {
  it('returns field errors in the standard envelope', async () => {
    const result = await api('/api/auth/register', { method: 'POST', body: { name: 'A', email: 'not-an-email', phone: '123', password: 'short', district: 'mars' } });
    assert.equal(result.status, 400);
    assert.deepEqual(Object.keys(result.body).sort(), ['code', 'errors', 'message', 'requestId', 'success']);
    assert.equal(result.body.requestId, result.headers.get('x-request-id'), 'errors quote the request id (MTN-3)');
    assert.equal(result.body.success, false);
    assert.equal(result.body.code, 'VALIDATION');
    assert.equal(result.body.errors.email, 'Invalid email format. Please enter a valid email.');
    assert.equal(result.body.errors.phone, 'Enter a valid Saudi mobile number (e.g. 50 123 4567).');
    assert.equal(result.body.errors.password, 'Password must be at least 8 characters.');
    assert.ok(result.body.errors.name);
    assert.ok(result.body.errors.district);
  });

  it('rejects malformed JSON and unknown endpoints consistently', async () => {
    const malformed = await api('/api/auth/login', { method: 'POST', rawBody: '{"identifier": ' });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.code, 'VALIDATION');
    const missing = await api('/api/nope');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'NOT_FOUND');
    assert.equal(missing.body.success, false);
  });

  it('validates query parameters', async () => {
    const result = await api('/api/clinics?sort=cheapest&pageSize=500');
    assert.equal(result.status, 400);
    assert.ok(result.body.errors.sort);
    assert.ok(result.body.errors.pageSize);
  });
});

describe('authentication', () => {
  it('signs in with an HTTP-only session cookie and never returns credentials', async () => {
    const result = await api('/api/auth/login', { method: 'POST', body: { identifier: 'sara@demo.sa', password: TEST_PASSWORD, portal: 'patient', remember: true } });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.user.id, 'usr-sara-al-muqrin');
    assert.equal(result.body.data.user.role, 'patient');
    assertNoSecrets(assert, result.body);
    assert.match(result.setCookie, /HttpOnly/i);
    assert.match(result.setCookie, /SameSite=Lax/i);
    assert.match(result.setCookie, /Max-Age=\d+/i, 'remember me → persistent cookie');
  });

  it('"Remember me" off issues a browser-session cookie', async () => {
    const result = await api('/api/auth/login', { method: 'POST', body: { identifier: 'sara@demo.sa', password: TEST_PASSWORD, portal: 'patient', remember: false } });
    assert.equal(result.status, 200);
    assert.doesNotMatch(result.setCookie, /Max-Age|Expires/i);
  });

  it('accepts a Saudi mobile number, MOH license and SCFHS license as identifiers', async () => {
    assert.ok(await signIn(api, '0501234567'));
    assert.ok(await signIn(api, 'moh-4892', { portal: 'clinic' }));
    assert.ok(await signIn(api, 'SCFHS-14-RD-20391', { portal: 'practitioner' }));
  });

  it('uses one generic message for an unknown account and a wrong password', async () => {
    const wrong = await api('/api/auth/login', { method: 'POST', body: { identifier: 'sara@demo.sa', password: 'Wrong-Pass-1', portal: 'patient' } });
    const unknown = await api('/api/auth/login', { method: 'POST', body: { identifier: 'nobody@demo.sa', password: 'Wrong-Pass-1', portal: 'patient' } });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.body.message, unknown.body.message);
    assert.equal(wrong.setCookie, null);
  });

  it('keeps each sign-in page to its own roles (WRONG_PORTAL)', async () => {
    const provider = await api('/api/auth/login', { method: 'POST', body: { identifier: 'manager@dermaart.sa', password: TEST_PASSWORD, portal: 'patient' } });
    assert.equal(provider.status, 403);
    assert.equal(provider.body.code, 'WRONG_PORTAL');
    assert.equal(provider.body.details.portal, 'clinic');
    const doctorOnAdminTab = await api('/api/auth/login', { method: 'POST', body: { identifier: 'reem.alsaud@dermaart.sa', password: TEST_PASSWORD, portal: 'clinic' } });
    assert.equal(doctorOnAdminTab.body.details.portal, 'practitioner');
    const patientOnProvider = await api('/api/auth/login', { method: 'POST', body: { identifier: 'sara@demo.sa', password: TEST_PASSWORD, portal: 'clinic' } });
    assert.equal(patientOnProvider.body.details.portal, 'patient');
    assert.equal(patientOnProvider.setCookie, null);
  });

  it('restores the session with GET /auth/me and rejects missing or tampered tokens', async () => {
    const cookie = await signIn(api, 'sara@demo.sa');
    const me = await api('/api/auth/me', { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.data.user.email, 'sara@demo.sa');
    assertNoSecrets(assert, me.body);

    assert.equal((await api('/api/auth/me')).status, 401);
    const tampered = `${cookie.slice(0, -4)}abcd`;
    const rejected = await api('/api/auth/me', { cookie: tampered });
    assert.equal(rejected.status, 401);
    assert.equal(rejected.body.code, 'UNAUTHORIZED');
  });

  it('registers patients only, with uniqueness checked before the code step', async () => {
    const taken = await api('/api/auth/register/check', { method: 'POST', body: { email: 'SARA@demo.sa', phone: '050 123 4567' } });
    assert.equal(taken.status, 400);
    assert.ok(taken.body.errors.email);
    assert.ok(taken.body.errors.phone);

    const email = `new.${Date.now()}@mail.sa`;
    const free = await api('/api/auth/register/check', { method: 'POST', body: { email, phone: '0559998877' } });
    assert.equal(free.status, 200);

    const created = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Nadia Test', email, phone: '0559998877', password: 'Strong-Pass-9', district: 'hittin', role: 'admin', preferences: { femaleStaff: true } },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.user.role, 'patient', 'role is never taken from the request');
    assert.equal(created.body.data.user.phone, '+966559998877');
    assertNoSecrets(assert, created.body);
    assert.ok(created.cookie, 'signed in after registration');
    const stored = await User.findOne({ email }).select('+passwordHash').lean();
    assert.match(stored.passwordHash, /^\$argon2id\$/);
    assert.ok(!stored.passwordHash.includes('Strong-Pass-9'));

    const duplicate = await api('/api/auth/register', { method: 'POST', body: { name: 'Nadia Again', email, phone: '0551112233', password: 'Strong-Pass-9', district: 'hittin' } });
    assert.equal(duplicate.status, 400);
    assert.ok(duplicate.body.errors.email);
  });

  it('signs out by clearing the cookie', async () => {
    const result = await api('/api/auth/logout', { method: 'POST' });
    assert.equal(result.status, 200);
    assert.match(result.setCookie, /ach_session=;/);
    assert.match(result.setCookie, /Expires=Thu, 01 Jan 1970/i);
  });
});

describe('authorization', () => {
  it('rejects unauthenticated requests and enforces roles', async () => {
    assert.equal((await api('/api/admin/users')).status, 401);
    const patient = await signIn(api, 'sara@demo.sa');
    const denied = await api('/api/admin/users', { cookie: patient });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'FORBIDDEN');
    const clinic = await signIn(api, 'manager@dermaart.sa', { portal: 'clinic' });
    assert.equal((await api('/api/admin/users', { cookie: clinic })).status, 403);
  });

  it('lets admins list users without any credential fields', async () => {
    const admin = await signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' });
    const result = await api('/api/admin/users?role=patient&pageSize=5&page=2', { cookie: admin });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.page, 2);
    assert.equal(result.body.data.pageSize, 5);
    assert.equal(result.body.data.items.length, 5);
    assert.ok(result.body.data.counts.patient >= 16);
    assert.ok(result.body.data.items.every((user) => user.role === 'patient'));
    assertNoSecrets(assert, result.body);
  });

  it('ends a suspended user’s sessions immediately and blocks admins changing their own status', async () => {
    const admin = await signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' });
    const hanan = await signIn(api, 'hanan.m@mail.sa');
    assert.equal((await api('/api/auth/me', { cookie: hanan })).status, 200);

    const suspended = await api('/api/admin/users/usr-hanan-al-mutairi/status', { method: 'PATCH', cookie: admin, body: { status: 'suspended' } });
    assert.equal(suspended.status, 200);
    assert.equal(suspended.body.data.status, 'suspended');
    assertNoSecrets(assert, suspended.body);
    assert.equal((await api('/api/auth/me', { cookie: hanan })).status, 401, 'existing session rejected');
    const login = await api('/api/auth/login', { method: 'POST', body: { identifier: 'hanan.m@mail.sa', password: TEST_PASSWORD } });
    assert.equal(login.status, 401);
    assert.match(login.body.message, /suspended/);

    await api('/api/admin/users/usr-hanan-al-mutairi/status', { method: 'PATCH', cookie: admin, body: { status: 'active' } });
    const self = await api('/api/admin/users/usr-omar-al-fahad/status', { method: 'PATCH', cookie: admin, body: { status: 'suspended' } });
    assert.equal(self.status, 400);
  });
});

describe('clinics (FR-3 / FR-4)', () => {
  it('lists only verified clinics, with the frontend pagination shape', async () => {
    const result = await api('/api/clinics?pageSize=4');
    assert.equal(result.status, 200);
    const page = result.body.data;
    assert.deepEqual(Object.keys(page).sort(), ['items', 'page', 'pageSize', 'total', 'totalPages']);
    assert.equal(page.total, 6);
    assert.equal(page.totalPages, 2);
    assert.equal(page.items.length, 4);
    assert.ok(page.items.every((clinic) => clinic.verificationStatus === 'verified'));
    const second = await api('/api/clinics?pageSize=4&page=2');
    assert.equal(second.body.data.items.length, 2);
  });

  it('derives ratings and review counts from approved reviews', async () => {
    const { items } = (await api('/api/clinics?pageSize=50')).body.data;
    const dermaart = items.find((clinic) => clinic.id === 'dermaart');
    assert.equal(dermaart.reviewCount, 5);
    assert.equal(dermaart.rating, 5);
    const stats = (await api('/api/clinics/stats')).body.data;
    assert.equal(stats.verifiedClinics, 6);
    assert.equal(stats.reviewCount, 13);
  });

  it('applies keyword, district, price, feature, rating and sort filters', async () => {
    const ids = async (query) => (await api(`/api/clinics?pageSize=50&${query}`)).body.data.items.map((clinic) => clinic.id);
    assert.deepEqual(await ids('district=olaya'), ['dermaart']);
    assert.equal((await ids('q=laser')).length, 4);
    assert.deepEqual((await ids('price=under-600')).sort(), ['elysian', 'royal-glow']);
    assert.equal((await ids('features=valet')).length, 4);
    assert.deepEqual((await ids('features=valet&features=vipLounge')).sort(), ['aurelia', 'dermaart']);
    const rated = (await api('/api/clinics?pageSize=50&minRating=4.9')).body.data.items;
    assert.ok(rated.length > 0 && rated.every((clinic) => clinic.rating >= 4.9));
    const byPrice = (await api('/api/clinics?pageSize=50&sort=price')).body.data.items.map((clinic) => clinic.startingPrice);
    assert.deepEqual(byPrice, [...byPrice].sort((a, b) => a - b));
    const injection = await api('/api/clinics?q=' + encodeURIComponent('.*'));
    assert.equal(injection.body.data.total, 0, 'search text is escaped, not treated as a pattern');
    const unknown = await api('/api/clinics?features=femaleStaff');
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.errors['features.0'], 'Unknown filter value.');
  });

  it('orders ties deterministically (longest-listed first), so pages never overlap', async () => {
    const ids = async (query) => (await api(`/api/clinics?${query}`)).body.data.items.map((clinic) => clinic.id);
    // Four clinics share a 5.0 rating; ties follow createdAt, matching the frontend mock.
    assert.deepEqual(await ids('sort=rating&pageSize=50'), ['dermaart', 'elysian', 'aurelia', 'clinique-elysee', 'laura-skin', 'royal-glow']);
    const paged = [...(await ids('sort=rating&pageSize=4&page=1')), ...(await ids('sort=rating&pageSize=4&page=2'))];
    assert.deepEqual(paged, await ids('sort=rating&pageSize=50'));
  });

  it('filters by the next free time from the booking engine', async () => {
    const all = (await api('/api/clinics?pageSize=50')).body.data.items;
    assert.ok(all.some((clinic) => clinic.nextAvailable), 'discovery cards carry a real next free time');
    all.filter((clinic) => clinic.nextAvailable).forEach((clinic) => {
      assert.match(clinic.nextAvailable.dateKey, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(clinic.nextAvailable.dayOffset >= 0 && clinic.nextAvailable.dayOffset < 10);
    });
    const week = (await api('/api/clinics?pageSize=50&availability=week')).body.data.items;
    assert.deepEqual(week.map((c) => c.id).sort(), all.filter((c) => c.nextAvailable && c.nextAvailable.dayOffset <= 7).map((c) => c.id).sort());
    const weekend = (await api('/api/clinics?pageSize=50&availability=weekend')).body.data.items;
    assert.ok(weekend.every((clinic) => clinic.features.weekend && clinic.nextAvailable));
    assert.equal((await api('/api/clinics?availability=someday')).status, 400);
  });

  it('returns a full profile, and hides unverified clinics from the public', async () => {
    const profile = await api('/api/clinics/dermaart');
    assert.equal(profile.status, 200);
    const clinic = profile.body.data;
    assert.equal(clinic.services.length, 10);
    assert.ok(clinic.services.every((service) => service.highlights[0].icon === 'timer'));
    assert.ok(clinic.doctors.length >= 5);
    assert.equal(clinic.reviews.length, 5);
    assert.ok(clinic.reviews.every((review) => review.author.name && !('email' in review.author)));
    // Menu and team in the order the clinic listed them (same as the mock).
    assert.deepEqual(clinic.services.slice(0, 3).map((service) => service.id), ['cs-dermaart-botox', 'cs-dermaart-profhilo', 'cs-dermaart-morpheus8']);

    assert.equal((await api('/api/clinics/lumina-dermatology')).status, 404);
    const admin = await signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' });
    assert.equal((await api('/api/clinics/lumina-dermatology', { cookie: admin })).status, 200);
  });

  it('shows verification records only to admins and the clinic’s own manager', async () => {
    const VERIFICATION_FIELDS = ['ownerId', 'documents', 'submittedAt', 'verifiedByAdminId', 'rejectionReason'];
    const has = (clinic) => VERIFICATION_FIELDS.filter((field) => field in clinic);
    assert.deepEqual(has((await api('/api/clinics/dermaart')).body.data), [], 'public');
    const patient = await signIn(api, 'sara@demo.sa');
    assert.deepEqual(has((await api('/api/clinics/dermaart', { cookie: patient })).body.data), [], 'patient');
    const otherManager = await signIn(api, 'ops@lauraskin.sa', { portal: 'clinic' });
    assert.deepEqual(has((await api('/api/clinics/dermaart', { cookie: otherManager })).body.data), [], 'another clinic');
    const manager = await signIn(api, 'manager@dermaart.sa', { portal: 'clinic' });
    assert.deepEqual(has((await api('/api/clinics/dermaart', { cookie: manager })).body.data), VERIFICATION_FIELDS, 'own manager');
    const admin = await signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' });
    const pending = (await api('/api/clinics/lumina-dermatology', { cookie: admin })).body.data;
    assert.ok(pending.documents.length > 0 && pending.submittedAt);
  });

  it('lets an admin verify a pending clinic (and requires a reason to reject)', async () => {
    const admin = await signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' });
    const noReason = await api('/api/admin/clinics/al-nuaim-sanctuary/status', { method: 'PATCH', cookie: admin, body: { status: 'rejected' } });
    assert.equal(noReason.status, 400);
    assert.ok(noReason.body.errors.reason);

    const verified = await api('/api/admin/clinics/lumina-dermatology/status', { method: 'PATCH', cookie: admin, body: { status: 'verified' } });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.data.verificationStatus, 'verified');
    assert.ok(verified.body.data.verifiedAt);
    assert.equal((await api('/api/clinics/lumina-dermatology')).status, 200);
    assert.equal((await api('/api/clinics?pageSize=50')).body.data.total, 7);
  });

  it('serves specialty tiles with catalog counts', async () => {
    const result = await api('/api/specialties');
    assert.equal(result.status, 200);
    assert.equal(result.body.data.length, 7);
    assert.equal(result.body.data.reduce((sum, item) => sum + item.treatmentCount, 0), 30);
  });
});

describe('saved clinics (per account)', () => {
  it('requires sign-in', async () => {
    assert.equal((await api('/api/me/saved-clinics')).status, 401);
  });

  it('stores saves per user, idempotently', async () => {
    const sara = await signIn(api, 'sara@demo.sa');
    assert.deepEqual((await api('/api/me/saved-clinics', { cookie: sara })).body.data, ['dermaart', 'laura-skin', 'aurelia']);
    await api('/api/me/saved-clinics/elysian', { method: 'PUT', cookie: sara });
    const again = await api('/api/me/saved-clinics/elysian', { method: 'PUT', cookie: sara });
    assert.equal(again.status, 200);
    assert.deepEqual((await api('/api/me/saved-clinics', { cookie: sara })).body.data, ['dermaart', 'laura-skin', 'aurelia', 'elysian']);
    await api('/api/me/saved-clinics/dermaart', { method: 'DELETE', cookie: sara });
    assert.deepEqual((await api('/api/me/saved-clinics', { cookie: sara })).body.data, ['laura-skin', 'aurelia', 'elysian']);

    const other = await signIn(api, 'reema.h@mail.sa');
    assert.deepEqual((await api('/api/me/saved-clinics', { cookie: other })).body.data, []);
    assert.equal((await api('/api/me/saved-clinics/not-a-clinic', { method: 'PUT', cookie: other })).status, 404);
  });
});

describe('security', () => {
  it('sends hardening headers and hides the framework', async () => {
    const result = await api('/api/health');
    assert.equal(result.headers.get('x-powered-by'), null);
    assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(result.headers.get('content-security-policy'));
  });

  it('allows credentialed CORS only for configured origins', async () => {
    const allowed = await api('/api/health', { origin: CLIENT_ORIGIN });
    assert.equal(allowed.headers.get('access-control-allow-origin'), CLIENT_ORIGIN);
    assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');
    const foreign = await api('/api/health', { origin: 'https://evil.example' });
    assert.equal(foreign.headers.get('access-control-allow-origin'), null);
  });

  it('blocks cross-site state changes (CSRF origin check)', async () => {
    const result = await api('/api/auth/login', { method: 'POST', origin: 'https://evil.example', body: { identifier: 'sara@demo.sa', password: TEST_PASSWORD } });
    assert.equal(result.status, 403);
    assert.equal(result.setCookie, null);
  });
});

describe('data integrity (MongoDB indexes)', () => {
  it('prevents double-booking the same doctor and start time', async () => {
    const base = (await Appointment.findById('apt-2001').lean());
    const clone = { ...base, _id: 'apt-dup-test', userId: 'usr-reema-al-harbi', idempotencyKey: 'dup-test' };
    await assert.rejects(Appointment.create(clone), (error) => error.code === 11000);
    // A cancelled appointment no longer holds the slot.
    await Appointment.create({ ...clone, status: 'cancelled' });
  });

  it('enforces one account per email', async () => {
    await assert.rejects(User.create({ name: 'Dup', email: 'SARA@demo.sa', role: 'patient', passwordHash: 'x' }), (error) => error.code === 11000);
  });
});
