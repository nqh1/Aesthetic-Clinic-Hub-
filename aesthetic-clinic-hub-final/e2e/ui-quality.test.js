import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { go, launchBrowser, newPage, startMockApp } from './lib.js';
import { runAudit, WIDTHS } from './ui-audit.js';

/**
 * Responsive layout and accessibility (GP1 USE-4; WCAG 2.1 AA via axe-core)
 * for 36 pages — public, patient, clinic, doctor and admin — at 390, 768 and
 * 1440 px, on demo data. Decorative text marked aria-hidden="true" is the one
 * documented exception (WCAG 1.4.3 "incidental" text).
 */
describe('responsive layout and accessibility', () => {
  it('has no sideways scrolling and no serious or critical WCAG violations on any page or width', async () => {
    const results = await runAudit({ log: () => {} });
    assert.equal(results.length, 36 * WIDTHS.length);
    const sideways = results.filter((page) => page.overflow.length).map((page) => `${page.width}px ${page.path}: ${page.overflow.join(', ')}`);
    assert.deepEqual(sideways, [], 'no element sticks out of the viewport');
    const serious = results.flatMap((page) =>
      page.violations
        .filter((violation) => ['serious', 'critical'].includes(violation.impact))
        .filter((violation) => !(violation.id === 'color-contrast' && violation.decorativeNodes === violation.nodes))
        .map((violation) => `${page.width}px ${page.path}: ${violation.id} ×${violation.nodes} (${violation.targets.join(' | ')})`),
    );
    assert.deepEqual(serious, []);
  });

  it('shows a visible focus indicator on every element reached with the Tab key', async () => {
    const app = await startMockApp();
    const browser = await launchBrowser();
    try {
      for (const path of ['/login', '/clinics', '/booking/date-time?clinic=dermaart&service=cs-dermaart-botox&doctor=doc-tariq-al-khatib']) {
        const page = await newPage(browser);
        await go(page, app.base + path, 400);
        for (let step = 0; step < 15; step += 1) {
          await page.keyboard.press('Tab');
          const focus = await page.evaluate(() => {
            const element = document.activeElement;
            if (!element || element === document.body) return null;
            const style = getComputedStyle(element);
            const visible = (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none';
            return { visible, label: `${element.tagName.toLowerCase()} "${(element.getAttribute('aria-label') ?? element.textContent).trim().slice(0, 40)}"` };
          });
          if (focus) assert.ok(focus.visible, `${path}: focus is invisible on ${focus.label}`);
        }
        await page.closeContext();
      }
    } finally {
      await browser.close();
      await app.stop();
    }
  });
});
