import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig, redactMongoUri } from '../src/config/env.js';

const SERVER_ENTRY = fileURLToPath(new URL('../src/server.js', import.meta.url));
const GOOD = { MONGODB_URI: 'mongodb://127.0.0.1:27017/x_test', JWT_SECRET: 'x'.repeat(40) };

/** Runs src/server.js with only the given environment; resolves { code, output }. */
function runServer(env, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER_ENTRY], { env: { PATH: process.env.PATH, ...env } });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

describe('configuration', () => {
  it('lists every missing required variable', () => {
    assert.throws(
      () => loadConfig({}),
      (error) => error instanceof ConfigError && error.problems.some((p) => p.startsWith('MONGODB_URI')) && error.problems.some((p) => p.startsWith('JWT_SECRET')),
    );
  });

  it('rejects malformed values with clear messages', () => {
    assert.throws(() => loadConfig({ ...GOOD, MONGODB_URI: 'http://localhost/db' }), /MONGODB_URI must be a mongodb:\/\/ or mongodb\+srv:\/\/ connection string/);
    assert.throws(() => loadConfig({ ...GOOD, JWT_SECRET: 'short' }), /JWT_SECRET must be at least 32 characters/);
    assert.throws(() => loadConfig({ ...GOOD, PORT: 'abc' }), /PORT/);
    assert.throws(() => loadConfig({ ...GOOD, CLIENT_ORIGINS: 'not a url' }), /CLIENT_ORIGINS/);
    assert.throws(() => loadConfig({ ...GOOD, COOKIE_SAME_SITE: 'none' }), /COOKIE_SAME_SITE=none requires COOKIE_SECURE=true/);
  });

  it('applies production safeguards', () => {
    assert.throws(() => loadConfig({ ...GOOD, NODE_ENV: 'production', JWT_SECRET: 'replace-with-a-long-random-secret-of-at-least-32-characters' }), /placeholder/);
    assert.throws(() => loadConfig({ ...GOOD, NODE_ENV: 'production', COOKIE_SECURE: 'false' }), /COOKIE_SECURE must be true in production/);
    assert.equal(loadConfig({ ...GOOD, NODE_ENV: 'production' }).cookies.secure, true);
    assert.throws(() => loadConfig({ ...GOOD, NODE_ENV: 'production', PASSWORD_RESET_DELIVERY: 'log' }), /would write reset links to production logs/);
    assert.equal(loadConfig({ ...GOOD, NODE_ENV: 'production' }).passwordReset.delivery, 'disabled', 'no fake e-mail in production');
    assert.equal(loadConfig(GOOD).passwordReset.ttlMs, 30 * 60_000);
    assert.equal(loadConfig({ ...GOOD, NODE_ENV: 'production' }).auth.allowDemoAccounts, false, 'seeded demo accounts never sign in on production');
    assert.equal(loadConfig(GOOD).auth.allowDemoAccounts, true);
  });

  it('keeps reset links out of logs in every environment', () => {
    // Development writes messages to the owner-only outbox; "log" is only an alias of it now.
    assert.equal(loadConfig(GOOD).passwordReset.delivery, 'outbox');
    const legacy = loadConfig({ ...GOOD, PASSWORD_RESET_DELIVERY: 'log' }).passwordReset;
    assert.equal(legacy.delivery, 'outbox');
    assert.equal(legacy.deprecatedLogSetting, true);
    assert.match(loadConfig(GOOD).passwordReset.outboxDir, /[/\\]server[/\\]\.dev-outbox$/);
    // Tests read links from memory; that channel exists only under NODE_ENV=test.
    assert.equal(loadConfig({ ...GOOD, NODE_ENV: 'test' }).passwordReset.delivery, 'memory');
    assert.throws(() => loadConfig({ ...GOOD, PASSWORD_RESET_DELIVERY: 'memory' }), /automated tests only/);
    for (const delivery of ['outbox', 'memory']) {
      assert.throws(() => loadConfig({ ...GOOD, NODE_ENV: 'production', PASSWORD_RESET_DELIVERY: delivery }), /development only/);
    }
    assert.throws(() => loadConfig({ ...GOOD, PASSWORD_RESET_DELIVERY: 'email' }), /PASSWORD_RESET_DELIVERY/, 'no e-mail channel exists yet');
  });

  it('sessions: 60-day inactivity timeout (approved policy) distinct from the absolute lifetime', () => {
    const config = loadConfig(GOOD);
    assert.equal(config.auth.idleTimeoutMs, 60 * 86_400_000);
    assert.equal(config.auth.rememberMeTtlMs, 90 * 86_400_000, 'longer than the inactivity timeout, so the 60-day rule can apply');
    assert.equal(config.auth.sessionTtlMs, 12 * 3_600_000);
    assert.deepEqual(config.warnings, []);
    assert.match(loadConfig({ ...GOOD, REMEMBER_ME_DAYS: '30' }).warnings.join(), /inactivity timeout can apply/, 'a shorter absolute lifetime is flagged');
  });

  it('SMTP: validates the settings, keeps TLS and certificate checks, and never echoes credentials', () => {
    const SMTP = { PASSWORD_RESET_DELIVERY: 'smtp', SMTP_HOST: 'smtp.example.test', SMTP_PORT: '587', SMTP_FROM: 'Clinic Hub <no-reply@example.test>', SMTP_USER: 'mailer', SMTP_PASS: 'hunter2-secret' };
    const config = loadConfig({ ...GOOD, ...SMTP });
    assert.equal(config.passwordReset.delivery, 'smtp');
    assert.deepEqual({ ...config.smtp, pass: '…' }, { host: 'smtp.example.test', port: 587, secure: false, requireTls: true, user: 'mailer', pass: '…', from: SMTP.SMTP_FROM, timeoutMs: 10_000 });
    assert.throws(() => loadConfig({ ...GOOD, PASSWORD_RESET_DELIVERY: 'smtp' }), (error) => ['SMTP_HOST', 'SMTP_PORT', 'SMTP_FROM'].every((name) => error.problems.some((p) => p.startsWith(name))));
    assert.throws(() => loadConfig({ ...GOOD, ...SMTP, SMTP_PASS: '' }), /SMTP_USER and SMTP_PASS must be set together/);
    assert.throws(() => loadConfig({ ...GOOD, ...SMTP, SMTP_FROM: 'not an address' }), /SMTP_FROM must be an e-mail address/);
    const production = { ...GOOD, ...SMTP, NODE_ENV: 'production', JWT_SECRET: 'p'.repeat(48) };
    assert.throws(() => loadConfig(production), /APP_URL is required in production/);
    assert.throws(() => loadConfig({ ...production, APP_URL: 'http://clinichub.example.test' }), /APP_URL must be an https:\/\/ address/);
    assert.throws(() => loadConfig({ ...production, APP_URL: 'https://clinichub.example.test', SMTP_REQUIRE_TLS: 'false' }), /SMTP_REQUIRE_TLS=false is not allowed in production/);
    assert.equal(loadConfig({ ...production, APP_URL: 'https://clinichub.example.test' }).passwordReset.delivery, 'smtp', 'SMTP is the production delivery channel');
    assert.equal(loadConfig({ ...production, APP_URL: 'https://clinichub.example.test', SMTP_SECURE: 'true', SMTP_REQUIRE_TLS: 'false' }).smtp.secure, true, 'implicit TLS needs no STARTTLS');
    assert.throws(() => loadConfig({ ...GOOD, APP_URL: 'https://clinichub.example.test/?x=1' }), /without a query or fragment/);
    try {
      loadConfig({ ...production, SMTP_REQUIRE_TLS: 'false' });
    } catch (error) {
      assert.ok(!error.message.includes('hunter2-secret'), 'configuration errors never print the SMTP password');
    }
  });

  it('rate limits: shared MongoDB counters by default in production, in-memory elsewhere', () => {
    assert.equal(loadConfig(GOOD).rateLimit.store, 'memory');
    assert.equal(loadConfig({ ...GOOD, NODE_ENV: 'production', JWT_SECRET: 'p'.repeat(48) }).rateLimit.store, 'mongodb');
    assert.equal(loadConfig({ ...GOOD, RATE_LIMIT_STORE: 'mongodb' }).rateLimit.store, 'mongodb');
    assert.throws(() => loadConfig({ ...GOOD, RATE_LIMIT_STORE: 'redis' }), /RATE_LIMIT_STORE/);
  });

  it('parses a valid configuration with defaults', () => {
    const config = loadConfig(GOOD);
    assert.equal(config.port, 5000);
    assert.deepEqual(config.clientOrigins, ['http://localhost:5173']);
    assert.equal(config.cookies.secure, false);
    assert.equal(config.cookies.sameSite, 'lax');
  });

  it('masks credentials in logged connection strings', () => {
    assert.equal(redactMongoUri('mongodb+srv://app:s3cret@cluster0.example.net/db'), 'mongodb+srv://app:****@cluster0.example.net/db');
  });

  it('the server refuses to start with invalid configuration', async () => {
    const { code, output } = await runServer({ MONGODB_URI: 'nope', JWT_SECRET: 'short' });
    assert.equal(code, 1);
    assert.match(output, /Invalid server configuration/);
    assert.match(output, /MONGODB_URI/);
    assert.match(output, /JWT_SECRET/);
  });

  it('the server exits with a clear error when MongoDB is unreachable', async () => {
    const { code, output } = await runServer({ ...GOOD, MONGODB_URI: 'mongodb://127.0.0.1:1/unreachable_test', MONGODB_SERVER_SELECTION_TIMEOUT_MS: '800', PORT: '5999' });
    assert.equal(code, 1);
    assert.match(output, /Could not connect to MongoDB/);
  });
});
