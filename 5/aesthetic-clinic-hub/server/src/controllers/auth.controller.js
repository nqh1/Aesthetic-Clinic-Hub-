import * as authService from '../services/auth.service.js';
import { publicUser } from '../services/views.js';
import { created, ok } from '../utils/respond.js';
import { clearSessionCookie, SESSION_COOKIE, setSessionCookie, verifySession } from '../utils/session.js';

/** Response shape matches the frontend authService: { user }. */

export async function login(req, res) {
  const { remember, ...credentials } = req.valid.body;
  const user = await authService.login(credentials);
  setSessionCookie(res, req.app.locals.config, user, { remember });
  ok(res, { user: publicUser(user) });
}

export async function registerCheck(req, res) {
  await authService.assertRegistrationAvailable(req.valid.body);
  ok(res, { available: true });
}

export async function register(req, res) {
  const user = await authService.registerPatient(req.valid.body);
  setSessionCookie(res, req.app.locals.config, user, { remember: true });
  created(res, { user: publicUser(user) });
}

export function logout(req, res) {
  clearSessionCookie(res, req.app.locals.config);
  ok(res, { ok: true });
}

export function me(req, res) {
  ok(res, { user: publicUser(req.user) });
}

export async function updateProfile(req, res) {
  ok(res, { user: publicUser(await authService.updateProfile(req.user, req.valid.body)) });
}

/** Other sessions end with the password change; this one is re-issued so the user stays signed in here. */
export async function changePassword(req, res) {
  const { config } = req.app.locals;
  const current = verifySession(config, req.cookies?.[SESSION_COOKIE]);
  const remember = current ? (current.exp - current.iat) * 1000 > config.auth.sessionTtlMs : false;
  const updated = await authService.changePassword(req.user, req.valid.body);
  setSessionCookie(res, config, updated, { remember });
  ok(res, { ok: true });
}

export async function forgotPassword(req, res) {
  ok(res, await authService.requestPasswordReset(req.app.locals.config, req.valid.body));
}

export async function resetPassword(req, res) {
  ok(res, await authService.resetPassword(req.valid.body));
}
