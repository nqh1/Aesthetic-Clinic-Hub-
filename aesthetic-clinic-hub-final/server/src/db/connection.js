import mongoose from 'mongoose';

/**
 * MongoDB connection lifecycle (Mongoose default connection).
 * Indexes are built automatically outside production; in production run
 * `npm run db:indexes` during deployment instead of building on startup.
 */

const STATES = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };

export async function connectDatabase({ uri, serverSelectionTimeoutMS }, { autoIndex = true } = {}) {
  mongoose.set('strictQuery', true);
  // No command buffering: while the database is unreachable, requests fail at once with
  // 503 DATABASE_UNAVAILABLE instead of hanging until a buffer timeout.
  await mongoose.connect(uri, { serverSelectionTimeoutMS, autoIndex, bufferCommands: false });
  return mongoose.connection;
}

export function databaseState() {
  return STATES[mongoose.connection.readyState] ?? 'unknown';
}

/** Round-trips a `ping` to the server; resolves with the latency in ms. */
export async function pingDatabase() {
  if (mongoose.connection.readyState !== 1) throw new Error('Database is not connected.');
  const started = performance.now();
  await mongoose.connection.db.admin().ping();
  return Math.round((performance.now() - started) * 10) / 10;
}

export async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
}
