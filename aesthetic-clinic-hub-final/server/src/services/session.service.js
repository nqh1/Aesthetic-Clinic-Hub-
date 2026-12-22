import { randomBytes } from 'node:crypto';
import { Session, User } from '../models/index.js';
import { now } from '../utils/clock.js';
import { logger } from '../utils/logger.js';
import { setSessionCookie, signSessionToken, verifySession } from '../utils/session.js';

/**
 * Server-side sessions (Phase 7; GP1 FR-2/SEC-5). Every sign-in creates a
 * record; the session cookie names it. A session is valid only while:
 *   - its record exists (logout, password reset and password change delete records);
 *   - its absolute end (`expiresAt`: 12 h, or REMEMBER_ME_DAYS with "Remember me") has not passed;
 *   - it has had qualifying activity within SESSION_IDLE_DAYS (the approved policy: 60 days);
 *   - the account is active, its token version matches, and it is not a demo account on production.
 *
 * Qualifying activity = an authenticated request the user caused (opening a page that loads data,
 * submitting a form). Not activity: the session check when the app starts (`GET /auth/me`) and any
 * request the frontend marks `X-Session-Activity: background`; unauthenticated requests and health
 * checks never touch a session. `lastActivityAt` is written at most every 5 minutes (a negligible
 * error on a 60-day window) with a conditional update, so concurrent requests cannot move it back.
 */
const ACTIVITY_WRITE_INTERVAL_MS = 5 * 60_000;

const newSessionId = () => `ses-${randomBytes(18).toString('base64url')}`;

/** Signs the session cookie for `user` and `session` (also used to re-issue it after a password change). */
export function issueSessionCookie(res, config, user, session) {
  const token = signSessionToken(config, { userId: user._id, tokenVersion: user.tokenVersion ?? 0, sessionId: session._id, expiresAt: session.expiresAt });
  setSessionCookie(res, config, token, { remember: session.remember, expiresAt: session.expiresAt });
}

/** Sign-in or registration: a new session record and its cookie. */
export async function startSession(res, config, user, { remember }) {
  const createdAt = now();
  const lifetime = remember ? config.auth.rememberMeTtlMs : config.auth.sessionTtlMs;
  const session = await Session.create({
    _id: newSessionId(),
    userId: user._id,
    remember: Boolean(remember),
    createdAt,
    lastActivityAt: createdAt,
    expiresAt: new Date(createdAt.getTime() + lifetime),
  });
  issueSessionCookie(res, config, user, session);
  return session;
}

/**
 * Resolves a session cookie. Returns { user, session } or { reason } with reason one of
 * 'invalid' (bad or legacy token), 'ended' (logged out / revoked), 'expired' (absolute end),
 * 'inactive' (idle longer than the timeout), 'account' (suspended, password changed, demo on production).
 */
export async function resolveSession(config, token) {
  const payload = verifySession(config, token);
  if (!payload?.sid) return { reason: 'invalid' };
  const session = await Session.findById(payload.sid).lean();
  if (!session || session.userId !== payload.sub) return { reason: 'ended' };
  const time = now();
  if (session.expiresAt <= time) return { reason: 'expired' };
  if (time - session.lastActivityAt > config.auth.idleTimeoutMs) {
    await Session.deleteOne({ _id: session._id, lastActivityAt: session.lastActivityAt });
    logger.info('session ended after inactivity', { userId: session.userId });
    return { reason: 'inactive' };
  }
  const user = await User.findById(payload.sub).select('+tokenVersion');
  if (!user || user.status !== 'active' || user.tokenVersion !== payload.tv || (user.isDemo && !config.auth.allowDemoAccounts)) return { reason: 'account' };
  return { user, session };
}

/** Moves `lastActivityAt` forward for qualifying activity (throttled; never backwards). */
export async function recordActivity(session) {
  const time = now();
  if (time - session.lastActivityAt < ACTIVITY_WRITE_INTERVAL_MS) return;
  try {
    await Session.updateOne({ _id: session._id, lastActivityAt: { $lt: new Date(time.getTime() - ACTIVITY_WRITE_INTERVAL_MS) } }, { $max: { lastActivityAt: time } });
  } catch (error) {
    // The request itself is still valid; the next qualifying request records the activity.
    logger.warn('session activity not recorded', { error: error.message });
  }
}

/** Logout: deletes the session named by a validly signed cookie (an invalid cookie has nothing to end). */
export async function endSessionForToken(config, token) {
  const payload = verifySession(config, token);
  if (payload?.sid) await Session.deleteOne({ _id: payload.sid, userId: payload.sub });
}

/** Password reset (all sessions) and password change (all but the current one). */
export async function endAllSessions(userId, { except } = {}) {
  const { deletedCount } = await Session.deleteMany({ userId, ...(except ? { _id: { $ne: except } } : {}) });
  return deletedCount;
}
