import { databaseState, pingDatabase } from '../db/connection.js';
import { ApiError } from '../utils/ApiError.js';
import { ok } from '../utils/respond.js';

const started = Date.now();

/** GET /api/health — liveness: the process is up (always 200 while it runs). */
export function health(req, res) {
  const { config, version } = req.app.locals;
  ok(res, { status: 'ok', service: 'aesthetic-clinic-hub-api', version, environment: config.env, uptimeSeconds: Math.round((Date.now() - started) / 1000), database: databaseState() });
}

/** GET /api/health/db — readiness: round-trips a ping to MongoDB (503 when unreachable). */
export async function databaseHealth(_req, res) {
  try {
    const latencyMs = await pingDatabase();
    ok(res, { status: 'ok', database: 'connected', latencyMs });
  } catch {
    throw new ApiError(503, 'DATABASE_UNAVAILABLE', 'The database is not reachable.', { details: { database: databaseState() } });
  }
}
