/**
 * Page-load measurement (GP1 PER-1: "pages must load within 3 seconds on standard internet
 * connections"). Drives Chrome against a PRODUCTION BUILD of the frontend (vite build + vite
 * preview), with emulated network and CPU conditions, and reports per page:
 *   - LCP   largest contentful paint (when the main content is visible)
 *   - load  the browser load event
 *   - ready network idle (page data from the API has arrived)
 *
 *   npm --prefix perf install          (once: puppeteer-core)
 *   node perf/page-load.js [--base=http://localhost:4173] [--runs=3] [--out=page-load.json]
 *
 * Uses the installed Google Chrome (set CHROME_PATH if it is elsewhere). GP1 does not define a
 * "standard internet connection"; two profiles are reported so the supervisor can choose:
 *   desktop-fast-4g  Fast 4G, desktop CPU         mobile-slow-4g  Slow 4G, 4× CPU slowdown
 */
import { writeFileSync } from 'node:fs';
import puppeteer, { PredefinedNetworkConditions } from 'puppeteer-core';

const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? 'true']));
const BASE = (args.base ?? 'http://localhost:4173').replace(/\/$/, '');
const RUNS = Number(args.runs ?? 3);
const TARGET_MS = 3000;
const CHROME = process.env.CHROME_PATH ?? {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  linux: '/usr/bin/google-chrome',
}[process.platform];

const PAGES = [
  ['Home', '/'],
  ['Clinic search', '/clinics'],
  ['Clinic profile', '/clinics/dermaart'],
  ['Treatments', '/treatments'],
  ['Treatment comparison', '/treatments/botox-anti-wrinkle'],
  ['Booking: date & time', '/booking?clinic=dermaart&service=cs-dermaart-botox&doctor=doc-tariq-al-khatib'],
  ['Sign in', '/login'],
];
const PROFILES = [
  { name: 'desktop-fast-4g', network: PredefinedNetworkConditions['Fast 4G'], cpu: 1, viewport: { width: 1440, height: 900 } },
  { name: 'mobile-slow-4g', network: PredefinedNetworkConditions['Slow 4G'], cpu: 4, viewport: { width: 390, height: 844, isMobile: true, hasTouch: true } },
];

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/**
 * One cold visit in a fresh browser profile (nothing cached). Chrome occasionally reports "Navigating frame was
 * detached" (or a navigation times out) under heavy throttling; that run is repeated (up to 3 tries) rather than
 * aborting, and the number of attempts is kept in the --out file.
 */
async function measure(profile, path, attempt = 1) {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.setViewport(profile.viewport);
    await page.emulateNetworkConditions(profile.network);
    await page.emulateCPUThrottling(profile.cpu);
    await page.evaluateOnNewDocument(() => {
      window.__lcp = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.__lcp = entry.startTime;
      }).observe({ type: 'largest-contentful-paint', buffered: true });
    });
    const started = Date.now();
    await page.goto(BASE + path, { waitUntil: 'networkidle0', timeout: 60_000 });
    const ready = Date.now() - started;
    const timing = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      return { lcp: Math.round(window.__lcp), load: Math.round(nav.loadEventEnd), dcl: Math.round(nav.domContentLoadedEventEnd), bytes: nav.transferSize, rendered: document.getElementById('root')?.children.length > 0 };
    });
    return { ...timing, ready, errors: pageErrors, attempts: attempt };
  } catch (error) {
    if (attempt < 3 && /detached|LifecycleWatcher|Navigation timeout/.test(error.message)) return measure(profile, path, attempt + 1);
    throw error;
  } finally {
    await context.close().catch(() => {});
  }
}

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new' });
const results = [];
for (const profile of PROFILES) {
  for (const [label, path] of PAGES) {
    const runs = [];
    for (let run = 0; run < RUNS; run += 1) runs.push(await measure(profile, path));
    const row = {
      profile: profile.name,
      page: label,
      lcp: median(runs.map((r) => r.lcp)),
      load: median(runs.map((r) => r.load)),
      ready: median(runs.map((r) => r.ready)),
      worstReady: Math.max(...runs.map((r) => r.ready)),
      samples: runs.map(({ lcp, load, ready, attempts }) => ({ lcp, load, ready, attempts })),
    };
    // A page that painted nothing (LCP 0), never rendered or threw is a failure, not a fast page.
    row.broken = runs.some((r) => !r.rendered || r.lcp <= 0 || r.errors.length);
    row.errors = [...new Set(runs.flatMap((r) => r.errors))];
    row.withinTarget = !row.broken && row.lcp <= TARGET_MS && row.load <= TARGET_MS;
    results.push(row);
    console.log(`${row.withinTarget ? 'PASS' : 'FAIL'}  ${profile.name.padEnd(16)} ${label.padEnd(22)} LCP ${row.lcp} ms · load ${row.load} ms · ready ${row.ready} ms (worst ${row.worstReady} ms)${row.broken ? ` — BROKEN PAGE${row.errors.length ? `: ${row.errors[0].slice(0, 120)}` : ' (nothing painted)'}` : ''}`);
  }
}
await browser.close();
if (args.out) writeFileSync(args.out, JSON.stringify({ base: BASE, runs: RUNS, targetMs: TARGET_MS, results, finishedAt: new Date().toISOString() }, null, 2));
process.exit(results.every((row) => row.withinTarget) ? 0 : 1);
