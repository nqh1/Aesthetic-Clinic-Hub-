import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { rateLimit } from '../src/middleware/security.js';
import { CLIENT_ORIGIN, request, startTestServer, TEST_PASSWORD, testDatabaseUri } from './helpers.js';

/**
 * Production-readiness checks (SEC-3, SEC-5, REL-1/REL-3): the app as it runs
 * with NODE_ENV=production settings, session expiry, rate limiting behind a
 * proxy, credential-free logs, and graceful shutdown of the real server process.
 */
let ctx;
const SERVER_ENTRY = fileURLToPath(new URL('../src/server.js', import.meta.url));
const STRONG_SECRET = 'r'.repeat(48);

/** An app built from production settings, sharing the test database connection. */
async function productionApp(extra = {}) {
  const config = loadConfig({ NODE_ENV: 'production', MONGODB_URI: testDatabaseUri(), JWT_SECRET: STRONG_SECRET, CLIENT_ORIGINS: CLIENT_ORIGIN, ...extra });
  const server = createApp(config).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { config, api: (path, options) => request(baseUrl, path, options), close: () => new Promise((resolve) => server.close(resolve)) };
}

async function captureOutput(fn) {
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  const lines = [];
  process.stdout.write = (chunk, ...rest) => (lines.push(String(chunk)), out(chunk, ...rest));
  process.stderr.write = (chunk, ...rest) => (lines.push(String(chunk)), err(chunk, ...rest));
  try {
    await fn();
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
  return lines.join('');
}

before(async () => {
  ctx = await startTestServer();
});
after(() => ctx?.stop());

describe('production settings (SEC-3, SEC-5)', () => {
  it('issues Secure, HttpOnly, SameSite=Lax session cookies and HTTPS-only headers', async () => {
    const app = await productionApp();
    try {
      const login = await app.api('/api/auth/login', { method: 'POST', body: { identifier: 'sara@demo.sa', password: TEST_PASSWORD } });
      assert.equal(login.status, 200, login.text);
      const cookie = login.setCookie;
      for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(cookie.includes(flag), `cookie has ${flag}: ${cookie}`);
      const health = await app.api('/api/health');
      assert.match(health.headers.get('strict-transport-security'), /max-age=\d{8,}; includeSubDomains/, 'HSTS tells browsers to use HTTPS only');
      assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(health.headers.get('x-frame-options'), 'SAMEORIGIN');
      assert.equal(health.headers.get('x-powered-by'), null);
      assert.equal(health.body.data.environment, 'production');
    } finally {
      await app.close();
    }
  });

  it('refuses unsafe production configuration', () => {
    const base = { NODE_ENV: 'production', MONGODB_URI: testDatabaseUri(), JWT_SECRET: STRONG_SECRET };
    assert.throws(() => loadConfig({ ...base, COOKIE_SECURE: 'false' }), /COOKIE_SECURE must be true/);
    assert.throws(() => loadConfig({ ...base, PASSWORD_RESET_DELIVERY: 'log' }), /production logs/);
    assert.throws(() => loadConfig({ ...base, JWT_SECRET: 'replace-with-a-long-random-secret-of-at-least-32-characters' }), /placeholder/);
  });

  it('answers password-reset requests with 503 while no delivery provider exists', async () => {
    const app = await productionApp();
    try {
      const result = await app.api('/api/auth/forgot-password', { method: 'POST', body: { email: 'sara@demo.sa' } });
      assert.equal(result.status, 503);
      assert.equal(result.body.code, 'RESET_UNAVAILABLE');
      const unknown = await app.api('/api/auth/forgot-password', { method: 'POST', body: { email: 'nobody@nowhere.sa' } });
      assert.deepEqual(unknown.body.message, result.body.message, 'same answer for unknown addresses');
    } finally {
      await app.close();
    }
  });

  it('rejects expired sessions (SEC-5)', async () => {
    const expired = jwt.sign({ sub: 'usr-sara-al-muqrin', tv: 0 }, ctx.config.auth.jwtSecret, { algorithm: 'HS256', issuer: 'aesthetic-clinic-hub', expiresIn: -60 });
    const result = await ctx.api('/api/auth/me', { cookie: `ach_session=${expired}` });
    assert.equal(result.status, 401);
    assert.match(result.setCookie ?? '', /ach_session=;/, 'the stale cookie is cleared');
  });

  it('keeps passwords, cookies and tokens out of the logs', async () => {
    const app = await productionApp({ LOG_REQUESTS: 'true' });
    let sessionCookie;
    const logs = await captureOutput(async () => {
      const login = await app.api('/api/auth/login', { method: 'POST', body: { identifier: 'sara@demo.sa', password: TEST_PASSWORD } });
      sessionCookie = login.cookie;
      await app.api('/api/auth/me', { cookie: sessionCookie });
      await app.api('/api/auth/login', { method: 'POST', body: { identifier: 'sara@demo.sa', password: 'Wrong-pass-1' } });
      await app.api('/api/auth/forgot-password', { method: 'POST', body: { email: 'sara@demo.sa' } });
      await app.api('/api/auth/reset-password', { method: 'POST', body: { token: 'x'.repeat(43), password: 'Whatever-pass-1' } });
    });
    await app.close();
    assert.ok(logs.includes('"path":"/api/auth/login"'), 'requests are logged');
    for (const secret of [TEST_PASSWORD, 'Wrong-pass-1', 'Whatever-pass-1', sessionCookie.split('=')[1], 'x'.repeat(43), 'ach_session']) {
      assert.ok(!logs.includes(secret), `logs must not contain ${secret.slice(0, 12)}…`);
    }
  });
});

describe('rate limiting behind a proxy', () => {
  async function limitedApp(trustProxy) {
    const app = express();
    app.set('trust proxy', trustProxy);
    app.post('/login', rateLimit({ windowMs: 60_000, max: 2, keyPrefix: 'proxy-test' }), (_req, res) => res.json({ ok: true }));
    app.use((error, _req, res, _next) => res.status(error.status ?? 500).json({ code: error.code }));
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const url = `http://127.0.0.1:${server.address().port}/login`;
    const hit = (forwardedFor) => fetch(url, { method: 'POST', headers: forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {} }).then((r) => r.status);
    return { hit, close: () => new Promise((resolve) => server.close(resolve)) };
  }

  it('with TRUST_PROXY=1 counts each real client separately', async () => {
    const app = await limitedApp(1);
    try {
      assert.deepEqual([await app.hit('203.0.113.1'), await app.hit('203.0.113.1'), await app.hit('203.0.113.1')], [200, 200, 429]);
      assert.equal(await app.hit('203.0.113.2'), 200, 'another client behind the same proxy has its own budget');
    } finally {
      await app.close();
    }
  });

  it('with TRUST_PROXY=0 a forged X-Forwarded-For cannot buy a fresh budget', async () => {
    const app = await limitedApp(0);
    try {
      assert.deepEqual([await app.hit('198.51.100.1'), await app.hit('198.51.100.2'), await app.hit('198.51.100.3')], [200, 200, 429]);
    } finally {
      await app.close();
    }
  });
});

describe('process lifecycle (REL-1)', () => {
  it('shuts down cleanly on SIGTERM and closes the database connection', async () => {
    const port = 5600 + Math.floor(Math.random() * 300);
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      env: { PATH: process.env.PATH, NODE_ENV: 'development', MONGODB_URI: testDatabaseUri(), JWT_SECRET: STRONG_SECRET, PORT: String(port), LOG_REQUESTS: 'false' },
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    for (let i = 0; i < 50 && !output.includes('Listening'); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(output.includes('Listening'), output);
    const health = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { Connection: 'keep-alive' } });
    assert.equal(health.status, 200);
    const started = Date.now();
    child.kill('SIGTERM');
    const code = await exited;
    assert.equal(code, 0, output);
    assert.ok(Date.now() - started < 5000, 'stops within 5 s');
    assert.match(output, /SIGTERM received — shutting down/);
  });
});
