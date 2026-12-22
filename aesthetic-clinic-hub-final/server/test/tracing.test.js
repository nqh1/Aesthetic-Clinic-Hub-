import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { logger } from '../src/utils/logger.js';
import { runWithContext } from '../src/utils/requestContext.js';
import { request, startTestServer, testConfig } from './helpers.js';

/** MTN-3: request identifiers in responses and structured logs. */
let ctx;

/** Captures stdout+stderr lines written while `fn` runs. */
async function capture(fn) {
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  const lines = [];
  process.stdout.write = (chunk, ...rest) => (lines.push(String(chunk)), out(chunk, ...rest));
  process.stderr.write = (chunk, ...rest) => (lines.push(String(chunk)), err(chunk, ...rest));
  try {
    await fn();
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
  return lines.map((line) => line.trim()).filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));
}

before(async () => {
  ctx = await startTestServer();
});
after(() => ctx?.stop());

describe('request ids (MTN-3)', () => {
  it('gives every response an id, accepts a well-formed client id and replaces anything else', async () => {
    const plain = await ctx.api('/api/health');
    assert.match(plain.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
    const traced = await ctx.api('/api/health', { headers: { 'X-Request-Id': 'lb-2026-10-16-abc123' } });
    assert.equal(traced.headers.get('x-request-id'), 'lb-2026-10-16-abc123');
    for (const bad of ['short', 'has spaces in it', 'x'.repeat(65), 'quote"inject']) {
      const result = await ctx.api('/api/health', { headers: { 'X-Request-Id': bad } });
      assert.notEqual(result.headers.get('x-request-id'), bad);
      assert.match(result.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
    }
    const missing = await ctx.api('/api/no-such-endpoint');
    assert.equal(missing.body.requestId, missing.headers.get('x-request-id'), 'error responses quote it');
  });

  it('writes one structured access-log line per request, with the id and without the query string', async () => {
    const server = createApp(testConfig({ LOG_REQUESTS: 'true' })).listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      let response;
      const logs = await capture(async () => {
        response = await request(`http://127.0.0.1:${server.address().port}`, '/api/clinics?q=private-search-text&pageSize=1');
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      const line = logs.find((log) => log.msg === 'request');
      assert.ok(line, 'an access-log line');
      assert.equal(line.requestId, response.headers.get('x-request-id'));
      assert.equal(line.path, '/api/clinics');
      assert.equal(line.status, 200);
      assert.ok(!JSON.stringify(logs).includes('private-search-text'), 'search text is not logged');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('carries the id into log lines written deep inside a request, and masks secret-looking fields', async () => {
    const logs = await capture(async () => {
      runWithContext({ requestId: 'req-test-0001' }, () => logger.warn('inside a service', { password: 'hunter2', resetToken: 'abc', cookie: 'ach_session=x', clinicId: 'dermaart' }));
    });
    const line = logs.find((log) => log.msg === 'inside a service');
    assert.equal(line.requestId, 'req-test-0001');
    assert.equal(line.level, 'warn');
    assert.equal(line.password, '[redacted]');
    assert.equal(line.resetToken, '[redacted]');
    assert.equal(line.cookie, '[redacted]');
    assert.equal(line.clinicId, 'dermaart');
  });
});
