import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { connectDatabase } from '../src/db/connection.js';
import { seedDatabase } from '../seed/seedDatabase.js';

export const TEST_PASSWORD = 'Test-Pass-2026';
export const CLIENT_ORIGIN = 'http://localhost:5173';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Test database URI: MONGODB_URI_TEST, or MONGODB_URI with "_test" appended
 * to the database name. Refuses any database not ending in "_test", because
 * the suite wipes and reseeds it — and, unless MONGODB_URI_TEST names one
 * deliberately, any server other than this machine (a MONGODB_URI pointing at
 * a shared or hosted cluster must not receive a throwaway test database).
 */
export function testDatabaseUri() {
  const base = process.env.MONGODB_URI_TEST ?? process.env.MONGODB_URI;
  if (!base) throw new Error('Set MONGODB_URI_TEST (or MONGODB_URI) to run the API tests.');
  const url = new URL(base);
  if (!process.env.MONGODB_URI_TEST && (url.protocol !== 'mongodb:' || !LOCAL_HOSTS.has(url.hostname))) {
    throw new Error('MONGODB_URI points at another server: set MONGODB_URI_TEST to a disposable database whose name ends with "_test" to run the API tests there.');
  }
  const name = url.pathname.replace(/^\//, '') || 'aesthetic_clinic_hub';
  if (!process.env.MONGODB_URI_TEST) url.pathname = `/${name.endsWith('_test') ? name : `${name}_test`}`;
  if (!url.pathname.endsWith('_test')) throw new Error(`Refusing to run tests against "${url.pathname.slice(1)}": the database name must end with "_test".`);
  return url.toString();
}

export function testConfig(overrides = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: testDatabaseUri(),
    JWT_SECRET: randomBytes(48).toString('base64url'),
    CLIENT_ORIGINS: CLIENT_ORIGIN,
    ...overrides,
  });
}

/** Connects, reseeds the test database and listens on a random port. */
export async function startTestServer() {
  const config = testConfig();
  await connectDatabase(config.mongo, { autoIndex: false });
  const { problems } = await seedDatabase({ password: TEST_PASSWORD, reuseHash: true, reset: true });
  if (problems.length) throw new Error(`Seed has broken references: ${problems.join(', ')}`);
  const server = createApp(config).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    config,
    baseUrl,
    api: (path, options) => request(baseUrl, path, options),
    async stop() {
      await new Promise((resolve) => server.close(resolve));
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    },
  };
}

/** Minimal HTTP client: JSON in/out, cookies passed explicitly, Origin defaults to the front-end. */
export async function request(baseUrl, path, { method = 'GET', body, cookie, origin = CLIENT_ORIGIN, headers = {}, rawBody } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined || rawBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(origin ? { Origin: origin } : {}),
      ...headers,
    },
    body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  const setCookie = response.headers.getSetCookie?.() ?? [];
  const session = setCookie.find((value) => value.startsWith('ach_session='));
  return { status: response.status, body: json, text, headers: response.headers, setCookie: session ?? null, cookie: session ? session.split(';')[0] : null };
}

/** Signs in through the API and returns the session cookie ("ach_session=…"). */
export async function signIn(api, identifier, { portal = 'patient', password = TEST_PASSWORD, remember = true } = {}) {
  const result = await api('/api/auth/login', { method: 'POST', body: { identifier, password, portal, remember } });
  if (result.status !== 200) throw new Error(`Sign-in failed for ${identifier}: ${result.status} ${result.text}`);
  return result.cookie;
}

/** Fails if any credential material appears anywhere in a response. */
export function assertNoSecrets(assert, payload) {
  const text = JSON.stringify(payload);
  for (const marker of ['passwordHash', 'tokenVersion', 'passwordReset', 'scrypt$', '$argon2', 'isDemo', '"password"']) {
    assert.ok(!text.includes(marker), `response leaked "${marker}"`);
  }
}
