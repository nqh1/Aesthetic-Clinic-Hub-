import { forbidden, unauthorized } from '../utils/ApiError.js';
import { clearSessionCookie, SESSION_COOKIE } from '../utils/session.js';
import { recordActivity, resolveSession } from '../services/session.service.js';

/**
 * Resolves the session cookie to a live user (services/session.service.js:
 * record exists, absolute end not passed, not idle for 60 days, account
 * active). Suspensions, logouts and password changes take effect on the next
 * request. A request the user caused also counts as session activity unless
 * it is passive (see `passiveRequest` and the `X-Session-Activity: background`
 * header the frontend sends for automatic requests).
 */
async function resolveUser(req, res) {
  const { config } = req.app.locals;
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  const { user, session } = await resolveSession(config, token);
  if (!user) {
    clearSessionCookie(res, config);
    return null;
  }
  req.session = session;
  const background = req.passiveRequest || req.get('x-session-activity') === 'background';
  if (!background) await recordActivity(session);
  return user;
}

/** Marks a route whose calls are automatic (e.g. the session check when the app starts): they never extend a session. */
export function passiveRequest(req, _res, next) {
  req.passiveRequest = true;
  next();
}

/** Requires a signed-in user (401 otherwise); sets req.user and req.session. */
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

/** Role authorisation. Use after `authenticate`. Named after its roles, so the route inventory can list them. */
export function requireRole(...roles) {
  const guard = (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden());
    return next();
  };
  return Object.defineProperty(guard, 'name', { value: `requireRole(${roles.join(', ')})` });
}
