import jwt from 'jsonwebtoken';

/**
 * Session = a signed JWT (HS256) in an HTTP-only cookie. The token holds
 * only the user id (`sub`) and the user's `tokenVersion` (`tv`); every
 * request reloads the user, so suspensions and password changes take effect
 * immediately. "Remember me" sets a persistent cookie; otherwise it is a
 * browser-session cookie with a shorter token lifetime.
 */
export const SESSION_COOKIE = 'ach_session';
const ISSUER = 'aesthetic-clinic-hub';

export function signSession(config, user, { remember }) {
  const ttlMs = remember ? config.auth.rememberMeTtlMs : config.auth.sessionTtlMs;
  const token = jwt.sign({ sub: user._id ?? user.id, tv: user.tokenVersion ?? 0 }, config.auth.jwtSecret, {
    algorithm: 'HS256',
    issuer: ISSUER,
    expiresIn: Math.floor(ttlMs / 1000),
  });
  return { token, ttlMs };
}

/** Returns the verified payload, or null for a missing, expired, tampered or wrongly signed token. */
export function verifySession(config, token) {
  if (!token) return null;
  try {
    return jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'], issuer: ISSUER });
  } catch {
    return null;
  }
}

export function cookieOptions(config, { remember, ttlMs } = {}) {
  return {
    httpOnly: true,
    secure: config.cookies.secure,
    sameSite: config.cookies.sameSite,
    path: '/',
    ...(remember && ttlMs ? { maxAge: ttlMs } : {}),
  };
}

export function setSessionCookie(res, config, user, { remember = true } = {}) {
  const { token, ttlMs } = signSession(config, user, { remember });
  res.cookie(SESSION_COOKIE, token, cookieOptions(config, { remember, ttlMs }));
}

export function clearSessionCookie(res, config) {
  res.clearCookie(SESSION_COOKIE, cookieOptions(config));
}
