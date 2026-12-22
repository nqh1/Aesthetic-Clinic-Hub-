import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { User } from '../src/models/index.js';
import { settleDeliveries } from '../src/services/delivery.service.js';
import { request, startTestServer, testConfig } from './helpers.js';
import { startSmtpServer } from './smtp-server.js';

/**
 * Password-reset e-mail over SMTP (Phase 7), against a local test SMTP server
 * (test/smtp-server.js) — nodemailer speaks real SMTP to it; nothing leaves
 * this machine. The SMTP password used here is a test value.
 */
const SMTP_PASS = 'smtp-test-secret-91f2';
const FROM = 'Aesthetic Clinic Hub <no-reply@example.test>';
let ctx;
let smtp;

before(async () => {
  ctx = await startTestServer();
  smtp = await startSmtpServer();
});
after(async () => {
  await smtp?.close();
  await ctx?.stop();
});

/** An API instance (sharing the test database) that delivers reset links through SMTP. */
async function smtpApp(overrides = {}) {
  const config = testConfig({
    PASSWORD_RESET_DELIVERY: 'smtp',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_REQUIRE_TLS: 'false', // the local test server has no TLS; production refuses this setting
    SMTP_USER: 'mailer',
    SMTP_PASS,
    SMTP_FROM: FROM,
    SMTP_TIMEOUT_MS: '3000',
    LOG_REQUESTS: 'true',
    ...overrides,
  });
  const server = createApp(config).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    forgot: (email) => request(base, '/api/auth/forgot-password', { method: 'POST', body: { email } }),
    reset: (token, password) => request(base, '/api/auth/reset-password', { method: 'POST', body: { token, password } }),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function capturingLogs(fn) {
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  const lines = [];
  process.stdout.write = (chunk, ...rest) => (lines.push(String(chunk)), out(chunk, ...rest));
  process.stderr.write = (chunk, ...rest) => (lines.push(String(chunk)), err(chunk, ...rest));
  try {
    const result = await fn();
    await settleDeliveries();
    return { result, logs: lines.join('') };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

const tokenIn = (text) => text.match(/\/reset-password#token=([A-Za-z0-9_-]{43})/)?.[1] ?? null;
const storedToken = async (email) => (await User.findOne({ email }).select('+passwordResetTokenHash').lean()).passwordResetTokenHash;

describe('password-reset e-mail over SMTP', () => {
  it('sends the e-mail through the SMTP server, and its link resets the password once', async () => {
    const app = await smtpApp();
    smtp.messages.length = 0;
    try {
      const { result, logs } = await capturingLogs(() => app.forgot('nouf.b@mail.sa'));
      assert.equal(result.status, 200, result.text);
      assert.deepEqual(result.body.data, { sent: true, delivery: 'email', expiresInMinutes: 30 });
      assert.equal(smtp.messages.length, 1, 'exactly one message reached the SMTP server');
      const [message] = smtp.messages;
      assert.deepEqual(message.to, ['nouf.b@mail.sa']);
      assert.ok(smtp.logins.some((login) => login.user === 'mailer' && login.pass === SMTP_PASS), 'logged in with the configured account');
      assert.match(message.headers.from, /no-reply@example\.test/);
      assert.equal(message.headers.subject, 'Reset your Aesthetic Clinic Hub password');
      assert.match(message.text, /expires in 30 minutes/);
      assert.match(message.text, /did not ask for this, you can ignore this email/);
      assert.doesNotMatch(message.text, /Nouf/i, 'no account details beyond the address it was sent to');
      const token = tokenIn(message.text);
      assert.ok(token, 'the link carries the token in the fragment');
      assert.match(message.text, /http:\/\/localhost:5173\/reset-password#token=/, 'built from APP_URL / CLIENT_ORIGINS, never the request Host');
      assert.match(logs, /accepted by the SMTP server/);
      for (const secret of [token, '/reset-password#', SMTP_PASS, 'nouf.b@mail.sa']) assert.ok(!logs.includes(secret), `logs must not contain ${secret.slice(0, 12)}…`);
      assert.equal((await app.reset(token, 'Smtp-reset-pass-4')).status, 200);
      assert.equal((await app.reset(token, 'Smtp-reset-pass-5')).status, 400, 'single use');
    } finally {
      await app.close();
    }
  });

  it('gives an unknown address the same answer and sends nothing', async () => {
    const app = await smtpApp();
    smtp.messages.length = 0;
    try {
      const known = await app.forgot('reema.h@mail.sa');
      const unknown = await app.forgot('nobody@nowhere.sa');
      await settleDeliveries();
      assert.equal(unknown.status, known.status);
      assert.deepEqual(unknown.body, known.body, 'identical answers');
      assert.equal(smtp.messages.length, 1, 'only the real account got an e-mail');
    } finally {
      await app.close();
    }
  });

  it('answers before the mail server replies (the timing does not reveal accounts or mail-server state)', async () => {
    const app = await smtpApp();
    smtp.messages.length = 0;
    smtp.greetingDelayMs = 1500;
    try {
      const started = Date.now();
      const result = await app.forgot('sarah.g@mail.sa');
      const elapsed = Date.now() - started;
      assert.equal(result.status, 200);
      assert.ok(elapsed < 1000, `answered in ${elapsed} ms, before the 1.5 s SMTP greeting`);
      await settleDeliveries();
      assert.equal(smtp.messages.length, 1, 'the e-mail is still sent afterwards');
    } finally {
      smtp.greetingDelayMs = 0;
      await app.close();
    }
  });

  it('a rejected recipient: same answer, the unusable token is removed, and a new request works at once', async () => {
    const app = await smtpApp();
    smtp.messages.length = 0;
    smtp.rejectRecipients = true;
    try {
      const { result, logs } = await capturingLogs(() => app.forgot('hessa.o@mail.sa'));
      assert.equal(result.status, 200);
      assert.equal(result.body.data.delivery, 'email', 'nothing in the answer depends on the outcome');
      assert.equal(await storedToken('hessa.o@mail.sa'), undefined, 'no token is left behind');
      assert.match(logs, /rejected by the SMTP server|not sent/);
      assert.ok(!logs.includes('hessa.o@mail.sa'), 'the address is not logged');
      smtp.rejectRecipients = false;
      await app.forgot('hessa.o@mail.sa');
      await settleDeliveries();
      assert.equal(smtp.messages.length, 1, 'retry right away (no cooldown from the failed attempt)');
      assert.ok(await storedToken('hessa.o@mail.sa'));
    } finally {
      smtp.rejectRecipients = false;
      await app.close();
    }
  });

  it('an unreachable SMTP server: same answer, token removed, error code logged without details', async () => {
    const closed = createServer();
    await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const deadPort = closed.address().port;
    await new Promise((resolve) => closed.close(resolve));
    const app = await smtpApp({ SMTP_PORT: String(deadPort) });
    try {
      const { result, logs } = await capturingLogs(() => app.forgot('lulwa.k@mail.sa'));
      assert.equal(result.status, 200);
      assert.equal(await storedToken('lulwa.k@mail.sa'), undefined);
      assert.match(logs, /"code":"(ECONNECTION|ESOCKET)"/);
      assert.ok(!logs.includes(SMTP_PASS));
    } finally {
      await app.close();
    }
  });

  it('refuses to send without encryption when TLS is required (the default)', async () => {
    const app = await smtpApp({ SMTP_REQUIRE_TLS: 'true' });
    smtp.messages.length = 0;
    try {
      const { logs } = await capturingLogs(() => app.forgot('danah.d@mail.sa'));
      assert.equal(smtp.messages.length, 0, 'the server offers no STARTTLS, so nothing was sent in clear text');
      assert.equal(await storedToken('danah.d@mail.sa'), undefined);
      assert.match(logs, /password reset email not sent/);
    } finally {
      await app.close();
    }
  });
});
