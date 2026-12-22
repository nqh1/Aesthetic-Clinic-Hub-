import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import { Session, User } from '../src/models/index.js';
import { takeTestMessages } from '../src/services/delivery.service.js';
import { setNow } from '../src/utils/clock.js';
import { signIn, startTestServer, TEST_PASSWORD } from './helpers.js';

/**
 * Server-side sessions and the approved 60-day inactivity timeout (GP1 FR-2,
 * SEC-5; Phase 7). The clock is moved with setNow() — nothing waits 60 days.
 * Defaults under test: inactivity 60 days; absolute end 12 h without
 * "Remember me", 90 days with it.
 */
let ctx;
let api;
const DAY = 86_400_000;
let t0;

const me = (cookie, headers) => api('/api/auth/me', { cookie, headers });
/** A page the user opens: qualifying activity. */
const openPage = (cookie, headers) => api('/api/me/appointments', { cookie, headers });
const at = (offsetMs) => setNow(t0 + offsetMs);
const sessionOf = async (cookie) => Session.findById(jwt.decode(cookie.split('=')[1]).sid).lean();

before(async () => {
  ctx = await startTestServer();
  api = ctx.api;
});
afterEach(() => setNow(null));
after(async () => {
  setNow(null);
  await ctx?.stop();
});

describe('session records', () => {
  it('signing in creates a server-side session that the cookie names', async () => {
    t0 = Date.now();
    at(0);
    const cookie = await signIn(api, 'sara@demo.sa');
    const session = await sessionOf(cookie);
    assert.ok(session, 'a session record exists');
    assert.equal(session.userId, 'usr-sara-al-muqrin');
    assert.equal(session.remember, true);
    assert.equal(session.expiresAt - session.createdAt, 90 * DAY, 'remembered sessions end after 90 days at most');
    assert.ok(!JSON.stringify(session).includes(cookie.split('=')[1]), 'the token itself is not stored');
    assert.equal((await openPage(cookie)).status, 200);
  });

  it('rejects tokens that name no session (pre-Phase 7 tokens, or forged ids)', async () => {
    const legacy = jwt.sign({ sub: 'usr-sara-al-muqrin', tv: 0 }, ctx.config.auth.jwtSecret, { algorithm: 'HS256', issuer: 'aesthetic-clinic-hub', expiresIn: 600 });
    assert.equal((await me(`ach_session=${legacy}`)).status, 401);
    const unknown = jwt.sign({ sub: 'usr-sara-al-muqrin', tv: 0, sid: 'ses-does-not-exist' }, ctx.config.auth.jwtSecret, { algorithm: 'HS256', issuer: 'aesthetic-clinic-hub', expiresIn: 600 });
    assert.equal((await me(`ach_session=${unknown}`)).status, 401);
  });

  it('a session cannot be moved to another account', async () => {
    const cookie = await signIn(api, 'nouf.b@mail.sa');
    const { _id } = await sessionOf(cookie);
    const stolen = jwt.sign({ sub: 'usr-sara-al-muqrin', tv: 0, sid: _id }, ctx.config.auth.jwtSecret, { algorithm: 'HS256', issuer: 'aesthetic-clinic-hub', expiresIn: 600 });
    assert.equal((await me(`ach_session=${stolen}`)).status, 401);
  });
});

describe('60-day inactivity timeout', () => {
  it('keeps a session alive up to 60 days without activity, and ends it after that — on every protected route', async () => {
    t0 = Date.now();
    at(0);
    const cookie = await signIn(api, 'reema.h@mail.sa');
    at(60 * DAY - 60_000);
    assert.equal((await openPage(cookie, { 'X-Session-Activity': 'background' })).status, 200, 'still valid just before 60 days (checked without extending it)');
    at(60 * DAY + 60_000);
    for (const path of ['/api/auth/me', '/api/me/appointments', '/api/me/notifications', '/api/me/saved-clinics']) {
      const result = await api(path, { cookie });
      assert.equal(result.status, 401, `${path} after 60 days of inactivity`);
    }
    assert.equal(await sessionOf(cookie), null, 'the expired session record is removed');
    assert.ok(await signIn(api, 'reema.h@mail.sa'), 'signing in again works');
  });

  it('qualifying activity moves the 60-day window', async () => {
    t0 = Date.now();
    at(0);
    const cookie = await signIn(api, 'hessa.o@mail.sa');
    at(30 * DAY);
    assert.equal((await openPage(cookie)).status, 200, 'the user opens a page on day 30');
    assert.equal((await sessionOf(cookie)).lastActivityAt.getTime(), t0 + 30 * DAY);
    at(89 * DAY);
    assert.equal((await openPage(cookie)).status, 200, 'day 89: 59 days after the last activity — still signed in (89 days without it would have ended it)');
  });

  it('background requests (start-up session check, header notifications) never keep a session alive', async () => {
    t0 = Date.now();
    at(0);
    const cookie = await signIn(api, 'sarah.g@mail.sa');
    for (const day of [10, 25, 40, 55]) {
      at(day * DAY);
      assert.equal((await me(cookie)).status, 200, 'GET /auth/me is passive by itself');
      assert.equal((await api('/api/me/notifications', { cookie, headers: { 'X-Session-Activity': 'background' } })).status, 200);
    }
    assert.equal((await sessionOf(cookie)).lastActivityAt.getTime(), t0, 'no background request recorded activity');
    at(61 * DAY);
    assert.equal((await me(cookie)).status, 401, 'inactive since sign-in → ended despite the background requests');
  });

  it('records activity at most every 5 minutes, never backwards, and copes with concurrent requests', async () => {
    t0 = Date.now();
    at(0);
    const cookie = await signIn(api, 'lulwa.k@mail.sa');
    at(10 * 60_000);
    const results = await Promise.all(Array.from({ length: 10 }, () => openPage(cookie)));
    assert.deepEqual([...new Set(results.map((r) => r.status))], [200]);
    assert.equal((await sessionOf(cookie)).lastActivityAt.getTime(), t0 + 10 * 60_000);
    at(12 * 60_000);
    await openPage(cookie);
    assert.equal((await sessionOf(cookie)).lastActivityAt.getTime(), t0 + 10 * 60_000, 'within 5 minutes: not rewritten');
    at(16 * 60_000);
    await openPage(cookie);
    assert.equal((await sessionOf(cookie)).lastActivityAt.getTime(), t0 + 16 * 60_000);
  });
});

describe('absolute session end (independent of activity)', () => {
  it('ends a browser-session sign-in after 12 hours even while it is being used', async () => {
    t0 = Date.now();
    at(0);
    const cookie = await signIn(api, 'danah.d@mail.sa', { remember: false });
    at(11 * 3600_000);
    assert.equal((await openPage(cookie)).status, 200);
    at(12 * 3600_000 + 60_000);
    assert.equal((await openPage(cookie)).status, 401);
  });

  it('ends a remembered sign-in after 90 days even with regular activity', async () => {
    t0 = Date.now();
    at(0);
    const cookie = await signIn(api, 'majed.m@mail.sa');
    for (const day of [20, 40, 60, 80]) {
      at(day * DAY);
      assert.equal((await openPage(cookie)).status, 200, `active on day ${day}`);
    }
    at(90 * DAY + 60_000);
    assert.equal((await openPage(cookie)).status, 401, 'absolute end reached');
  });
});

describe('ending sessions', () => {
  it('logout ends the session on the server — a copy of the cookie no longer works', async () => {
    const cookie = await signIn(api, 'munira.k@mail.sa');
    const copy = cookie;
    const logout = await api('/api/auth/logout', { method: 'POST', cookie });
    assert.equal(logout.status, 200);
    assert.equal(await sessionOf(copy), null);
    assert.equal((await me(copy)).status, 401, 'before Phase 7 this copy stayed valid until it expired');
  });

  it('a password change ends the other sessions and keeps this one (same record, same end)', async () => {
    const here = await signIn(api, 'fahad.a@mail.sa');
    const elsewhere = await signIn(api, 'fahad.a@mail.sa');
    const before = await sessionOf(here);
    const changed = await api('/api/me/password', { method: 'PATCH', cookie: here, body: { currentPassword: TEST_PASSWORD, newPassword: 'Changed-pass-61' } });
    assert.equal(changed.status, 200, changed.text);
    assert.equal((await me(elsewhere)).status, 401, 'the other device is signed out');
    assert.equal(await sessionOf(elsewhere), null);
    const after = await sessionOf(changed.cookie);
    assert.equal(after._id, before._id, 'the current session record is kept');
    assert.equal(after.expiresAt.getTime(), before.expiresAt.getTime(), 'a password change does not extend the session');
    assert.equal((await me(changed.cookie)).status, 200);
    assert.equal(await Session.countDocuments({ userId: 'usr-fahad-al-anazi' }), 1);
  });

  it('a password reset ends every session of the account', async () => {
    const user = await User.findOne({ email: 'hanan.m@mail.sa' }).lean();
    const [a, b] = [await signIn(api, 'hanan.m@mail.sa'), await signIn(api, 'hanan.m@mail.sa')];
    assert.equal(await Session.countDocuments({ userId: user._id }), 2);
    takeTestMessages();
    assert.equal((await api('/api/auth/forgot-password', { method: 'POST', body: { email: 'hanan.m@mail.sa' } })).status, 200);
    const [message] = takeTestMessages();
    const token = new URLSearchParams(new URL(message.link).hash.slice(1)).get('token');
    const reset = await api('/api/auth/reset-password', { method: 'POST', body: { token, password: 'Reset-ends-all-7' } });
    assert.equal(reset.status, 200, reset.text);
    assert.equal(await Session.countDocuments({ userId: user._id }), 0, 'every session record is gone');
    assert.equal((await me(a)).status, 401);
    assert.equal((await me(b)).status, 401);
    assert.ok(await signIn(api, 'hanan.m@mail.sa', { password: 'Reset-ends-all-7' }));
  });

  it('suspending an account blocks its sessions immediately', async () => {
    const cookie = await signIn(api, 'sultan.g@mail.sa');
    await User.updateOne({ email: 'sultan.g@mail.sa' }, { status: 'suspended' });
    assert.equal((await me(cookie)).status, 401);
    await User.updateOne({ email: 'sultan.g@mail.sa' }, { status: 'active' });
  });

  it('roles still apply to valid sessions', async () => {
    const patient = await signIn(api, 'bander.o@mail.sa');
    assert.equal((await api('/api/admin/overview', { cookie: patient })).status, 403);
    const admin = await signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' });
    assert.equal((await api('/api/admin/overview', { cookie: admin })).status, 200);
  });
});
