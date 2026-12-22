import * as authService from '../services/auth.service.js';
import { endAllSessions, endSessionForToken, issueSessionCookie, startSession } from '../services/session.service.js';
import { publicUser } from '../services/views.js';
import { created, ok } from '../utils/respond.js';
import { clearSessionCookie, SESSION_COOKIE } from '../utils/session.js';

/** Response shape matches the frontend authService: { user }. */

export async function login(req, res) {
  const { config } = req.app.locals;
  const { remember, ...credentials } = req.valid.body;
  const user = await authService.login(credentials, { allowDemoAccounts: config.auth.allowDemoAccounts });
  await startSession(res, config, user, { remember });
  ok(res, { user: publicUser(user) });
}

export async function registerCheck(req, res) {
  await authService.assertRegistrationAvailable(req.valid.body);
  ok(res, { available: true });
}

export async function register(req, res) {
  const user = await authService.registerPatient(req.valid.body);
  await startSession(res, req.app.locals.config, user, { remember: true });
  created(res, { user: publicUser(user) });
}

/** Ends the session on the server (not just in this browser) and clears the cookie. */
export async function logout(req, res) {
  const { config } = req.app.locals;
  await endSessionForToken(config, req.cookies?.[SESSION_COOKIE]);
  clearSessionCookie(res, config);
  ok(res, { ok: true });
}

export function me(req, res) {
  ok(res, { user: publicUser(req.user) });
}

export async function updateProfile(req, res) {
  ok(res, { user: publicUser(await authService.updateProfile(req.user, req.valid.body)) });
}

/**
 * Other sessions end with the password change; this one is kept (same record, same absolute end)
 * and its cookie re-issued with the new token version, so the user stays signed in here.
 */
export async function changePassword(req, res) {
  const { config } = req.app.locals;
  const updated = await authService.changePassword(req.user, req.valid.body);
  await endAllSessions(updated._id, { except: req.session._id });
  issueSessionCookie(res, config, updated, req.session);
  ok(res, { ok: true });
}

export async function forgotPassword(req, res) {
  ok(res, await authService.requestPasswordReset(req.app.locals.config, req.valid.body));
}

export async function resetPassword(req, res) {
  ok(res, await authService.resetPassword(req.app.locals.config, req.valid.body));
}
