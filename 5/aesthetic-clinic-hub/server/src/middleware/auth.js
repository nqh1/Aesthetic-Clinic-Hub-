import { User } from '../models/index.js';
import { forbidden, unauthorized } from '../utils/ApiError.js';
import { clearSessionCookie, SESSION_COOKIE, verifySession } from '../utils/session.js';

/**
 * Resolves the session cookie to a live user. The user is reloaded on every
 * request, so a suspension or password change (tokenVersion bump) ends
 * existing sessions immediately.
 */
async function resolveUser(req, res) {
  const { config } = req.app.locals;
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  const payload = verifySession(config, token);
  const user = payload && (await User.findById(payload.sub).select('+tokenVersion'));
  if (!user || user.status !== 'active' || user.tokenVersion !== payload.tv) {
    clearSessionCookie(res, config);
    return null;
  }
  return user;
}

/** Requires a signed-in user (401 otherwise); sets req.user. */
export async function authenticate(req, res, next) {
  const user = await resolveUser(req, res);
  if (!user) return next(unauthorized('Your session has expired. Please sign in again.'));
  req.user = user;
  return next();
}

/** Attaches req.user when a valid session exists; never rejects. */
export async function optionalAuth(req, res, next) {
  req.user = await resolveUser(req, res);
  next();
}

/** Role authorisation. Use after `authenticate`. */
export const requireRole =
  (...roles) =>
  (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden());
    return next();
  };
