import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import express from 'express';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { memoryStore, mongoStore, rateLimit } from '../src/middleware/security.js';
import { RateLimitCounter } from '../src/models/index.js';
import { setNow } from '../src/utils/clock.js';
import { startTestServer } from './helpers.js';

/**
 * Rate limiting for several API instances (Phase 7): with RATE_LIMIT_STORE=mongodb
 * the counters live in MongoDB, so two instances behind a load balancer share one
 * budget per client. Behaviour must match the in-memory store.
 */
let ctx;
const servers = [];

before(async () => {
  ctx = await startTestServer();
});
afterEach(() => setNow(null));
after(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  await ctx?.stop();
});

/** One "API instance": its own Express app and limiter, with the given store. */
async function instance(store, { trustProxy = 1, max = 2, windowMs = 60_000, keyPrefix = 'shared-test' } = {}) {
  const app = express();
  app.set('trust proxy', trustProxy);
  app.locals.config = { isTest: true };
  app.post('/login', rateLimit({ windowMs, max, keyPrefix, store }), (_req, res) => res.json({ success: true }));
  app.use(errorHandler);
  const server = app.listen(0);
  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/login`;
  return async (client) => {
    const response = await fetch(url, { method: 'POST', headers: client ? { 'X-Forwarded-For': client } : {} });
    return { status: response.status, retryAfter: response.headers.get('retry-after'), body: await response.json() };
  };
}

describe('shared rate limiting (MongoDB store)', () => {
  it('two instances share one budget per client', async () => {
    const a = await instance(mongoStore(), { keyPrefix: 'two-instances' });
    const b = await instance(mongoStore(), { keyPrefix: 'two-instances' });
    const statuses = [(await a('203.0.113.10')).status, (await b('203.0.113.10')).status, (await a('203.0.113.10')).status];
    assert.deepEqual(statuses, [200, 200, 429], 'the third request is refused although each instance saw at most two');
    assert.equal((await b('203.0.113.11')).status, 200, 'another client has its own budget');
    const counter = await RateLimitCounter.findById('two-instances:203.0.113.10').lean();
    assert.equal(counter.count, 3);
    assert.ok(counter.expiresAt > new Date(), 'a TTL index removes the counter after its window');
  });

  it('separate memory stores do NOT share (why multi-instance deployments need the MongoDB store)', async () => {
    const a = await instance(memoryStore(), { keyPrefix: 'memory-pair' });
    const b = await instance(memoryStore(), { keyPrefix: 'memory-pair' });
    assert.deepEqual([(await a('198.51.100.7')).status, (await b('198.51.100.7')).status, (await a('198.51.100.7')).status, (await b('198.51.100.7')).status], [200, 200, 200, 200]);
  });

  it('answers 429 in the standard envelope with Retry-After, and opens a new window afterwards', async () => {
    const t0 = Date.now();
    setNow(t0);
    const hit = await instance(mongoStore(), { keyPrefix: 'window-reset', max: 1 });
    assert.equal((await hit('192.0.2.50')).status, 200);
    const refused = await hit('192.0.2.50');
    assert.equal(refused.status, 429);
    assert.equal(refused.body.code, 'RATE_LIMITED');
    assert.equal(refused.body.success, false);
    assert.ok(Number(refused.retryAfter) > 0 && Number(refused.retryAfter) <= 60);
    setNow(t0 + 61_000);
    assert.equal((await hit('192.0.2.50')).status, 200, 'a new window after 60 s');
  });

  it('keeps proxy handling: with TRUST_PROXY=0 a forged X-Forwarded-For cannot buy a fresh budget', async () => {
    const hit = await instance(mongoStore(), { keyPrefix: 'no-proxy', trustProxy: 0 });
    assert.deepEqual([(await hit('10.9.9.1')).status, (await hit('10.9.9.2')).status, (await hit('10.9.9.3')).status], [200, 200, 429]);
  });

  it('counts concurrent requests exactly (one atomic update per request)', async () => {
    const hit = await instance(mongoStore(), { keyPrefix: 'concurrent', max: 5 });
    const statuses = await Promise.all(Array.from({ length: 12 }, () => hit('203.0.113.99').then((r) => r.status)));
    assert.equal(statuses.filter((status) => status === 200).length, 5);
    assert.equal(statuses.filter((status) => status === 429).length, 7);
  });
});
