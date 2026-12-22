import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  bodyText,
  clickInCard,
  clickText,
  continueToConfirmation,
  DEMO_PASSWORD,
  go,
  launchBrowser,
  newPage,
  pathname,
  pickFirstFreeTime,
  signIn,
  startMockApp,
  toasts,
  wait,
  waitForText,
} from './lib.js';

/**
 * Demo mode (VITE_USE_MOCK_API=true, the development default) with NO API
 * server: every page and workflow must work from the in-browser mock database,
 * make zero /api or /media requests, keep the demo accounts, and never claim a
 * message was delivered.
 */
let app;
let browser;
const pages = [];

async function page(options) {
  const created = await newPage(browser, options);
  pages.push(created);
  return created;
}

const DEMO_EMAILS = { Patient: 'sara@demo.sa', 'Clinic Manager': 'manager@dermaart.sa', Specialist: 'reem.alsaud@dermaart.sa', 'Platform Admin': 'admin@aestheticclinichub.sa' };

/** Signs in with a demo account through the "Demo accounts" panel. */
async function demoSignIn(target, { provider, tab, label }) {
  await go(target, `${app.base}${provider ? '/login/provider' : '/login'}`, 300);
  if (tab) await clickText(target, tab, '[role="radio"]');
  assert.ok(await clickText(target, 'Demo accounts (mock data)', 'button'), 'the demo accounts panel is offered');
  await wait(200);
  assert.ok(await clickText(target, DEMO_EMAILS[label], 'button'), `demo account "${label}" is listed`);
  assert.equal(await target.$eval('input[type="password"]', (input) => input.value), DEMO_PASSWORD, 'the panel fills the documented demo password');
  await target.click('button[type="submit"]');
  await target.waitForFunction(() => !location.pathname.startsWith('/login'), { timeout: 10_000 });
  await wait(500);
}

const signOutLocally = (target) => target.evaluate(() => ['ach.auth'].forEach((key) => (localStorage.removeItem(key), sessionStorage.removeItem(key))));

before(async () => {
  app = await startMockApp();
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await app?.stop();
});

describe('demo mode without an API server', () => {
  it('renders the public pages from mock data', async () => {
    const visitor = await page();
    for (const [path, expected] of [
      ['/', /Aesthetic Clinic Hub/i],
      ['/clinics', /DermaArt/],
      ['/clinics/dermaart', /DermaArt/],
      ['/doctors', /Reem Al-Saud/],
      ['/treatments', /Botox/i],
      ['/treatments/botox-anti-wrinkle', /Botox/i],
    ]) {
      await go(visitor, app.base + path, 300);
      assert.match(await waitForText(visitor, expected), expected, path);
    }
  });

  for (const account of [
    { label: 'Patient', home: '/patient/', denied: '/admin/dashboard' },
    { label: 'Clinic Manager', provider: true, tab: 'Administrator', home: '/clinic/', denied: '/doctor/dashboard' },
    { label: 'Specialist', provider: true, tab: 'Practitioner', home: '/doctor/', denied: '/clinic/dashboard' },
    { label: 'Platform Admin', provider: true, tab: 'Administrator', home: '/admin/', denied: '/patient/dashboard' },
  ]) {
    it(`signs in the ${account.label} demo account and keeps it to its own area`, async () => {
      const user = await page();
      await demoSignIn(user, account);
      assert.ok((await pathname(user)).startsWith(account.home), `${account.label} lands on ${account.home} (got ${await pathname(user)})`);
      await go(user, app.base + account.denied, 300);
      assert.match(await waitForText(user, /Access restricted/), /Access restricted/, `${account.label} cannot open ${account.denied}`);
    });
  }

  it('runs the booking workflow end to end: request → clinic accepts → patient cancels', async () => {
    const user = await page();
    await demoSignIn(user, { label: 'Patient' });
    await go(user, `${app.base}/booking?clinic=dermaart&service=cs-dermaart-botox&doctor=doc-tariq-al-khatib`, 600);
    const { dateKey, slot } = await pickFirstFreeTime(user);
    assert.ok(dateKey && slot, 'a free time was chosen');
    await continueToConfirmation(user);
    const confirmation = await bodyText(user);
    // (The "Chat Now" WhatsApp contact link is real: it opens WhatsApp for the visitor to write themselves.)
    assert.doesNotMatch(confirmation, /notified by WhatsApp|WhatsApp confirmation|within 2 hours/, 'no promise of WhatsApp messages or an undefined response time');
    assert.ok(await clickText(user, 'Confirm & Reserve Appointment', 'button'));
    await user.waitForFunction(() => location.pathname === '/booking/success', { timeout: 10_000 });
    const success = await waitForText(user, /Request Received/i);
    assert.match(success, /notified in the app/);
    assert.doesNotMatch(success, /notified by WhatsApp|WhatsApp confirmation|on its way/);

    await go(user, `${app.base}/patient/appointments`, 600);
    assert.match(await waitForText(user, /Awaiting Approval/), /Awaiting Approval/);

    // The clinic manager works in the same browser profile: the mock database lives in its localStorage.
    await signOutLocally(user);
    await demoSignIn(user, { label: 'Clinic Manager', provider: true, tab: 'Administrator' });
    await go(user, `${app.base}/clinic/appointments?tab=pending`, 800);
    assert.ok(await clickInCard(user, 'Accept', ['Sara Abdulaziz Al-Muqrin', slot]), 'the request is in the clinic queue');
    await waitForText(user, /Appointment confirmed/);
    assert.ok((await toasts(user)).some((text) => /notified in the app/.test(text)));

    // "Send Reminder" must not pretend a WhatsApp message went out.
    await go(user, `${app.base}/clinic/appointments?tab=upcoming`, 800);
    assert.ok((await clickInCard(user, 'Send Reminder', ['Sara Abdulaziz Al-Muqrin', slot])) || (await clickText(user, 'Send Reminder', 'button')), 'a confirmed booking offers Send Reminder');
    await waitForText(user, /Reminder not sent/);
    const shown = (await toasts(user)).join(' | ');
    assert.match(shown, /nothing was sent/);
    assert.doesNotMatch(shown, /Reminder sent|instructions sent/);

    await signOutLocally(user);
    await demoSignIn(user, { label: 'Patient' });
    await go(user, `${app.base}/patient/appointments`, 800);
    const longDate = await user.evaluate((key) => new Date(`${key}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }), dateKey);
    assert.match(await bodyText(user), /Confirmed/);
    assert.ok((await clickInCard(user, 'Cancel', ['Tariq', longDate.split(' ')[1]])) || (await clickInCard(user, 'Cancel', ['Tariq'])), 'the confirmed visit can be cancelled');
    await wait(400);
    assert.ok(await clickText(user, 'Cancel appointment', 'button'));
    await waitForText(user, /Appointment cancelled/);
    assert.ok((await toasts(user)).some((text) => /notified in the app/.test(text)));
  });

  it('password reset says no email is sent, and the demo link works once', async () => {
    const user = await page();
    await go(user, `${app.base}/forgot-password`, 300);
    await user.type('input[type="email"]', 'nouf.b@mail.sa');
    await user.click('button[type="submit"]');
    const text = await waitForText(user, /Reset link ready/);
    assert.match(text, /Demo mode: no email is sent/);
    assert.doesNotMatch(text, /Check your inbox|Check your email|will receive/);
    assert.ok(await clickText(user, 'Open reset link (demo)', 'a, button'));
    await user.waitForFunction(() => location.pathname === '/reset-password', { timeout: 5000 });
    await wait(300);
    assert.equal(await user.evaluate(() => location.hash + location.search), '', 'the token is removed from the address bar');
    await user.type('input[name="password"]', 'Demo-reset-7');
    await user.type('input[name="confirmPassword"]', 'Demo-reset-7');
    await user.click('button[type="submit"]');
    await waitForText(user, /Password updated/);
    await signIn(user, app.base, 'nouf.b@mail.sa', 'Demo-reset-7');
    assert.ok((await pathname(user)).startsWith('/patient/'), 'the new password signs in');
  });

  it('registration labels the mobile-code step as a demo — no SMS is claimed', async () => {
    const user = await page();
    await go(user, `${app.base}/signup`, 300);
    await user.type('input[name="name"]', 'Demo Registrant');
    await user.type('input[name="phone"]', '50 999 1234');
    await user.type('input[name="email"]', 'demo.registrant@example.sa');
    await user.select('select[name="district"]', 'olaya');
    await user.type('input[name="password"]', 'Demo-pass-123');
    await user.type('input[name="confirmPassword"]', 'Demo-pass-123');
    await user.click('input[name="terms"]');
    await user.click('form button[type="submit"]');
    const step2 = await waitForText(user, /Verify Your Mobile \(Demo\)/);
    assert.match(step2, /Demo mode: no SMS is sent/);
    assert.doesNotMatch(step2, /We sent a 6-digit code/);
    await clickText(user, 'Resend code', 'button');
    assert.ok((await toasts(user)).some((text) => /no SMS sent/.test(text)), 'resending says nothing was sent');
    await user.type('input[name="code"]', '123456');
    await user.click('form button[type="submit"]');
    await user.waitForFunction(() => location.pathname.startsWith('/patient/'), { timeout: 10_000 });
  });

  it('shows no unsupported regulatory or security claims, and labels draft legal pages', async () => {
    const visitor = await page();
    const UNSUPPORTED = /MOH Authorized|MOH Saudi Compliant|MOH & SFDA|PDPL Compliant|Strict PDPL|256-bit|NCA encryption|Health Data Protected|available 24\/7|15 Min|100% MOH|MOH-audited|25,000|Average Approval SLA|within 24–48 hours|Ministry of Health-licensed|licensed by the Saudi Ministry/i;
    for (const path of ['/', '/clinics', '/doctors', '/login', '/login/provider', '/signup', '/clinic/register', '/clinics/dermaart', '/booking/date-time?clinic=dermaart&service=cs-dermaart-botox&doctor=doc-tariq-al-khatib']) {
      await go(visitor, app.base + path, 400);
      const text = await bodyText(visitor);
      assert.doesNotMatch(text, UNSUPPORTED, `${path} has no unsupported claim (found: ${text.match(UNSUPPORTED)?.[0]})`);
    }
    for (const slug of ['terms', 'privacy', 'licenses']) {
      await go(visitor, `${app.base}/legal/${slug}`, 300);
      assert.match(await bodyText(visitor), /Draft — not yet reviewed by a legal adviser/i, `${slug} is marked as a draft`);
    }
  });

  it('made no API requests and logged no errors in any of the above', () => {
    const calls = pages.flatMap((item) => item.apiCalls);
    assert.deepEqual(calls, [], 'mock mode never calls the API');
    const problems = pages.flatMap((item) => item.problems);
    assert.deepEqual(problems, [], 'no console errors or failed requests');
  });
});
