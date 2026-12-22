import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startSmtpServer } from '../server/test/smtp-server.js';
import { bodyText, connectDatabase, go, launchBrowser, newPage, pathname, signIn, startApiApp, wait, waitForText } from './lib.js';

/**
 * Password reset by e-mail, end to end (Phase 7): production build in the
 * browser → Express API with PASSWORD_RESET_DELIVERY=smtp → a local test SMTP
 * server (server/test/smtp-server.js; nothing leaves this machine) → the link
 * in the received e-mail → a new password. Also: what the page claims.
 */
let smtp;
let app;
let browser;
let database;

before(async () => {
  smtp = await startSmtpServer();
  app = await startApiApp({
    apiEnv: { PASSWORD_RESET_DELIVERY: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_REQUIRE_TLS: 'false', SMTP_FROM: 'Aesthetic Clinic Hub <no-reply@example.test>' },
  });
  database = await connectDatabase(app.databaseUri);
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await app?.stop();
  await database?.drop();
  await database?.close();
  await smtp?.close();
});

async function waitForMessage(count, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (smtp.messages.length < count && Date.now() < deadline) await wait(100);
  return smtp.messages[count - 1];
}

describe('password reset by e-mail (SMTP)', () => {
  it('requests a link without claiming delivery, receives it by e-mail, and resets the password', async () => {
    const page = await newPage(browser);
    await go(page, `${app.base}/forgot-password`, 300);
    await page.type('input[type="email"]', 'nouf.b@mail.sa');
    await page.click('button[type="submit"]');
    const confirmation = await waitForText(page, /Reset link requested/);
    assert.match(confirmation, /we are emailing it a secure link/);
    assert.doesNotMatch(confirmation, /Check your inbox|we have sent|has been sent|Development server/i, 'no delivery claim — the mail server has not answered yet');

    const message = await waitForMessage(1);
    assert.deepEqual(message.to, ['nouf.b@mail.sa']);
    const link = message.text.match(/http:\/\/localhost:\d+\/reset-password#token=[A-Za-z0-9_-]{43}/)?.[0];
    assert.ok(link, 'the e-mail contains a link to this site with the token in the fragment');

    await go(page, link, 400);
    assert.equal(await page.evaluate(() => location.hash + location.search), '', 'the token leaves the address bar');
    await page.type('input[name="password"]', 'Emailed-reset-9');
    await page.type('input[name="confirmPassword"]', 'Emailed-reset-9');
    await page.click('button[type="submit"]');
    await waitForText(page, /Password updated/);
    await signIn(page, app.base, 'nouf.b@mail.sa', 'Emailed-reset-9');
    assert.ok((await pathname(page)).startsWith('/patient/'), 'the new password signs in');
    assert.deepEqual(page.problems, []);
  });

  it('an address with no account gets the same page and no e-mail', async () => {
    const before = smtp.messages.length;
    const page = await newPage(browser);
    await go(page, `${app.base}/forgot-password`, 300);
    await page.type('input[type="email"]', 'nobody@nowhere.sa');
    await page.click('button[type="submit"]');
    assert.match(await waitForText(page, /Reset link requested/), /If an account exists for nobody@nowhere\.sa/);
    await wait(1500);
    assert.equal(smtp.messages.length, before, 'nothing was sent');
  });

  it('when the mail server refuses the message the page is unchanged and no usable token remains', async () => {
    smtp.rejectRecipients = true;
    try {
      const page = await newPage(browser);
      await go(page, `${app.base}/forgot-password`, 300);
      await page.type('input[type="email"]', 'reema.h@mail.sa');
      await page.click('button[type="submit"]');
      const text = await waitForText(page, /Reset link requested/);
      assert.doesNotMatch(text, /has been sent|was sent|we have sent|delivered/i);
      await wait(1500);
      const user = await database.db.collection('users').findOne({ email: 'reema.h@mail.sa' });
      assert.equal(user.passwordResetTokenHash, undefined, 'the token was removed after the refusal');
      assert.match(await bodyText(page), /request a new link/);
    } finally {
      smtp.rejectRecipients = false;
    }
  });
});
