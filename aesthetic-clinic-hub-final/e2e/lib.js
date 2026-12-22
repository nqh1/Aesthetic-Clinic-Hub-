/**
 * Shared helpers for the browser end-to-end tests: isolated servers (each on
 * a free port, with explicit settings — no .env file is read) and small
 * page utilities. Test tooling only.
 *
 * Safety: the API-mode servers use their own MongoDB database, which must be
 * on this machine and end with "_test" (MONGODB_URI_E2E, default
 * mongodb://127.0.0.1:27017/aesthetic_clinic_hub_e2e_test). It is reset by the
 * seed CLI (with the explicit --confirm) and dropped afterwards.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SERVER = path.join(ROOT, 'server');
const VITE = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
/** Password given to every seeded account in the e2e database (SEED_PASSWORD). */
export const E2E_PASSWORD = 'E2e-Pass-2026';
/** The frontend's documented demo password (mock mode). */
export const DEMO_PASSWORD = 'Aesthetic@2026';
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CHROME =
  process.env.CHROME_PATH ??
  {
    darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    linux: '/usr/bin/google-chrome',
  }[process.platform];

// ── Processes ─────────────────────────────────────────────────────────────

export async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Starts a long-running process; resolves once `ready` matches its output or the URL answers. */
function start(name, args, { cwd = ROOT, env, url, ready }) {
  const child = spawn(process.execPath, args, { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, ...env } });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const stop = () =>
    new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    });
  const started = (async () => {
    for (let i = 0; i < 300; i += 1) {
      if (child.exitCode !== null) throw new Error(`${name} exited (${child.exitCode}):\n${output}`);
      if (ready && ready.test(output)) return;
      if (url) {
        const ok = await fetch(url).then((r) => r.status < 500, () => false);
        if (ok) return;
      }
      await wait(100);
    }
    throw new Error(`${name} did not start in 30 s:\n${output}`);
  })();
  return started.then(() => ({ child, stop, output: () => output }));
}

/** Runs a command to completion; rejects with its output on a non-zero exit. */
function run(name, args, { cwd = ROOT, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, ...env } });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('exit', (code) => (code === 0 ? resolve(output) : reject(new Error(`${name} failed (${code}):\n${output}`))));
  });
}

/** Development server on mock data. Any /api or /media request goes to a dead address and is reported by the page. */
export async function startMockApp() {
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const server = await start('vite dev (mock)', [VITE, '--port', String(port), '--strictPort', '--host', 'localhost'], {
    env: { VITE_USE_MOCK_API: 'true', VITE_API_DOMAINS: '', VITE_API_BASE_URL: '/api', API_PROXY_TARGET: 'http://127.0.0.1:9' },
    url: base,
  });
  return { base, stop: server.stop };
}

/** The e2e database: local and disposable only. */
export function e2eDatabaseUri() {
  const uri = process.env.MONGODB_URI_E2E ?? 'mongodb://127.0.0.1:27017/aesthetic_clinic_hub_e2e_test';
  const url = new URL(uri);
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || !url.pathname.endsWith('_test')) {
    throw new Error(`Refusing to use ${url.hostname}${url.pathname} for the e2e tests: it must be a local database whose name ends with "_test".`);
  }
  return { uri, name: url.pathname.slice(1) };
}

/**
 * Production build (VITE_USE_MOCK_API=false) served by `vite preview`, which
 * proxies /api to an Express API (development settings, so the seeded accounts
 * may sign in) on the reseeded e2e database. `apiUp: false` serves the same
 * build with no API behind it (outage).
 */
export async function startApiApp({ apiUp = true, apiEnv: extraApiEnv = {} } = {}) {
  const { uri, name } = e2eDatabaseUri();
  const [apiPort, previewPort] = [await freePort(), await freePort()];
  const base = `http://localhost:${previewPort}`;
  const work = await mkdtemp(path.join(tmpdir(), 'ach-e2e-'));
  const outDir = path.join(work, 'dist');
  const outbox = path.join(work, 'outbox');
  await run('vite build', [VITE, 'build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], { env: { VITE_USE_MOCK_API: 'false', VITE_API_BASE_URL: '/api', VITE_API_DOMAINS: '' } });

  const apiEnv = { NODE_ENV: 'development', MONGODB_URI: uri, JWT_SECRET: randomBytes(48).toString('base64url'), PORT: String(apiPort), CLIENT_ORIGINS: base, PASSWORD_RESET_DELIVERY: 'outbox', DEV_OUTBOX_DIR: outbox, LOG_REQUESTS: 'false', SEED_PASSWORD: E2E_PASSWORD, ...extraApiEnv };
  let api = null;
  if (apiUp) {
    await run('seed', ['seed/seed.js', '--reset', `--confirm=${name}`], { cwd: SERVER, env: apiEnv });
    api = await start('api', ['src/server.js'], { cwd: SERVER, env: apiEnv, ready: /Listening on/ });
  }
  const preview = await start('vite preview', [VITE, 'preview', '--outDir', outDir, '--port', String(previewPort), '--strictPort', '--host', 'localhost'], {
    env: { API_PROXY_TARGET: `http://127.0.0.1:${apiUp ? apiPort : 9}`, VITE_USE_MOCK_API: 'false', VITE_API_BASE_URL: '/api' },
    url: base,
  });
  return {
    base,
    outbox,
    databaseUri: uri,
    async stop() {
      await preview.stop();
      await api?.stop();
      await rm(work, { recursive: true, force: true });
    },
  };
}

/** Opens the e2e database with the server's own Mongoose (for assertions). */
export async function connectDatabase(uri) {
  const { default: mongoose } = await import(path.join(SERVER, 'node_modules', 'mongoose', 'index.js'));
  const connection = await mongoose.createConnection(uri).asPromise();
  return { db: connection.db, close: () => connection.close(), drop: () => connection.dropDatabase() };
}

// ── Browser ───────────────────────────────────────────────────────────────

export async function launchBrowser() {
  if (!CHROME || !existsSync(CHROME)) throw new Error(`Google Chrome not found at ${CHROME}; set CHROME_PATH.`);
  return puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--disable-features=Translate', '--no-first-run'] });
}

/**
 * A fresh, isolated browser profile. `page.problems` collects console errors,
 * page errors and failed requests; `page.apiCalls` every /api or /media request.
 */
export async function newPage(browser, { width = 1440, height = 900 } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(width < 800 ? { width, height: 844, isMobile: true, hasTouch: true } : { width, height });
  page.problems = [];
  page.apiCalls = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('favicon')) page.problems.push(`console.error: ${message.text().slice(0, 200)}`);
  });
  page.on('pageerror', (error) => page.problems.push(`pageerror: ${error.message.slice(0, 200)}`));
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (/^\/(api|media)\//.test(pathname)) page.apiCalls.push(`${request.method()} ${pathname}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes('favicon')) page.problems.push(`http ${response.status()} ${new URL(response.url()).pathname}`);
  });
  page.closeContext = () => context.close();
  return page;
}

export async function go(page, url, settle = 500) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: 'networkidle0', timeout: 30_000 });
      break;
    } catch (error) {
      // A client-side redirect, or Chrome swapping the tab's renderer, can detach the frame
      // mid-navigation; give puppeteer time to attach the new frame and navigate again.
      if (attempt === 3 || !/detached|LifecycleWatcher|Navigating frame/.test(error.message)) throw error;
      await wait(500 * attempt);
    }
  }
  await wait(settle);
}

export const bodyText = (page) => page.evaluate(() => document.body.innerText);
export const pathname = (page) => page.evaluate(() => location.pathname);

/** Waits until the page text matches `pattern` (or times out with the text it saw). */
export async function waitForText(page, pattern, timeout = 8000) {
  const deadline = Date.now() + timeout;
  let text = '';
  while (Date.now() < deadline) {
    text = await bodyText(page).catch(() => '');
    if (pattern.test(text)) return text;
    await wait(150);
  }
  throw new Error(`Timed out waiting for ${pattern} — page text: ${text.slice(0, 400)}`);
}

/** Clicks the first visible, enabled element whose text includes `text`. */
export function clickText(page, text, selector = 'button, a, [role="tab"], [role="radio"]') {
  return page.evaluate(
    (needle, sel) => {
      const element = [...document.querySelectorAll(sel)].find((node) => node.textContent.trim().includes(needle) && !node.disabled && node.offsetParent !== null);
      element?.click();
      return Boolean(element);
    },
    text,
    selector,
  );
}

/** Clicks the button labelled `label` inside the card (nearest ancestor with just that one such button) containing every needle. */
export function clickInCard(page, label, needles) {
  return page.evaluate(
    (text, words) => {
      const match = [...document.querySelectorAll('button')]
        .filter((button) => button.textContent.trim() === text && !button.disabled)
        .find((button) => {
          let card = button;
          while (card.parentElement && [...card.parentElement.querySelectorAll('button')].filter((b) => b.textContent.trim() === text).length === 1) card = card.parentElement;
          return words.every((word) => card.textContent.includes(word));
        });
      match?.click();
      return Boolean(match);
    },
    label,
    needles,
  );
}

/** Signs in through the real form. */
export async function signIn(page, base, identifier, password, { provider, tab } = {}) {
  await go(page, `${base}${provider ? '/login/provider' : '/login'}`, 300);
  if (tab) await clickText(page, tab, '[role="radio"]');
  await page.type('input[autocomplete="username"]', identifier);
  await page.type('input[type="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForFunction(() => !/^\/login/.test(location.pathname) || document.querySelector('[role="alert"]')?.textContent, { timeout: 10_000 }).catch(() => {});
  await wait(600);
}

/** Text of the toasts currently shown. */
export const toasts = (page) => page.evaluate(() => [...document.querySelectorAll('[role="status"], [role="alert"]')].map((node) => node.textContent.trim()).filter(Boolean));

/** Booking flow, date & time step: next month, first available day and time. Returns the stored { dateKey, slot }. */
export async function pickFirstFreeTime(page) {
  await page.waitForSelector('[aria-label="Next month"]');
  await page.click('[aria-label="Next month"]');
  await wait(900);
  await page.waitForFunction(() => [...document.querySelectorAll('[role="gridcell"]')].some((cell) => !cell.disabled && /available$/.test(cell.getAttribute('aria-label') ?? '')), { timeout: 10_000 });
  await page.evaluate(() => [...document.querySelectorAll('[role="gridcell"]')].find((cell) => !cell.disabled && /available$/.test(cell.getAttribute('aria-label')))?.click());
  await page.waitForFunction(() => [...document.querySelectorAll('[role="radio"]')].some((button) => !button.disabled), { timeout: 10_000 });
  await page.evaluate(() => [...document.querySelectorAll('[role="radio"]')].find((button) => !button.disabled)?.click());
  await wait(300);
  return page.evaluate(() => JSON.parse(sessionStorage.getItem('ach.booking') ?? '{}').state ?? {});
}

/** Booking flow: fills the required intake answer and continues to the confirmation step. */
export async function continueToConfirmation(page) {
  await page.type('textarea[name="patientNotes"]', 'No previous injectables.');
  await page.evaluate(() => [...document.querySelectorAll('button[type="submit"][form="booking-details-form"]')].find((button) => button.offsetParent !== null)?.click());
  await page.waitForFunction(() => location.pathname === '/booking/confirmation', { timeout: 10_000 });
  await wait(400);
}
