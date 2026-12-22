import { existsSync, readFileSync } from 'node:fs';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestId } from './middleware/requestId.js';
import { requestLogger } from './middleware/requestLogger.js';
import { originGuard } from './middleware/security.js';
import { createApiRouter } from './routes/index.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** Builds the Express app (no network listener — tests call this directly). */
export function createApp(config) {
  const app = express();
  app.locals.config = config;
  app.locals.version = version;
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  // First: every later middleware, service and log line of this request sees its id (MTN-3).
  app.use(requestId);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
  if (config.logRequests) app.use(requestLogger);
  // Only the configured front-end origins may make credentialed (cookie) requests.
  const allowed = new Set(config.clientOrigins);
  app.use(cors({ origin: (origin, callback) => callback(null, !origin || allowed.has(origin)), credentials: true, exposedHeaders: ['X-Request-Id'] }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // Seeded images (/media/clinics/…) — the frontend's asset folder in development; a CDN / object store later.
  if (existsSync(config.mediaDir)) app.use('/media', express.static(config.mediaDir, { index: false, dotfiles: 'ignore', maxAge: config.isProduction ? '7d' : 0 }));

  app.use('/api', originGuard(config.clientOrigins), createApiRouter(config));
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
