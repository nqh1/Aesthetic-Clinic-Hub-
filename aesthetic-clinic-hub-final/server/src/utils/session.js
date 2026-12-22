import jwt from 'jsonwebtoken';
import { now } from './clock.js';

/**
 * Session cookie = a signed JWT (HS256) in an HTTP-only cookie. The token
 * holds the user id (`sub`), the user's `tokenVersion` (`tv`) and the id of a
 * server-side session record (`sid`, models/Session.js); its `exp` is the
 * session's absolute end. Whether the session is still alive — not logged
 * out, not idle for 60 days — is decided by services/session.service.js on
 * every request, so this module only signs, verifies and sets cookies.
 * Time comes from utils/clock.js, so tests can move it.
 */
export const SESSION_COOKIE = 'ach_session';
const ISSUER = 'aesthetic-clinic-hub';
const seconds = (date) => Math.floor(date.getTime() / 1000);

export function signSessionToken(config, { userId, tokenVersion = 0, sessionId, expiresAt }) {
  return jwt.sign({ sub: userId, tv: tokenVersion, sid: sessionId, iat: seconds(now()), exp: seconds(expiresAt) }, config.auth.jwtSecret, {
    algorithm: 'HS256',
    issuer: ISSUER,
  });
}

/** Returns the verified payload, or null for a missing, expired, tampered or wrongly signed token. */
export function verifySession(config, token) {
  if (!token) return null;
  try {
    return jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'], issuer: ISSUER, clockTimestamp: seconds(now()) });
  } catch {
    return null;
  }
}

/** A remembered session gets a persistent cookie that ends with the session; otherwise a browser-session cookie. */
export function cookieOptions(config, { remember, expiresAt } = {}) {
  return {
    httpOnly: true,
    secure: config.cookies.secure,
    sameSite: config.cookies.sameSite,
    path: '/',
    ...(remember && expiresAt ? { maxAge: Math.max(0, expiresAt.getTime() - now().getTime()) } : {}),
  };
}

export function setSessionCookie(res, config, token, { remember, expiresAt }) {
  res.cookie(SESSION_COOKIE, token, cookieOptions(config, { remember, expiresAt }));
}

export function clearSessionCookie(res, config) {
  res.clearCookie(SESSION_COOKIE, cookieOptions(config));
}
