import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { User } from '../src/models/index.js';
import { takeTestMessages } from '../src/services/delivery.service.js';
import { setNow } from '../src/utils/clock.js';
import { assertNoSecrets, request, signIn, startTestServer, testConfig, TEST_PASSWORD } from './helpers.js';

/**
 * The signed-in account (profile, password change) and password reset
 * (UC-1 A2), against MongoDB. Reset links are read from the test outbox
 * (PASSWORD_RESET_DELIVERY=memory, the test default) — never from the logs,
 * which must not contain them.
 */
let ctx;
let api;

/** Captures everything written to stdout/stderr while `fn` runs. */
async function capturingLogs(fn) {
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  const lines = [];
  process.stdout.write = (chunk, ...rest) => (lines.push(String(chunk)), out(chunk, ...rest));
  process.stderr.write = (chunk, ...rest) => (lines.push(String(chunk)), err(chunk, ...rest));
  let result;
  try {
    result = await fn();
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
  return { result, logs: lines.join('') };
}

/** Runs a forgot-password request; returns the link from the test outbox (if one was issued), after checking it never reached the logs. */
async function requestingResetLink(fn) {
  takeTestMessages();
  const { result, logs } = await capturingLogs(fn);
  const messages = takeTestMessages();
  assert.ok(messages.length <= 1, 'at most one message per request');
  const link = messages[0]?.link ?? null;
  const token = link ? new URLSearchParams(new URL(link).hash.slice(1)).get('token') : null;
  if (token) {
    assert.ok(!logs.includes(token), 'the reset token never appears in the logs');
    assert.ok(!logs.includes('reset-password#'), 'nor does the reset link');
  }
  return { result, link, token, message: messages[0] ?? null };
}

const forgot = (email) => api('/api/auth/forgot-password', { method: 'POST', body: { email } });
const reset = (token, password) => api('/api/auth/reset-password', { method: 'POST', body: { token, password } });
const me = (cookie) => api('/api/auth/me', { cookie });

before(async () => {
  ctx = await startTestServer();
  api = ctx.api;
});
after(async () => {
  setNow(null);
  await ctx?.stop();
});

describe('profile (PATCH /me)', () => {
  it('updates only the permitted fields of the signed-in account', async () => {
    const cookie = await signIn(api, 'sara@demo.sa');
    const result = await api('/api/me', {
      method: 'PATCH',
      cookie,
      body: { name: 'Sara Al-Muqrin', district: 'hittin', preferences: { whatsappReminders: true }, role: 'admin', status: 'suspended', clinicId: 'dermaart', tokenVersion: 99, passwordHash: 'x', id: 'usr-nouf-al-bader', _id: 'usr-nouf-al-bader' },
    });
    assert.equal(result.status, 200, result.text);
    assert.equal(result.body.data.user.name, 'Sara Al-Muqrin');
    assertNoSecrets(assert, result.body);
    const stored = await User.findById('usr-sara-al-muqrin').select('+tokenVersion').lean();
    assert.equal(stored.district, 'hittin');
    assert.equal(stored.preferences.whatsappReminders, true);
    assert.equal(stored.preferences.femaleStaff, true, 'unspecified preferences are kept');
    assert.equal(stored.role, 'patient');
    assert.equal(stored.status, 'active');
    assert.equal(stored.clinicId ?? null, null);
    assert.equal(stored.tokenVersion, 0);
    assert.notEqual((await User.findById('usr-nouf-al-bader').lean()).name, 'Sara Al-Muqrin', 'another account is never touched');
    assert.equal((await me(cookie)).status, 200, 'the session still works');
  });

  it('keeps e-mail and mobile unique and validates formats', async () => {
    const cookie = await signIn(api, 'nouf.b@mail.sa');
    const email = await api('/api/me', { method: 'PATCH', cookie, body: { email: 'SARA@demo.sa' } });
    assert.equal(email.status, 400);
    assert.ok(email.body.errors.email);
    const phone = await api('/api/me', { method: 'PATCH', cookie, body: { phone: '+966501234567' } });
    assert.equal(phone.status, 400);
    assert.ok(phone.body.errors.phone);
    assert.equal((await api('/api/me', { method: 'PATCH', cookie, body: { email: 'not-an-email' } })).status, 400);
    assert.equal((await api('/api/me', { method: 'PATCH', cookie, body: { district: 'mars' } })).status, 400);
    assert.equal((await api('/api/me', { method: 'PATCH', cookie, body: {} })).status, 400);
    assert.equal((await api('/api/me', { method: 'PATCH', body: { name: 'Nobody' } })).status, 401);
  });
});

describe('password change (PATCH /me/password)', () => {
  it('needs the current password, ends other sessions and keeps this one', async () => {
    const here = await signIn(api, 'hanan.m@mail.sa');
    const elsewhere = await signIn(api, 'hanan.m@mail.sa', { remember: false });
    const wrong = await api('/api/me/password', { method: 'PATCH', cookie: here, body: { currentPassword: 'Wrong-pass-1', newPassword: 'Brand-new-pass-7' } });
    assert.equal(wrong.status, 400);
    assert.ok(wrong.body.errors.currentPassword);
    assert.equal((await api('/api/me/password', { method: 'PATCH', cookie: here, body: { currentPassword: TEST_PASSWORD, newPassword: TEST_PASSWORD } })).status, 400, 'must differ');
    assert.equal((await api('/api/me/password', { method: 'PATCH', cookie: here, body: { currentPassword: TEST_PASSWORD, newPassword: 'short' } })).status, 400);

    const changed = await api('/api/me/password', { method: 'PATCH', cookie: here, body: { currentPassword: TEST_PASSWORD, newPassword: 'Brand-new-pass-7' } });
    assert.equal(changed.status, 200, changed.text);
    assert.ok(changed.setCookie, 'the current session is re-issued');
    assert.match(changed.setCookie, /Max-Age=/, '"Remember me" is kept for this session');
    assert.equal((await me(changed.cookie)).status, 200, 'this device stays signed in');
    assert.equal((await me(here)).status, 401, 'the old token no longer works');
    assert.equal((await me(elsewhere)).status, 401, 'other devices are signed out');
    await assert.rejects(signIn(api, 'hanan.m@mail.sa'), /401/);
    assert.ok(await signIn(api, 'hanan.m@mail.sa', { password: 'Brand-new-pass-7' }));
  });
});

describe('password reset', () => {
  it('gives the same answer for every address and stores only a hash of a single-use token', async () => {
    const unknown = await requestingResetLink(() => forgot('nobody@nowhere.sa'));
    assert.equal(unknown.result.status, 200);
    assert.equal(unknown.link, null, 'nothing is sent for an unknown address');
    const known = await requestingResetLink(() => forgot('nouf.b@mail.sa'));
    assert.equal(known.result.status, 200);
    assert.deepEqual(known.result.body, unknown.result.body, 'identical responses');
    assert.ok(!JSON.stringify(known.result.body).includes(known.token), 'the token is never in the API response');
    assert.match(known.link, /^http:\/\/localhost:5173\/reset-password#token=[A-Za-z0-9_-]{43}$/, 'the token travels in the fragment, never sent to a server');
    assert.deepEqual(known.result.body.data, { sent: true, delivery: 'test-outbox', expiresInMinutes: 30 }, 'the answer names the channel; nothing claims an e-mail');
    assert.equal(known.message.to, 'nouf.b@mail.sa');
    assert.ok(known.message.text.includes(known.link));
    const stored = await User.findOne({ email: 'nouf.b@mail.sa' }).select('+passwordResetTokenHash +passwordResetExpiresAt').lean();
    assert.match(stored.passwordResetTokenHash, /^[0-9a-f]{64}$/);
    assert.notEqual(stored.passwordResetTokenHash, known.token, 'only the hash is stored');
    const minutes = (stored.passwordResetExpiresAt - Date.now()) / 60_000;
    assert.ok(minutes > 29 && minutes <= 30, `expires in ${minutes.toFixed(1)} minutes`);
    assertNoSecrets(assert, (await api('/api/admin/users?q=nouf', { cookie: await signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' }) })).body);
  });

  it('resets the password once, signs every session out, and refuses reuse', async () => {
    const session = await signIn(api, 'reema.h@mail.sa');
    const { token } = await requestingResetLink(() => forgot('reema.h@mail.sa'));
    assert.ok(token);
    assert.equal((await reset(token, 'short')).status, 400, 'password rules apply');
    assert.equal((await reset(token, TEST_PASSWORD)).status, 400, 'must differ from the current password');
    const done = await reset(token, 'Recovered-pass-3');
    assert.equal(done.status, 200, done.text);
    assert.equal((await me(session)).status, 401, 'existing sessions end');
    assert.ok(await signIn(api, 'reema.h@mail.sa', { password: 'Recovered-pass-3' }));
    const again = await reset(token, 'Another-pass-4');
    assert.equal(again.status, 400, 'single use');
    assert.match(again.body.message, /invalid or has expired/);
    const cleared = await User.findOne({ email: 'reema.h@mail.sa' }).select('+passwordResetTokenHash').lean();
    assert.equal(cleared.passwordResetTokenHash, undefined);
  });

  it('lets only one of two simultaneous resets with the same link succeed', async () => {
    const { token } = await requestingResetLink(() => forgot('sarah.g@mail.sa'));
    const [a, b] = await Promise.all([reset(token, 'Racing-pass-1'), reset(token, 'Racing-pass-2')]);
    assert.deepEqual([a.status, b.status].sort(), [200, 400]);
  });

  it('expires links after 30 minutes, rejects forged tokens, and throttles repeat requests', async () => {
    const first = await requestingResetLink(() => forgot('sara@demo.sa'));
    const repeat = await requestingResetLink(() => forgot('sara@demo.sa'));
    assert.equal(repeat.result.status, 200);
    assert.equal(repeat.link, null, 'no second link within a minute (same answer)');
    try {
      setNow(Date.now() + 31 * 60_000);
      const expired = await reset(first.token, 'Late-pass-9');
      assert.equal(expired.status, 400);
      assert.match(expired.body.message, /expired/);
      const fresh = await requestingResetLink(() => forgot('sara@demo.sa'));
      assert.ok(fresh.token && fresh.token !== first.token, 'a new link after the cooldown');
      assert.equal((await reset(first.token, 'Late-pass-9')).status, 400, 'the old link stays dead');
    } finally {
      setNow(null);
    }
    assert.equal((await reset('x'.repeat(43), 'Forged-pass-1')).status, 400);
    assert.equal((await reset('not a token', 'Forged-pass-1')).status, 400);
    assert.equal((await forgot('not-an-email')).status, 400);
  });

  it('sends nothing to suspended accounts, with the same answer', async () => {
    await User.updateOne({ email: 'danah.d@mail.sa' }, { status: 'suspended' });
    const { result, link } = await requestingResetLink(() => forgot('danah.d@mail.sa'));
    assert.equal(result.status, 200);
    assert.equal(link, null);
    await User.updateOne({ email: 'danah.d@mail.sa' }, { status: 'active' });
  });

  it('answers 503 instead of claiming a link was sent when no delivery channel is configured', async () => {
    const server = createApp(testConfig({ PASSWORD_RESET_DELIVERY: 'disabled' })).listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const result = await request(`http://127.0.0.1:${server.address().port}`, '/api/auth/forgot-password', { method: 'POST', body: { email: 'sara@demo.sa' } });
      assert.equal(result.status, 503);
      assert.equal(result.body.code, 'RESET_UNAVAILABLE');
      assert.match(result.body.message, /not available/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('development reset delivery (outbox)', () => {
  it('writes the link to an owner-only file in the outbox and only the file name to the log', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ach-outbox-'));
    const server = createApp(testConfig({ PASSWORD_RESET_DELIVERY: 'outbox', DEV_OUTBOX_DIR: dir, LOG_REQUESTS: 'true' })).listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const { result, logs } = await capturingLogs(() => request(`http://127.0.0.1:${server.address().port}`, '/api/auth/forgot-password', { method: 'POST', body: { email: 'lulwa.k@mail.sa' } }));
      assert.equal(result.status, 200, result.text);
      assert.equal(result.body.data.delivery, 'development-outbox');
      const [file, ...others] = await readdir(dir);
      assert.equal(others.length, 0);
      const body = await readFile(path.join(dir, file), 'utf8');
      const link = body.match(/http:\/\/localhost:5173\/reset-password#token=([A-Za-z0-9_-]{43})/);
      assert.ok(link, 'the message holds the link');
      assert.match(body, /NOT e-mailed/);
      if (process.platform !== 'win32') assert.equal((await stat(path.join(dir, file))).mode & 0o777, 0o600, 'only the owner can read it');
      assert.ok(logs.includes('development outbox'), 'the log says where the message went');
      assert.ok(logs.includes(file), 'by file name');
      for (const secret of [link[1], link[0], 'reset-password#']) assert.ok(!logs.includes(secret), `the log must not contain ${secret.slice(0, 16)}…`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    }
  });
});
