import { RateLimitCounter } from '../models/index.js';
import { forbidden, tooManyRequests } from '../utils/ApiError.js';
import { now } from '../utils/clock.js';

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
 * Rate-limit counter stores. Both count per key in a fixed window that starts
 * with the key's first request (same behaviour, so switching stores changes
 * nothing for clients):
 *   - memoryStore(): this process only — fine for a single API instance;
 *   - mongoStore(): one document per key in `ratelimitcounters`, updated in a
 *     single atomic operation, so every API instance shares the counts. Expired
 *     counters are removed by a TTL index. Uses the existing MongoDB — no new
 *     service. Chosen with RATE_LIMIT_STORE (default: mongodb in production).
 * Time comes from utils/clock.js so tests can move it.
 */
export function memoryStore() {
  const hits = new Map();
  return {
    async hit(key, windowMs) {
      const current = now().getTime();
      for (const [stored, entry] of hits) if (entry.resetAt <= current) hits.delete(stored);
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= current) {
        const fresh = { count: 1, resetAt: current + windowMs };
        hits.set(key, fresh);
        return fresh;
      }
      entry.count += 1;
      return entry;
    },
  };
}

export function mongoStore() {
  return {
    async hit(key, windowMs) {
      const current = now();
      const fresh = new Date(current.getTime() + windowMs);
      const expired = { $or: [{ $eq: [{ $type: '$resetAt' }, 'missing'] }, { $lte: ['$resetAt', current] }] };
      // One atomic update: start a new window when the old one has ended, otherwise count this request.
      const doc = await RateLimitCounter.findOneAndUpdate(
        { _id: key },
        [
          {
            $set: {
              count: { $cond: [expired, 1, { $add: ['$count', 1] }] },
              resetAt: { $cond: [expired, fresh, '$resetAt'] },
              expiresAt: { $cond: [expired, fresh, '$resetAt'] },
            },
          },
        ],
        { upsert: true, new: true, lean: true },
      );
      return { count: doc.count, resetAt: new Date(doc.resetAt).getTime() };
    },
  };
}

/** The store selected by config.rateLimit.store. */
export const createRateLimitStore = (config) => (config.rateLimit?.store === 'mongodb' ? mongoStore() : memoryStore());

/**
 * Fixed-window rate limiter for sensitive endpoints (sign-in, registration,
 * bookings). The client is `req.ip`, which honours `TRUST_PROXY`: behind N
 * trusted proxies it is the real client; with 0, a forged X-Forwarded-For
 * header is ignored. A store failure (database down) is passed on as an error
 * (503), never treated as "allowed".
 */
export function rateLimit({ windowMs, max, keyPrefix, store = memoryStore() }) {
  const limiter = async (req, res, next) => {
    try {
      const { count, resetAt } = await store.hit(`${keyPrefix}:${req.ip}`, windowMs);
      if (count > max) {
        res.set('Retry-After', String(Math.max(1, Math.ceil((resetAt - now().getTime()) / 1000))));
        return next(tooManyRequests());
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
  return Object.defineProperty(limiter, 'name', { value: `rateLimit(${keyPrefix}: ${max} per ${Math.round(windowMs / 60_000)} min)` });
}
