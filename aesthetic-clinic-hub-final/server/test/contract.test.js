import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config/env.js';
import { createApiRouter } from '../src/routes/index.js';
import { listRoutes } from '../src/routes/inventory.js';

/**
 * Frontend ↔ API contract: every `http()` call in src/services/*.js must hit
 * a route of the live router with the same method, and every route except the
 * health checks must be used by the frontend. (A matching path proves the call
 * reaches a handler — the behaviour itself is covered by the other suites.)
 */
const SERVICES = new URL('../../src/services/', import.meta.url);
const config = loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://127.0.0.1:27017/contract_test', JWT_SECRET: 'contract-test-only-'.repeat(3) });
const routes = listRoutes(createApiRouter(config)).map((route) => ({ ...route, path: route.path.replace(/^\/api/, '') }));

/** Every http('/path', { method }) call: path parameters (${…}) become ':param'. */
async function frontendCalls() {
  const calls = [];
  for (const file of (await readdir(SERVICES)).filter((name) => name.endsWith('Service.js'))) {
    const source = await readFile(new URL(file, SERVICES), 'utf8');
    for (let index = source.indexOf('http('); index !== -1; index = source.indexOf('http(', index + 5)) {
      let cursor = index + 5;
      while (/\s/.test(source[cursor])) cursor += 1;
      const quote = source[cursor];
      assert.ok(["'", '`'].includes(quote), `${file}: http() needs a literal path (found "${source.slice(index, index + 40)}")`);
      const end = source.indexOf(quote, cursor + 1);
      const path = source.slice(cursor + 1, end).replace(/\$\{[^}]+\}/g, ':param');
      let depth = 1;
      let close = end + 1;
      for (; close < source.length && depth > 0; close += 1) {
        if (source[close] === '(') depth += 1;
        if (source[close] === ')') depth -= 1;
      }
      const method = /method:\s*'([A-Z]+)'/.exec(source.slice(end, close))?.[1] ?? 'GET';
      calls.push({ file, method, path });
    }
  }
  return calls;
}

/** Route patterns match literal segments exactly; a call's ':param' only matches a route parameter. */
function matches(route, call) {
  const a = route.path.split('/');
  const b = call.path.split('/');
  if (route.method !== call.method || a.length !== b.length) return false;
  return a.every((segment, i) => (segment.startsWith(':') ? true : b[i] === segment));
}

describe('frontend ↔ API contract', () => {
  it('maps all 80 frontend calls to 80 distinct API routes; only the health checks are API-only', async () => {
    const calls = await frontendCalls();
    assert.equal(calls.length, 80, 'update docs/backend-mapping.md when service calls change');
    const used = new Set();
    const unmatched = [];
    for (const call of calls) {
      // Most specific route first: literal segments beat parameters (/clinics/stats before /clinics/:id).
      const candidates = routes.filter((route) => matches(route, call)).sort((x, y) => y.path.split('/').filter((s) => !s.startsWith(':')).length - x.path.split('/').filter((s) => !s.startsWith(':')).length);
      if (!candidates.length) unmatched.push(`${call.file}: ${call.method} ${call.path}`);
      else used.add(`${candidates[0].method} ${candidates[0].path}`);
    }
    assert.deepEqual(unmatched, [], 'every call reaches a route');
    assert.equal(used.size, 80, 'no two calls share a route');
    const apiOnly = routes.map((route) => `${route.method} ${route.path}`).filter((key) => !used.has(key));
    assert.deepEqual(apiOnly, ['GET /health', 'GET /health/db']);
  });
});
