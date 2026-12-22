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
    assert.equal(loadConfig(GOOD).passwordReset.delivery, 'log');
    assert.equal(loadConfig(GOOD).passwordReset.ttlMs, 30 * 60_000);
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
