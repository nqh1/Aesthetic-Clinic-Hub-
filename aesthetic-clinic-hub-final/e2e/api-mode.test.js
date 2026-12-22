import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  bodyText,
  clickInCard,
  clickText,
  connectDatabase,
  continueToConfirmation,
  E2E_PASSWORD,
  go,
  launchBrowser,
  newPage,
  pathname,
  pickFirstFreeTime,
  signIn,
  startApiApp,
  toasts,
  wait,
  waitForText,
} from './lib.js';

/**
 * The PRODUCTION build (VITE_USE_MOCK_API=false) against the Express API and
 * a disposable MongoDB database: no demo tools, no mock data, real workflows,
 * truthful messages — and, with the API stopped, visible errors instead of a
 * fallback to demo data.
 */
let app;
let outage;
let browser;
let database;
const pages = [];

async function page(options) {
  const created = await newPage(browser, options);
  pages.push(created);
  return created;
}

const mockTraces = (target) => target.evaluate(() => ({ mockDb: localStorage.getItem('ach.mockdb'), resetHelper: typeof window.__resetMockData }));

before(async () => {
  [app, outage] = await Promise.all([startApiApp(), startApiApp({ apiUp: false })]);
  database = await connectDatabase(app.databaseUri);
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await outage?.stop();
  await app?.stop();
  await database?.drop();
  await database?.close();
});

describe('production build on the real API', () => {
  it('offers no demo accounts and never touches the mock database', async () => {
    const visitor = await page();
    for (const path of ['/login', '/login/provider']) {
      await go(visitor, app.base + path, 300);
      assert.doesNotMatch(await bodyText(visitor), /Demo accounts|demo password|Aesthetic@2026/i, `${path} has no demo tools`);
    }
    await go(visitor, `${app.base}/clinics`, 300);
    assert.match(await waitForText(visitor, /DermaArt/), /DermaArt/, 'clinics come from the API');
    assert.ok(visitor.apiCalls.some((call) => call.startsWith('GET /api/clinics')));
    assert.deepEqual(await mockTraces(visitor), { mockDb: null, resetHelper: 'undefined' });
  });

  it('books through the API, the clinic accepts, the patient cancels — with truthful messages', async () => {
    const patient = await page();
    await signIn(patient, app.base, 'sara@demo.sa', E2E_PASSWORD);
    assert.ok((await pathname(patient)).startsWith('/patient/'), `signed in (at ${await pathname(patient)})`);
    await go(patient, `${app.base}/booking?clinic=dermaart&service=cs-dermaart-botox&doctor=doc-tariq-al-khatib`, 600);
    const { dateKey, slot } = await pickFirstFreeTime(patient);
    await continueToConfirmation(patient);
    assert.ok(await clickText(patient, 'Confirm & Reserve Appointment', 'button'));
    await patient.waitForFunction(() => location.pathname === '/booking/success', { timeout: 10_000 });
    const success = await waitForText(patient, /Request Received/i);
    assert.match(success, /notified in the app/);
    assert.doesNotMatch(success, /notified by WhatsApp|WhatsApp confirmation|on its way/);

    const stored = await database.db.collection('appointments').findOne({ userId: 'usr-sara-al-muqrin', doctorId: 'doc-tariq-al-khatib', status: 'pending' }, { sort: { createdAt: -1 } });
    assert.ok(stored, 'the request is stored as Pending (FR-5)');
    assert.equal(stored.priceCharged, 1200, 'price from the database listing');

    const manager = await page();
    await signIn(manager, app.base, 'manager@dermaart.sa', E2E_PASSWORD, { provider: true, tab: 'Administrator' });
    await go(manager, `${app.base}/clinic/appointments?tab=pending`, 800);
    assert.ok(await clickInCard(manager, 'Accept', ['Sara Abdulaziz Al-Muqrin', slot]), 'the request is in the clinic queue');
    await waitForText(manager, /Appointment confirmed/);
    assert.equal((await database.db.collection('appointments').findOne({ _id: stored._id })).status, 'confirmed');
    assert.ok(await database.db.collection('notifications').findOne({ appointmentId: stored._id, userId: 'usr-sara-al-muqrin', event: 'appointment_confirmed' }), 'the in-app notification exists');

    await go(manager, `${app.base}/clinic/appointments?tab=upcoming`, 800);
    assert.ok((await clickInCard(manager, 'Send Reminder', ['Sara Abdulaziz Al-Muqrin', slot])) || (await clickText(manager, 'Send Reminder', 'button')));
    await waitForText(manager, /Reminder not sent/);
    assert.doesNotMatch((await toasts(manager)).join(' | '), /Reminder sent|instructions sent/);

    await go(patient, `${app.base}/patient/appointments/${stored._id}`, 800);
    await waitForText(patient, /Confirmed/);
    assert.ok(await clickText(patient, 'Cancel', 'button'));
    await wait(400);
    assert.ok(await clickText(patient, 'Cancel appointment', 'button'));
    await waitForText(patient, /Appointment cancelled/);
    const cancelled = await database.db.collection('appointments').findOne({ _id: stored._id });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.cancelledBy, 'patient');
    assert.ok(dateKey);
  });

  it('reports a failed booking as a failure — no fake success, nothing stored', async () => {
    const patient = await page();
    await signIn(patient, app.base, 'nouf.b@mail.sa', E2E_PASSWORD);
    await go(patient, `${app.base}/booking?clinic=dermaart&service=cs-dermaart-botox&doctor=doc-tariq-al-khatib`, 600);
    await pickFirstFreeTime(patient);
    await continueToConfirmation(patient);
    const before = await database.db.collection('appointments').countDocuments();
    await patient.setRequestInterception(true);
    const outageAnswer = { status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, code: 'DATABASE_UNAVAILABLE', message: 'The service is temporarily unavailable. Please try again shortly.' }) };
    patient.on('request', (request) => (request.method() === 'POST' && request.url().endsWith('/api/appointments') ? request.respond(outageAnswer) : request.continue()));
    assert.ok(await clickText(patient, 'Confirm & Reserve Appointment', 'button'));
    await waitForText(patient, /temporarily unavailable/);
    assert.equal(await pathname(patient), '/booking/confirmation', 'stays on the confirmation step');
    assert.equal(await database.db.collection('appointments').countDocuments(), before, 'nothing was stored');
    await patient.setRequestInterception(false);
    patient.problems.splice(0); // the 503 above is the point of this test
  });

  it('password reset names the development outbox (no email claimed); the link works once and leaves the address bar', async () => {
    const user = await page();
    await go(user, `${app.base}/forgot-password`, 300);
    await user.type('input[type="email"]', 'reema.h@mail.sa');
    await user.click('button[type="submit"]');
    const text = await waitForText(user, /Reset link created/);
    assert.match(text, /No email was sent/);
    assert.doesNotMatch(text, /Check your inbox|Check your email|will receive/);

    const [file] = await readdir(app.outbox);
    const message = await readFile(path.join(app.outbox, file), 'utf8');
    const link = message.match(/http:\/\/localhost:\d+\/reset-password#token=[A-Za-z0-9_-]{43}/)?.[0];
    assert.ok(link, 'the outbox message holds a fragment link');
    await go(user, link, 400);
    assert.equal(await user.evaluate(() => location.hash + location.search), '', 'the token is removed from the address bar');
    await user.type('input[name="password"]', 'Reset-via-outbox-5');
    await user.type('input[name="confirmPassword"]', 'Reset-via-outbox-5');
    await user.click('button[type="submit"]');
    await waitForText(user, /Password updated/);
    await signIn(user, app.base, 'reema.h@mail.sa', 'Reset-via-outbox-5');
    assert.ok((await pathname(user)).startsWith('/patient/'), 'the new password signs in');
  });

  it('registers a patient directly — no simulated SMS step with the real API', async () => {
    const user = await page();
    await go(user, `${app.base}/signup`, 300);
    assert.doesNotMatch(await bodyText(user), /Step 1 of 2/);
    await user.type('input[name="name"]', 'Real Registrant');
    await user.type('input[name="phone"]', '50 888 4321');
    await user.type('input[name="email"]', 'real.registrant@example.sa');
    await user.select('select[name="district"]', 'olaya');
    await user.type('input[name="password"]', 'Real-pass-123');
    await user.type('input[name="confirmPassword"]', 'Real-pass-123');
    await user.click('input[name="terms"]');
    await user.click('form button[type="submit"]');
    await user.waitForFunction(() => location.pathname.startsWith('/patient/'), { timeout: 10_000 });
    assert.doesNotMatch(await bodyText(user), /Verify Your Mobile|6-digit code/);
    const account = await database.db.collection('users').findOne({ email: 'real.registrant@example.sa' });
    assert.match(account.passwordHash, /^\$argon2id\$/, 'GP1 SEC-2');
    assert.equal(account.isDemo, false);
  });

  it('marks automatic requests as background so they never extend a session (60-day inactivity rule)', async () => {
    const user = await page();
    const seen = [];
    user.on('request', (request) => {
      const { pathname: path } = new URL(request.url());
      if (/^\/api\/(auth\/me|me\/notifications|me\/appointments)$/.test(path)) seen.push({ path, background: request.headers()['x-session-activity'] === 'background' });
    });
    await signIn(user, app.base, 'hessa.o@mail.sa', E2E_PASSWORD);
    await go(user, `${app.base}/patient/appointments`, 800);
    await user.reload({ waitUntil: 'networkidle0' });
    await wait(600);
    const flags = (path) => [...new Set(seen.filter((item) => item.path === path).map((item) => item.background))];
    assert.deepEqual(flags('/api/auth/me'), [true], 'the start-up session check is background');
    assert.deepEqual(flags('/api/me/notifications'), [true], 'the header notification feed is background');
    assert.deepEqual(flags('/api/me/appointments'), [false], 'opening My Appointments is user activity');
  });

  it('made no unexpected failed requests or console errors', () => {
    assert.deepEqual(pages.flatMap((item) => item.problems), []);
  });
});

describe('production build while the API is down', () => {
  it('shows errors — never demo data — and signing in fails visibly', async () => {
    const visitor = await page();
    await go(visitor, `${outage.base}/clinics`, 1200);
    const text = await bodyText(visitor);
    assert.doesNotMatch(text, /DermaArt|Laura Skin|Elysian/, 'no clinic from the mock data appears');
    assert.match(text, /went wrong|unable to reach|try again|unavailable/i, 'an error state is shown');

    await go(visitor, `${outage.base}/login`, 300);
    await visitor.type('input[autocomplete="username"]', 'sara@demo.sa');
    await visitor.type('input[type="password"]', 'Aesthetic@2026');
    await visitor.click('button[type="submit"]');
    await wait(1500);
    assert.equal(await pathname(visitor), '/login', 'no sign-in without the API');
    assert.match(await bodyText(visitor), /went wrong|unable to reach|try again|unavailable/i);
    assert.deepEqual(await mockTraces(visitor), { mockDb: null, resetHelper: 'undefined' }, 'the mock database was never used');
    visitor.problems.splice(0); // the failed requests are the scenario
  });
});
