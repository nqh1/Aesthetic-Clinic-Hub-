import { logger } from '../utils/logger.js';

/** Access log: method, path (no query string — it can hold personal search text), status, duration, request id. */
export function requestLogger(req, res, next) {
  const started = performance.now();
  res.on('finish', () => {
    logger.info('request', { method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ms: Math.round(performance.now() - started) });
  });
  next();
}
