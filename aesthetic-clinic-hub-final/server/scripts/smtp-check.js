/**
 * Live SMTP check (manual, Phase 7): verifies the SMTP settings in server/.env
 * and sends ONE test message to an address you name — never to anyone else.
 *
 *   npm run smtp:check                          connect and log in only (no message)
 *   npm run smtp:check -- --to=you@your-domain  also send a test message
 *
 * Prints whether the SMTP server ACCEPTED the message and its message id —
 * acceptance is not proof of delivery to the inbox (check the mailbox, and
 * the spam folder). Never prints the host credentials or the password.
 */
import nodemailer from 'nodemailer';
import { ConfigError, loadConfig } from '../src/config/env.js';
import { smtpOptions } from '../src/services/delivery.service.js';

const to = process.argv.find((arg) => arg.startsWith('--to='))?.slice(5);
let config;
try {
  config = loadConfig({ ...process.env, PASSWORD_RESET_DELIVERY: 'smtp' });
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(`[smtp:check] SMTP is not configured:\n  • ${error.problems.join('\n  • ')}`);
  process.exit(1);
}

const transport = nodemailer.createTransport(smtpOptions(config.smtp));
try {
  await transport.verify();
  console.log(`[smtp:check] Connected and ${config.smtp.user ? 'logged in' : 'greeted'} (${config.smtp.secure ? 'implicit TLS' : config.smtp.requireTls ? 'STARTTLS required' : 'TLS not required'}).`);
} catch (error) {
  console.error(`[smtp:check] Could not connect or log in: ${error.code ?? 'UNKNOWN'}${error.responseCode ? ` (SMTP ${error.responseCode})` : ''}.`);
  process.exit(1);
}

if (!to) {
  console.log('[smtp:check] No message sent (add --to=<your address> to send one test message).');
  process.exit(0);
}
try {
  const info = await transport.sendMail({
    from: config.smtp.from,
    to,
    subject: 'Aesthetic Clinic Hub — SMTP test',
    text: 'This is a test message sent with npm run smtp:check to confirm the SMTP settings. No action is needed.',
    headers: { 'Auto-Submitted': 'auto-generated' },
  });
  const accepted = (info.accepted ?? []).length > 0 && (info.rejected ?? []).length === 0;
  console.log(`[smtp:check] ${accepted ? 'ACCEPTED by the SMTP server' : 'REJECTED by the SMTP server'} — message id ${info.messageId}. Acceptance is not proof of delivery: check the mailbox.`);
  process.exit(accepted ? 0 : 1);
} catch (error) {
  console.error(`[smtp:check] Sending failed: ${error.code ?? 'UNKNOWN'}${error.responseCode ? ` (SMTP ${error.responseCode})` : ''}.`);
  process.exit(1);
}
