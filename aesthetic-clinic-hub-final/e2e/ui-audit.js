/**
 * UI audit (test tooling): for each page at phone (390 px), tablet (768 px)
 * and desktop (1440 px) widths, reports horizontal overflow and axe-core
 * accessibility violations (WCAG 2.x A/AA). Runs on demo data, no API needed.
 *
 *   node e2e/ui-audit.js [--out=ui-audit.json]
 *
 * e2e/ui-quality.test.js asserts the same checks; this script prints the detail.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { clickText, DEMO_PASSWORD, go, launchBrowser, newPage, startMockApp, wait } from './lib.js';

const require = createRequire(import.meta.url);
const AXE = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');

export const WIDTHS = [390, 768, 1440];
export const AREAS = [
  { account: null, pages: ['/', '/clinics', '/clinics/dermaart', '/doctors', '/doctors/doc-reem-al-saud', '/treatments', '/treatments/botox-anti-wrinkle', '/login', '/login/provider', '/signup', '/forgot-password', '/clinic/register', '/booking/date-time?clinic=dermaart&service=cs-dermaart-botox&doctor=doc-tariq-al-khatib'] },
  { account: { email: 'sara@demo.sa' }, pages: ['/patient/dashboard', '/patient/appointments', '/patient/saved', '/patient/reviews', '/patient/profile'] },
  { account: { email: 'manager@dermaart.sa', provider: true, tab: 'Administrator' }, pages: ['/clinic/dashboard', '/clinic/appointments', '/clinic/services', '/clinic/doctors', '/clinic/schedule', '/clinic/profile', '/clinic/reviews'] },
  { account: { email: 'reem.alsaud@dermaart.sa', provider: true, tab: 'Practitioner' }, pages: ['/doctor/dashboard', '/doctor/appointments', '/doctor/schedule', '/doctor/profile'] },
  { account: { email: 'admin@aestheticclinichub.sa', provider: true, tab: 'Administrator' }, pages: ['/admin/dashboard', '/admin/users', '/admin/clinics', '/admin/doctors', '/admin/services', '/admin/appointments', '/admin/reviews'] },
];

async function signInDemo(page, base, { email, provider, tab }) {
  await go(page, `${base}${provider ? '/login/provider' : '/login'}`, 200);
  if (tab) await clickText(page, tab, '[role="radio"]');
  await page.type('input[autocomplete="username"]', email);
  await page.type('input[type="password"]', DEMO_PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForFunction(() => !location.pathname.startsWith('/login'), { timeout: 10_000 });
  await wait(300);
}

/** Elements that stick out past the right edge of the viewport (the cause of sideways scrolling). */
const overflow = () => {
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth <= width + 1) return [];
  const clipped = (node) => {
    for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (/(hidden|auto|scroll|clip)/.test(style.overflowX)) return true;
    }
    return false;
  };
  return [...document.body.querySelectorAll('*')]
    .filter((node) => {
      const box = node.getBoundingClientRect();
      return box.width > 0 && box.right > width + 1 && !clipped(node);
    })
    .slice(0, 5)
    .map((node) => `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ''}.${[...node.classList].slice(0, 4).join('.')} (right ${Math.round(node.getBoundingClientRect().right)} > ${width})`);
};

export async function auditPage(page, url) {
  await go(page, url, 400);
  const sideways = await page.evaluate(overflow);
  await page.evaluate(AXE);
  const { violations } = await page.evaluate(() => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] }));
  return {
    overflow: sideways,
    violations: violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.length,
      targets: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
      // Text inside aria-hidden="true" is decoration (WCAG 1.4.3 "incidental"); tests may set it aside.
      decorativeNodes: v.nodes.filter((n) => /aria-hidden="true"/.test(n.html)).length,
    })),
  };
}

export async function runAudit({ widths = WIDTHS, areas = AREAS, log = console.log } = {}) {
  const app = await startMockApp();
  const browser = await launchBrowser();
  const results = [];
  try {
    for (const width of widths) {
      for (const area of areas) {
        const page = await newPage(browser, { width });
        if (area.account) await signInDemo(page, app.base, area.account);
        for (const path of area.pages) {
          const result = await auditPage(page, app.base + path);
          results.push({ width, path, ...result });
          const serious = result.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
          log(`${String(width).padStart(4)}px ${path.padEnd(48)} overflow ${result.overflow.length ? 'YES' : 'no '}  axe ${result.violations.length} (${serious.length} serious/critical)${serious.length ? ` — ${serious.map((v) => `${v.id}×${v.nodes}`).join(', ')}` : ''}`);
        }
        await page.closeContext();
      }
    }
  } finally {
    await browser.close();
    await app.stop();
  }
  return results;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = process.argv.find((arg) => arg.startsWith('--out='))?.slice(6);
  const results = await runAudit();
  if (out) await writeFile(out, JSON.stringify(results, null, 2));
}
