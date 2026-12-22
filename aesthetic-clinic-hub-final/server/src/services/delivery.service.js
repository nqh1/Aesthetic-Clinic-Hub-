import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { logger } from '../utils/logger.js';

/**
 * Outbound messages to people (password-reset links). Channels
 * (PASSWORD_RESET_DELIVERY, validated in config/env.js):
 *   - "smtp" (Phase 7): e-mail through the configured SMTP server (nodemailer). TLS certificates are
 *     always verified; with SMTP_SECURE=false the connection must upgrade with STARTTLS unless
 *     SMTP_REQUIRE_TLS=false (refused in production). "Accepted" means the SMTP server took the
 *     message (250 reply) — not that it reached the inbox; no delivery receipts exist.
 *   - "outbox" (development default): the message is written as a file to a git-ignored folder
 *     (server/.dev-outbox/), readable only by its owner; the log records the file name only;
 *   - "memory" (automated tests only): kept in this process for the tests to read (takeTestMessages);
 *   - "disabled" (production default without SMTP): nothing can be delivered, and callers must say
 *     so instead of reporting a message as sent.
 * No channel ever logs the link, the token, the recipient address, the body or SMTP credentials.
 */
export const canDeliver = (config) => config.passwordReset.delivery !== 'disabled';

/** Public name of the channel, safe to return to clients (it is the same for every address). */
export const deliveryChannel = (config) => ({ smtp: 'email', outbox: 'development-outbox', memory: 'test-outbox' })[config.passwordReset.delivery] ?? 'none';

const testMessages = [];

/** Tests only: returns and clears the messages "delivered" through the memory channel. */
export function takeTestMessages() {
  return testMessages.splice(0, testMessages.length);
}

/** The reset e-mail: why it was sent, the link, the expiry, and what to do if it was not you. No account details. */
export function passwordResetMessage({ to, link, expiresInMinutes }) {
  return {
    to,
    subject: 'Reset your Aesthetic Clinic Hub password',
    text: [
      'We received a request to reset the password of the Aesthetic Clinic Hub account that uses this email address.',
      '',
      `Choose a new password with this link. It works once and expires in ${expiresInMinutes} minutes:`,
      '',
      link,
      '',
      'If you did not ask for this, you can ignore this email — your password will not change.',
      '',
      'Aesthetic Clinic Hub',
    ].join('\n'),
  };
}

// ── SMTP ──────────────────────────────────────────────────────────────────

let transportFactory = (options) => nodemailer.createTransport(options);
const transports = new WeakMap();

/** Tests only: replace how SMTP transports are created (e.g. a transport that fails). Pass null to restore. */
export function setSmtpTransportFactory(factory) {
  transportFactory = factory ?? ((options) => nodemailer.createTransport(options));
}

/** nodemailer options from config.smtp — certificate checks stay on; no file/URL attachments; no debug logs. */
export function smtpOptions(smtp) {
  return {
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: !smtp.secure && smtp.requireTls,
    ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
    connectionTimeout: smtp.timeoutMs,
    greetingTimeout: smtp.timeoutMs,
    socketTimeout: smtp.timeoutMs,
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  };
}

function smtpTransport(config) {
  if (!transports.has(config)) transports.set(config, transportFactory(smtpOptions(config.smtp)));
  return transports.get(config);
}

/**
 * Sends through SMTP. Resolves { accepted: true, messageId } only when the server accepted the
 * recipient; otherwise { accepted: false, code } — it never throws. Logs carry the request id,
 * the user id and SMTP status codes only.
 */
async function sendSmtp(config, { user, message }) {
  try {
    const info = await smtpTransport(config).sendMail({
      from: config.smtp.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      headers: { 'Auto-Submitted': 'auto-generated' },
    });
    const accepted = (info.accepted ?? []).length > 0 && (info.rejected ?? []).length === 0;
    if (accepted) logger.info('password reset email accepted by the SMTP server (delivery to the inbox is not confirmed)', { userId: user._id, messageId: info.messageId });
    else logger.error('password reset email rejected by the SMTP server', { userId: user._id, rejected: (info.rejected ?? []).length });
    return { accepted, messageId: info.messageId };
  } catch (error) {
    // Codes only: SMTP error texts can echo the recipient address.
    logger.error('password reset email not sent', { userId: user._id, code: error.code ?? 'UNKNOWN', responseCode: error.responseCode ?? null, command: error.command ?? null });
    return { accepted: false, code: error.code ?? 'UNKNOWN' };
  }
}

/** Start-up check (production): can we reach and log in to the SMTP server? Logs the outcome, never the settings. */
export async function verifySmtp(config) {
  if (config.passwordReset.delivery !== 'smtp') return null;
  try {
    await smtpTransport(config).verify();
    logger.info('SMTP server reachable for password-reset email');
    return true;
  } catch (error) {
    logger.error('SMTP server check failed — password-reset emails will fail until it is fixed', { code: error.code ?? 'UNKNOWN', responseCode: error.responseCode ?? null });
    return false;
  }
}

// ── Development outbox ────────────────────────────────────────────────────

/** Removes outbox messages whose links have expired (they can no longer be used). */
async function pruneOutbox(dir, maxAgeMs) {
  const cutoff = Date.now() - maxAgeMs;
  const names = await readdir(dir).catch(() => []);
  await Promise.all(
    names
      .filter((name) => name.endsWith('.txt'))
      .map(async (name) => {
        const file = path.join(dir, name);
        const info = await stat(file).catch(() => null);
        if (info && info.mtimeMs < cutoff) await unlink(file).catch(() => {});
      }),
  );
}

async function writeToOutbox(config, { user, message, expiresAt }) {
  const dir = config.passwordReset.outboxDir;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await pruneOutbox(dir, config.passwordReset.ttlMs);
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-password-reset-${user._id}.txt`;
  const body = [`To: ${message.to}`, `Subject: ${message.subject}`, `Expires: ${expiresAt.toISOString()}`, '', message.text, '', '— Development outbox: this message was NOT e-mailed. —', ''].join('\n');
  // Owner-only: the file holds a live reset link.
  await writeFile(path.join(dir, name), body, { mode: 0o600, flag: 'wx' });
  return name;
}

// ── Entry point ───────────────────────────────────────────────────────────

const pending = new Set();

/** Registers background work (an SMTP send and its follow-up) so shutdown and tests can wait for it. */
export function trackBackground(promise) {
  pending.add(promise);
  promise.then(
    () => pending.delete(promise),
    () => pending.delete(promise),
  );
  return promise;
}

/**
 * Delivers a reset message. Resolves { channel, accepted }. Outbox and memory complete before the
 * request answers; SMTP is awaited by the caller in the background (see auth.service), so neither
 * the answer nor its timing depends on the account or the mail server.
 */
export function deliverPasswordReset(config, { user, link, expiresAt }) {
  const message = passwordResetMessage({ to: user.email, link, expiresInMinutes: Math.round(config.passwordReset.ttlMs / 60_000) });
  const { delivery } = config.passwordReset;
  if (delivery === 'memory') {
    testMessages.push({ ...message, userId: user._id, link, expiresAt });
    return Promise.resolve({ channel: 'memory', accepted: true });
  }
  if (delivery === 'outbox') {
    return writeToOutbox(config, { user, message, expiresAt }).then((file) => {
      // The log names the file only: the link inside it is a live credential.
      logger.info('password reset message written to the development outbox (not e-mailed)', { userId: user._id, file: path.join(path.basename(config.passwordReset.outboxDir), file) });
      return { channel: 'outbox', accepted: true };
    });
  }
  if (delivery === 'smtp') {
    return trackBackground(sendSmtp(config, { user, message }).then((result) => ({ channel: 'smtp', ...result })));
  }
  return Promise.reject(new Error('No delivery channel is configured for password-reset links.'));
}

/** Waits (up to `timeoutMs`) for SMTP sends still in flight — used by graceful shutdown and the tests. */
export async function settleDeliveries(timeoutMs = 15_000) {
  if (!pending.size) return;
  await Promise.race([Promise.allSettled([...pending]), new Promise((resolve) => setTimeout(resolve, timeoutMs).unref())]);
}
