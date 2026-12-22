import mongoose from 'mongoose';
import { createApp } from './app.js';
import { ConfigError, loadConfig, redactMongoUri } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './db/connection.js';

/** Entry point: validate config → connect MongoDB → listen → shut down cleanly. */

let config;
try {
  config = loadConfig();
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(`${error.message}\n\nCopy server/.env.example to server/.env and fill in the values (see server/README.md).`);
  process.exit(1);
}

try {
  await connectDatabase(config.mongo, { autoIndex: !config.isProduction });
  console.log(`[db] Connected to MongoDB (${redactMongoUri(config.mongo.uri)})`);
} catch (error) {
  console.error(`[db] Could not connect to MongoDB at ${redactMongoUri(config.mongo.uri)}: ${error.message}\nIs MongoDB running and is MONGODB_URI correct? (see server/README.md)`);
  process.exit(1);
}
mongoose.connection.on('disconnected', () => console.warn('[db] Disconnected from MongoDB — retrying…'));
mongoose.connection.on('reconnected', () => console.log('[db] Reconnected to MongoDB'));

const server = createApp(config).listen(config.port, () => {
  console.log(`[api] Listening on http://localhost:${config.port} (${config.env}) — allowed origins: ${config.clientOrigins.join(', ')}`);
});
server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `[api] Port ${config.port} is already in use. Set PORT in server/.env.` : error);
  process.exit(1);
});

async function shutdown(signal) {
  console.log(`[api] ${signal} received — shutting down`);
  server.close(async () => {
    await disconnectDatabase();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
