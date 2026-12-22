import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { originGuard, rateLimit } from '../src/middleware/security.js';
import { hashPassword, verifyPassword } from '../src/utils/password.js';

const run = (middleware, req) => new Promise((resolve) => middleware(req, { set() {} }, (error) => resolve(error ?? null)));

describe('security middleware', () => {
  it('rate-limits repeated attempts per client', async () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 3, keyPrefix: 't' });
    const req = { ip: '203.0.113.7' };
    for (let i = 0; i < 3; i += 1) assert.equal(await run(limiter, req), null);
    const blocked = await run(limiter, req);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.code, 'RATE_LIMITED');
    assert.equal(await run(limiter, { ip: '203.0.113.8' }), null, 'other clients are unaffected');
  });

  it('only checks the Origin of state-changing requests', async () => {
    const guard = originGuard(['http://localhost:5173']);
    const headers = (origin) => ({ get: (name) => (name === 'origin' ? origin : undefined) });
    assert.equal(await run(guard, { method: 'GET', ...headers('https://evil.example') }), null);
    assert.equal(await run(guard, { method: 'POST', ...headers('http://localhost:5173') }), null);
    assert.equal(await run(guard, { method: 'POST', ...headers(undefined) }), null);
    assert.equal((await run(guard, { method: 'DELETE', ...headers('https://evil.example') })).status, 403);
  });
});

describe('password hashing', () => {
  it('stores salted Argon2id hashes (GP1 SEC-2) and verifies them', async () => {
    const first = await hashPassword('Aesthetic@2026');
    const second = await hashPassword('Aesthetic@2026');
    assert.match(first, /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
    assert.notEqual(first, second, 'unique salt per hash');
    assert.equal(await verifyPassword('Aesthetic@2026', first), true);
    assert.equal(await verifyPassword('aesthetic@2026', first), false);
    assert.equal(await verifyPassword('Aesthetic@2026', 'garbage'), false);
    await assert.rejects(hashPassword('short'));
  });
});
