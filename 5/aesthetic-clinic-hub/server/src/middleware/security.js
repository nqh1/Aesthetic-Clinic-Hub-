import { forbidden, tooManyRequests } from '../utils/ApiError.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence for cookie sessions (OWASP "verify origin with standard
 * headers"): browsers send `Origin` on cross-site writes, and only the
 * configured front-end origins may change state. Requests without an Origin
 * (curl, server-to-server, same-origin GET) are not browser cross-site writes.
 * SameSite=Lax cookies and the CORS allow-list are the other two layers.
 */
export function originGuard(allowedOrigins) {
  const allowed = new Set(allowedOrigins);
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const origin = req.get('origin');
    if (origin && !allowed.has(origin)) return next(forbidden('Cross-site requests are not allowed.'));
    return next();
  };
}

/**
 * Fixed-window rate limiter for sensitive endpoints (sign-in, registration).
 * In-memory: fine for one API instance; use a shared store (e.g. Redis)
 * once the API runs on several instances.
 */
export function rateLimit({ windowMs, max, keyPrefix }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key);
  }, windowMs);
  timer.unref();
  return (req, res, next) => {
    const key = `${keyPrefix}:${req.ip}`;
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return next(tooManyRequests());
    }
    return next();
  };
}
