import { currentRequestId } from './requestContext.js';

/**
 * Structured logs: one JSON object per line, with the current request id, so
 * every line of one request can be found together. Never pass passwords,
 * tokens, cookies or personal data in `fields`; known secret keys are masked
 * as a safety net.
 */
const SECRET_KEYS = /pass(word)?|token|secret|cookie|authorization|hash/i;

function clean(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, SECRET_KEYS.test(key) ? '[redacted]' : value]));
}

function write(level, msg, fields = {}) {
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg, requestId: currentRequestId() ?? undefined, ...clean(fields) });
  if (level === 'error' || level === 'warn') process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

export const logger = {
  info: (msg, fields) => write('info', msg, fields),
  warn: (msg, fields) => write('warn', msg, fields),
  error: (msg, fields) => write('error', msg, fields),
};
