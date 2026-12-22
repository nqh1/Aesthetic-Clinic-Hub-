import { isLiveDomain } from '@/constants/config';
import { DEMO_PASSWORD } from '@/data/users';
import { badRequest, generateId, http, mockRequest, unauthorized, wrongPortal } from './apiClient';
import { db } from './mock/mockDb';
import { publicUser } from './mock/selectors';

/** 'auth' calls the REST API when live (VITE_API_DOMAINS / VITE_USE_MOCK_API), else the mock database. */
const LIVE = isLiveDomain('auth');

/**
 * Authentication (FR-1 registration, FR-2 login, UC-1 password reset).
 *
 * ⚠️ MOCK AUTH — while the 'auth' domain is not live, credentials are checked
 * in the browser against mock data and the "session" is just the user id kept
 * by the auth store. It provides no security. When live, the Express API
 * (server/) verifies scrypt password hashes and issues a JWT in an HttpOnly,
 * SameSite cookie that page scripts cannot read. Components depend only on
 * these function signatures, so nothing else changes.
 *
 * REST endpoints (implemented in server/): POST /auth/login, POST /auth/logout,
 * POST /auth/register, POST /auth/register/check, GET /auth/me,
 * POST /auth/forgot-password, POST /auth/reset-password (single-use hashed
 * token, 30 minutes), PATCH /me, PATCH /me/password (other sessions end).
 */

/**
 * Sign-in pages and the roles each one accepts. `patient` is /login; the
 * Provider Hub (/login/provider) has an Administrator tab (`clinic`) and a
 * Practitioner tab (`practitioner`).
 */
export const PORTAL_ROLES = {
  patient: ['patient'],
  clinic: ['clinic', 'admin'],
  practitioner: ['doctor'],
};

/** Where an account signs in. */
export const portalForRole = (role) => Object.keys(PORTAL_ROLES).find((portal) => PORTAL_ROLES[portal].includes(role)) ?? 'patient';

const WRONG_PORTAL_MESSAGES = {
  patient: 'This is a patient account. Patients sign in from the Patient Sanctuary.',
  clinic: 'This is a clinic or administrator account. Switch to the Administrator tab to sign in.',
  practitioner: 'This is a practitioner account. Switch to the Practitioner tab to sign in.',
};

const normalizePhone = (value) => value.replace(/\s|-/g, '').replace(/^(\+?966|0)/, '');

function findByIdentifier(identifier) {
  const value = identifier.trim().toLowerCase();
  // Provider sign in also accepts an MOH facility license (clinic owner) or SCFHS license (practitioner).
  const clinic = db.all('clinics').find((item) => item.licenseNumber.toLowerCase() === value);
  if (clinic) return db.find('users', clinic.ownerId);
  const doctor = db.all('doctors').find((item) => item.scfhsLicense?.toLowerCase() === value);
  if (doctor?.userId) return db.find('users', doctor.userId);
  return db.all('users').find((user) => {
    if (user.email?.toLowerCase() === value) return true;
    return user.phone && normalizePhone(user.phone) === normalizePhone(value) && /\d/.test(value);
  });
}

/**
 * portal: 'patient' | 'clinic' | 'practitioner' (see PORTAL_ROLES). Valid
 * credentials on the wrong page fail with WRONG_PORTAL so the UI can point to
 * the right one. `remember` asks for a persistent session (with the API: a
 * long-lived cookie instead of a browser-session cookie).
 */
export function login({ identifier, password, portal = 'patient', remember = true }) {
  if (LIVE) return http('/auth/login', { method: 'POST', body: { identifier, password, portal, remember } });
  return mockRequest(() => {
    const user = findByIdentifier(identifier);
    const expected = user?.password ?? DEMO_PASSWORD;
    if (!user || password !== expected) throw unauthorized();
    if (user.status === 'suspended') throw unauthorized('This account has been suspended. Please contact support.');
    const allowed = PORTAL_ROLES[portal] ?? PORTAL_ROLES.patient;
    if (!allowed.includes(user.role)) {
      const home = portalForRole(user.role);
      if (portal === 'patient') throw wrongPortal('This is a clinic provider account. Please sign in from the Provider Hub.', home);
      throw wrongPortal(WRONG_PORTAL_MESSAGES[home], home);
    }
    const updated = db.update('users', user.id, { lastLoginAt: new Date().toISOString() });
    return { user: publicUser(updated) };
  });
}

export function logout() {
  if (LIVE) return http('/auth/logout', { method: 'POST' });
  return mockRequest(() => ({ ok: true }), { delay: 150 });
}

/** Restores the session on app start. With the API this reads the HTTP-only cookie (a background request: not activity). */
export function getCurrentUser(userId) {
  if (LIVE) return http('/auth/me', { background: true });
  return mockRequest(() => {
    const user = userId ? db.find('users', userId) : null;
    if (!user || user.status === 'suspended') throw unauthorized('Your session has expired. Please sign in again.');
    return { user: publicUser(user) };
  }, { delay: 120 });
}

/** FR-1 uniqueness: one account per email and per mobile number. */
function assertRegistrationAvailable({ email, phone }) {
  const normalizedEmail = email.trim().toLowerCase();
  const emailTaken = db.all('users').some((user) => user.email?.toLowerCase() === normalizedEmail);
  const phoneTaken = Boolean(phone) && db.all('users').some((user) => user.phone && normalizePhone(user.phone) === normalizePhone(phone));
  if (emailTaken || phoneTaken) {
    throw badRequest(emailTaken ? 'An account with this email already exists.' : 'An account with this mobile number already exists.', {
      ...(emailTaken && { email: 'This email is already registered. Try signing in instead.' }),
      ...(phoneTaken && { phone: 'This mobile number is already registered.' }),
    });
  }
  return normalizedEmail;
}

/** Checks email and mobile before the verification-code step (FR-1). */
export function checkRegistrationAvailability({ email, phone }) {
  if (LIVE) return http('/auth/register/check', { method: 'POST', body: { email, phone } });
  return mockRequest(() => {
    assertRegistrationAvailable({ email, phone });
    return { available: true };
  }, { delay: 250 });
}

/** FR-1: validate → check uniqueness → store user. */
export function register({ name, email, phone, password, district, preferences }) {
  if (LIVE) return http('/auth/register', { method: 'POST', body: { name, email, phone, password, district, preferences } });
  return mockRequest(() => {
    const normalizedEmail = assertRegistrationAvailable({ email, phone });
    const now = new Date().toISOString();
    const user = db.insert('users', {
      id: generateId('usr'),
      name: name.trim(),
      email: normalizedEmail,
      phone,
      password, // mock only — never stored in plain text by the real API
      role: 'patient',
      status: 'active',
      district,
      preferences,
      avatar: null,
      createdAt: now,
      lastLoginAt: now,
    });
    return { user: publicUser(user) };
  });
}

/**
 * Always resolves (never reveals whether an email exists). `delivery` says
 * where the link went, so the page never claims an email that was not sent:
 * the API answers "development-outbox" (a file on the development server) and
 * will answer "email" only once an email provider accepts messages; a
 * production server without a provider answers 503 RESET_UNAVAILABLE. The mock
 * sends nothing ("demo") and returns the reset token so the demo can continue.
 */
export function requestPasswordReset(email) {
  if (LIVE) return http('/auth/forgot-password', { method: 'POST', body: { email } });
  return mockRequest(() => {
    const user = findByIdentifier(email);
    return { sent: true, delivery: 'demo', expiresInMinutes: 30, demoToken: user ? `reset-${user.id}` : null };
  });
}

export function resetPassword({ token, password }) {
  if (LIVE) return http('/auth/reset-password', { method: 'POST', body: { token, password } });
  return mockRequest(() => {
    const userId = token?.startsWith('reset-') ? token.slice(6) : null;
    const user = userId ? db.find('users', userId) : null;
    if (!user) throw badRequest('This reset link is invalid or has expired. Please request a new one.');
    db.update('users', user.id, { password, lastPasswordChangedAt: new Date().toISOString() });
    return { ok: true };
  });
}

export function updateProfile(userId, patch) {
  if (LIVE) return http('/me', { method: 'PATCH', body: patch });
  return mockRequest(() => {
    if (patch.email) {
      const taken = db.all('users').some((user) => user.id !== userId && user.email?.toLowerCase() === patch.email.toLowerCase());
      if (taken) throw badRequest('This email is already used by another account.', { email: 'Email must be unique.' });
    }
    if (patch.phone) {
      const taken = db.all('users').some((user) => user.id !== userId && user.phone && normalizePhone(user.phone) === normalizePhone(patch.phone));
      if (taken) throw badRequest('This mobile number is already used by another account.', { phone: 'Mobile number must be unique.' });
    }
    return { user: publicUser(db.update('users', userId, patch)) };
  });
}

export function changePassword(userId, { currentPassword, newPassword }) {
  if (LIVE) return http('/me/password', { method: 'PATCH', body: { currentPassword, newPassword } });
  return mockRequest(() => {
    const user = db.find('users', userId);
    if ((user.password ?? DEMO_PASSWORD) !== currentPassword) throw badRequest('Your current password is incorrect.', { currentPassword: 'Incorrect password.' });
    if (newPassword === currentPassword) throw badRequest('Choose a password you have not used before.', { newPassword: 'Use a different password from your current one.' });
    db.update('users', userId, { password: newPassword, lastPasswordChangedAt: new Date().toISOString() });
    return { ok: true };
  });
}
