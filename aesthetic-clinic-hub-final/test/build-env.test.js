import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkFrontendEnv } from '../config/build-env.js';

/**
 * Production-build safety (Phase 6 §9): a production build must use the real
 * API and never ship demo accounts or mock data; the demo build keeps them on
 * purpose; the development server keeps mock data as its default.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VITE = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const API = { VITE_USE_MOCK_API: 'false', VITE_API_BASE_URL: '/api', VITE_API_DOMAINS: '' };
/** Strings that exist only in the mock data and demo tools. */
const DEMO_MARKERS = ['sara@demo.sa', 'manager@dermaart.sa', 'Aesthetic@2026', 'ach.mockdb', '__resetMockData', 'Demo accounts (mock data)'];

const check = (command, mode, env) => checkFrontendEnv({ command, mode, env });
const outDirs = [];

/** Runs `vite build` with exactly these VITE_* values (process variables override any local .env file). */
async function viteBuild(env, mode = 'production') {
  const outDir = await mkdtemp(path.join(tmpdir(), 'ach-build-'));
  outDirs.push(outDir);
  const child = spawn(process.execPath, [VITE, 'build', '--mode', mode, '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, VITE_USE_MOCK_API: '', VITE_API_BASE_URL: '', VITE_API_DOMAINS: '', ...env },
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const code = await new Promise((resolve) => child.on('exit', resolve));
  return { code, output, outDir };
}

async function bundleText(outDir) {
  const assets = path.join(outDir, 'assets');
  const files = (await readdir(assets)).filter((name) => name.endsWith('.js'));
  return (await Promise.all(files.map((name) => readFile(path.join(assets, name), 'utf8')))).join('\n');
}

after(() => Promise.all(outDirs.map((dir) => rm(dir, { recursive: true, force: true }))));

describe('frontend configuration rules (config/build-env.js)', () => {
  it('development server: mock data stays the default, any domain mix is allowed', () => {
    assert.deepEqual(check('serve', 'development', {}), []);
    assert.deepEqual(check('serve', 'development', { VITE_USE_MOCK_API: 'true', VITE_API_DOMAINS: 'auth,favorites' }), []);
    assert.deepEqual(check('serve', 'development', { VITE_USE_MOCK_API: 'false' }), []);
  });

  it('production build: refuses missing, mock or contradictory settings', () => {
    assert.match(check('build', 'production', {}).join('\n'), /must use the real API: set VITE_USE_MOCK_API=false \(it is unset, which means mock data\)/);
    assert.match(check('build', 'production', { VITE_USE_MOCK_API: 'true', VITE_API_BASE_URL: '/api' }).join('\n'), /set VITE_USE_MOCK_API=false \(it is "true"\)/);
    assert.match(check('build', 'production', { ...API, VITE_API_DOMAINS: 'auth' }).join('\n'), /VITE_API_DOMAINS mixes mock and API data/);
    assert.match(check('build', 'production', { VITE_USE_MOCK_API: 'false' }).join('\n'), /VITE_API_BASE_URL is required/);
    assert.match(check('build', 'production', { ...API, VITE_API_BASE_URL: 'http://api.example.sa' }).join('\n'), /must use https:\/\//);
    assert.match(check('build', 'production', { ...API, VITE_API_BASE_URL: '//api.example.sa' }).join('\n'), /protocol-relative/);
    assert.match(check('build', 'staging', {}).join('\n'), /must use the real API/, 'any non-demo build mode is a production build');
  });

  it('production build: accepts an explicit API configuration', () => {
    assert.deepEqual(check('build', 'production', API), []);
    assert.deepEqual(check('build', 'production', { ...API, VITE_API_BASE_URL: 'https://api.aestheticclinichub.sa/api' }), []);
    assert.deepEqual(check('build', 'production', { ...API, VITE_API_BASE_URL: 'http://localhost:5050/api' }), [], 'local production-mode testing');
  });

  it('demo build: mock data on purpose, never mixed with the API', () => {
    assert.deepEqual(check('build', 'demo', {}), []);
    assert.match(check('build', 'demo', { VITE_USE_MOCK_API: 'false' }).join('\n'), /demo build .* runs on mock data/);
    assert.match(check('build', 'demo', { VITE_API_DOMAINS: 'auth' }).join('\n'), /cannot mix in live API domains/);
  });

  it('every mode: refuses server secrets with a VITE_ prefix and typos in the mock switch', () => {
    for (const name of ['VITE_JWT_SECRET', 'VITE_MONGODB_URI', 'VITE_SMTP_URL', 'VITE_MAIL_API_KEY', 'VITE_ADMIN_PASSWORD']) {
      assert.match(check('serve', 'development', { [name]: 'x' }).join('\n'), new RegExp(`${name} looks like a server secret`));
    }
    assert.match(check('serve', 'development', { VITE_USE_MOCK_API: 'False' }).join('\n'), /must be "true" or "false"/);
  });
});

describe('vite build (real builds)', () => {
  it('fails clearly and builds nothing when a production build has no API configuration', async () => {
    const { code, output, outDir } = await viteBuild({});
    assert.notEqual(code, 0, 'the build must fail');
    assert.match(output, /Unsafe frontend configuration for the production build — nothing was built/);
    assert.match(output, /VITE_USE_MOCK_API=false/);
    assert.equal(existsSync(path.join(outDir, 'index.html')), false, 'no bundle was written');
  });

  it('fails when a production build asks for mock data', async () => {
    const { code, output } = await viteBuild({ VITE_USE_MOCK_API: 'true', VITE_API_BASE_URL: '/api' });
    assert.notEqual(code, 0);
    assert.match(output, /must use the real API/);
  });

  it('a configured production build ships no demo accounts, demo password or mock database', async () => {
    const { code, output, outDir } = await viteBuild(API);
    assert.equal(code, 0, output);
    const bundle = await bundleText(outDir);
    for (const marker of DEMO_MARKERS) assert.ok(!bundle.includes(marker), `production bundle must not contain "${marker}"`);
    assert.ok(bundle.includes('/auth/login'), 'it calls the API');
  });

  it('the demo build keeps the demo accounts and mock data', async () => {
    const { code, output, outDir } = await viteBuild({}, 'demo');
    assert.equal(code, 0, output);
    const bundle = await bundleText(outDir);
    for (const marker of DEMO_MARKERS) assert.ok(bundle.includes(marker), `demo bundle keeps "${marker}"`);
  });
});
