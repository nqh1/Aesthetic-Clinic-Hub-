import { createHash, randomBytes } from 'node:crypto';
import { PORTAL_ROLES, ROLES } from '../constants/domain.js';
import { Clinic, Doctor, User } from '../models/index.js';
import { ApiError, badRequest, staleUpdate, unauthorized, wrongPortal } from '../utils/ApiError.js';
import { now as clockNow } from '../utils/clock.js';
import { logger } from '../utils/logger.js';
import { decoyPasswordCheck, hashPassword, needsRehash, verifyPassword } from '../utils/password.js';
import { toSaudiE164 } from '../utils/text.js';
import { canDeliver, deliverPasswordReset, deliveryChannel, trackBackground } from './delivery.service.js';
import { endAllSessions } from './session.service.js';

/**
 * Authentication business rules (FR-1 registration, FR-2 sign-in). No HTTP
 * here — controllers set and clear the session cookie.
 */

const CREDENTIAL_FIELDS = '+passwordHash +tokenVersion';
const CASE_INSENSITIVE = { locale: 'en', strength: 2 };

/** Where an account signs in (mirrors the frontend authService). */
export const portalForRole = (role) => Object.keys(PORTAL_ROLES).find((portal) => PORTAL_ROLES[portal].includes(role)) ?? 'patient';

const WRONG_PORTAL_MESSAGES = {
  patient: 'This is a patient account. Patients sign in from the Patient Sanctuary.',
  clinic: 'This is a clinic or administrator account. Switch to the Administrator tab to sign in.',
  practitioner: 'This is a practitioner account. Switch to the Practitioner tab to sign in.',
};

/**
 * Sign-in identifiers: email, Saudi mobile, or (Provider Hub) the clinic's
 * MOH facility license / the practitioner's SCFHS license.
 */
async function findByIdentifier(identifier) {
  const value = identifier.trim();
  if (value.includes('@')) return User.findOne({ email: value.toLowerCase() }).select(CREDENTIAL_FIELDS);
  const phone = toSaudiE164(value);
  if (phone) return User.findOne({ phone }).select(CREDENTIAL_FIELDS);
  const clinic = await Clinic.findOne({ licenseNumber: value }).collation(CASE_INSENSITIVE).select('ownerId').lean();
  if (clinic) return User.findById(clinic.ownerId).select(CREDENTIAL_FIELDS);
  const doctor = await Doctor.findOne({ scfhsLicense: value }).collation(CASE_INSENSITIVE).select('userId').lean();
  if (doctor?.userId) return User.findById(doctor.userId).select(CREDENTIAL_FIELDS);
  return null;
}

export async function login({ identifier, password, portal }, { allowDemoAccounts = true } = {}) {
  const user = await findByIdentifier(identifier);
  // Same work and the same message whether the account is missing or the password is wrong.
  const valid = user ? await verifyPassword(password, user.passwordHash) : await decoyPasswordCheck(password);
  if (!user || !valid) throw unauthorized('Invalid email or password. Please try again.');
  // Seeded demo accounts share a published password: never usable on a production server.
  if (user.isDemo && !allowDemoAccounts) throw unauthorized('Demo accounts cannot sign in on this server.');
  if (user.status !== 'active') throw unauthorized('This account has been suspended. Please contact support.');
  if (!PORTAL_ROLES[portal].includes(user.role)) {
    const home = portalForRole(user.role);
    if (portal === 'patient') throw wrongPortal('This is a clinic provider account. Please sign in from the Provider Hub.', home);
    throw wrongPortal(WRONG_PORTAL_MESSAGES[home], home);
  }
  user.lastLoginAt = new Date();
  await user.save();
  await upgradePasswordHash(user, password);
  return user;
}

/**
 * SEC-2 migration: an account still holding a legacy scrypt hash (or weaker
 * Argon2 settings) gets an Argon2id hash now that the password is known. The
 * update only applies while the stored hash is the one just verified, so a
 * password changed at the same moment is never overwritten; the token version
 * is untouched, so existing sessions stay signed in. A failure here never
 * blocks the sign-in — the old hash still works and is retried next time.
 */
async function upgradePasswordHash(user, password) {
  if (!needsRehash(user.passwordHash)) return;
  try {
    const passwordHash = await hashPassword(password);
    const { modifiedCount } = await User.updateOne({ _id: user._id, passwordHash: user.passwordHash }, { $set: { passwordHash } });
    if (modifiedCount) logger.info('password hash upgraded to Argon2id', { userId: user._id });
  } catch (error) {
    logger.warn('password hash upgrade skipped', { userId: user._id, error: error.message });
  }
}

/** FR-1: one account per email and per mobile number. Throws field errors for the form. */
export async function assertRegistrationAvailable({ email, phone }) {
  const [emailTaken, phoneTaken] = await Promise.all([
    User.exists({ email: email.toLowerCase() }),
    phone ? User.exists({ phone }) : null,
  ]);
  if (emailTaken || phoneTaken) {
    throw badRequest(emailTaken ? 'An account with this email already exists.' : 'An account with this mobile number already exists.', {
      ...(emailTaken && { email: 'This email is already registered. Try signing in instead.' }),
      ...(phoneTaken && { phone: 'This mobile number is already registered.' }),
    });
  }
}

/** Patient self-registration. The role is always "patient" — never taken from the request. */
export async function registerPatient({ name, email, phone, password, district, preferences }) {
  await assertRegistrationAvailable({ email, phone });
  const passwordHash = await hashPassword(password);
  const user = await User.create({
    name,
    email,
    phone,
    passwordHash,
    role: ROLES.PATIENT,
    district,
    preferences,
    lastLoginAt: new Date(),
  });
  return User.findById(user._id).select('+tokenVersion');
}

// ── Profile & password (signed-in account) ────────────────────────────────

/**
 * PATCH /me — the signed-in account's own profile. Only name, e-mail, mobile,
 * district and preferences can change (role, status, clinic and credentials are
 * never taken from the request). E-mail and mobile stay unique.
 */
export async function updateProfile(user, patch) {
  const [emailTaken, phoneTaken] = await Promise.all([
    patch.email ? User.exists({ email: patch.email.toLowerCase(), _id: { $ne: user._id } }) : null,
    patch.phone ? User.exists({ phone: patch.phone, _id: { $ne: user._id } }) : null,
  ]);
  if (emailTaken || phoneTaken) {
    throw badRequest(emailTaken ? 'This email is already used by another account.' : 'This mobile number is already used by another account.', {
      ...(emailTaken && { email: 'Email must be unique.' }),
      ...(phoneTaken && { phone: 'Mobile number must be unique.' }),
    });
  }
  const set = { ...patch, ...(patch.email ? { email: patch.email.toLowerCase() } : {}) };
  if (patch.preferences) {
    delete set.preferences;
    Object.entries(patch.preferences).forEach(([key, value]) => (set[`preferences.${key}`] = value));
  }
  const updated = await User.findByIdAndUpdate(user._id, { $set: set }, { new: true, runValidators: true });
  return updated;
}

/**
 * PATCH /me/password — needs the current password. Other sessions end (the
 * token version changes); the caller re-issues the current session cookie.
 */
export async function changePassword(user, { currentPassword, newPassword }) {
  const account = await User.findById(user._id).select('+passwordHash +tokenVersion');
  if (!account || !(await verifyPassword(currentPassword, account.passwordHash))) {
    throw badRequest('Your current password is incorrect.', { currentPassword: 'Incorrect password.' });
  }
  if (await verifyPassword(newPassword, account.passwordHash)) throw badRequest('Choose a password you have not used before.', { newPassword: 'Use a different password from your current one.' });
  const passwordHash = await hashPassword(newPassword);
  const updated = await User.findOneAndUpdate(
    { _id: account._id, tokenVersion: account.tokenVersion },
    { $set: { passwordHash, lastPasswordChangedAt: clockNow() }, $inc: { tokenVersion: 1 } },
    { new: true },
  ).select('+tokenVersion');
  if (!updated) throw staleUpdate('Your account was just updated elsewhere. Please sign in again.');
  return updated;
}

// ── Password reset (UC-1 A2 "Forgotten password → Reset") ─────────────────

const hashToken = (token) => createHash('sha256').update(token).digest('hex');
/** One link per account per minute at most (stops inbox flooding; the response stays the same). */
const RESET_COOLDOWN_MS = 60_000;
const INVALID_LINK = 'This reset link is invalid or has expired. Please request a new one.';

/** Accounts a reset may target: active ones, and never seeded demo accounts on a production server. */
const resettable = (config) => ({ status: 'active', ...(config.auth.allowDemoAccounts ? {} : { isDemo: { $ne: true } }) });

/**
 * POST /auth/forgot-password. Always the same answer for any address, so it
 * never reveals whether an account exists. A single-use random token is
 * created; only its SHA-256 hash is stored, with an expiry. When no delivery
 * channel is configured the request fails honestly (503) — nothing is
 * reported as sent. The answer names the channel (`delivery`, a server
 * setting identical for every address) so the page can say truthfully where
 * the link went. The token travels in the link's fragment (#token=…), which
 * browsers never send to a server, and the link is built from APP_URL, never
 * from the request's Host header.
 *
 * SMTP: the e-mail is sent in the background — the answer and its timing must
 * not depend on whether the account exists or how the mail server behaves —
 * so the answer means "requested", never "delivered". If the server does not
 * accept the message, the token is cleared (it was never seen by anyone, and
 * clearing it lets the person request a new link at once).
 */
export async function requestPasswordReset(config, { email }) {
  if (!canDeliver(config)) {
    throw new ApiError(503, 'RESET_UNAVAILABLE', 'Password reset by email is not available yet. Please contact support to regain access to your account.');
  }
  const user = await User.findOne({ email: email.toLowerCase(), ...resettable(config) }).select('+passwordResetExpiresAt');
  if (user) {
    const now = clockNow();
    const issuedAt = user.passwordResetExpiresAt ? user.passwordResetExpiresAt.getTime() - config.passwordReset.ttlMs : 0;
    if (now.getTime() - issuedAt >= RESET_COOLDOWN_MS) {
      const token = randomBytes(32).toString('base64url');
      const tokenHash = hashToken(token);
      const expiresAt = new Date(now.getTime() + config.passwordReset.ttlMs);
      // A new link replaces any earlier one.
      await User.updateOne({ _id: user._id }, { $set: { passwordResetTokenHash: tokenHash, passwordResetExpiresAt: expiresAt } });
      const delivering = deliverPasswordReset(config, { user, link: `${config.appUrl}/reset-password#token=${token}`, expiresAt }).then(async (result) => {
        // Not accepted → no usable link exists; remove the token unless a newer request replaced it.
        if (!result.accepted) await User.updateOne({ _id: user._id, passwordResetTokenHash: tokenHash }, { $unset: { passwordResetTokenHash: 1, passwordResetExpiresAt: 1 } });
        return result;
      });
      if (config.passwordReset.delivery === 'smtp') trackBackground(delivering.catch((error) => logger.error('password reset token cleanup failed', { userId: user._id, error: error.message })));
      else await delivering;
    }
  }
  return { sent: true, delivery: deliveryChannel(config), expiresInMinutes: Math.round(config.passwordReset.ttlMs / 60_000) };
}

/**
 * POST /auth/reset-password. The token must match an unexpired stored hash;
 * using it, changing the password, clearing the token and ending every
 * session happen in ONE atomic update, so a link works once even when two
 * requests race.
 */
export async function resetPassword(config, { token, password }) {
  const tokenHash = hashToken(token);
  const now = clockNow();
  const user = await User.findOne({ passwordResetTokenHash: tokenHash, passwordResetExpiresAt: { $gt: now }, ...resettable(config) }).select('+passwordHash');
  if (!user) throw badRequest(INVALID_LINK);
  if (await verifyPassword(password, user.passwordHash)) throw badRequest('Choose a password you have not used before.', { password: 'Use a different password from your current one.' });
  const passwordHash = await hashPassword(password);
  const updated = await User.findOneAndUpdate(
    { _id: user._id, passwordResetTokenHash: tokenHash, passwordResetExpiresAt: { $gt: now } },
    { $set: { passwordHash, lastPasswordChangedAt: now }, $unset: { passwordResetTokenHash: 1, passwordResetExpiresAt: 1 }, $inc: { tokenVersion: 1 } },
  );
  if (!updated) throw badRequest(INVALID_LINK);
  // The token-version bump already invalidates every cookie; the session records go too.
  await endAllSessions(updated._id);
  return { ok: true };
}
