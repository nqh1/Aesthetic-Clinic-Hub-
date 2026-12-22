import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/**
 * Runtime configuration, read from environment variables (server/.env in
 * development — see .env.example) and validated once at startup. Invalid or
 * missing values stop the server with a list of every problem, instead of
 * failing later on the first request.
 */

const SERVER_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PLACEHOLDER_SECRET = /replace|change[-_ ]?me|example|placeholder/i;

export class ConfigError extends Error {
  constructor(problems) {
    super(`Invalid server configuration:\n${problems.map((problem) => `  • ${problem}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

const booleanString = z
  .enum(['true', 'false'], { errorMap: () => ({ message: 'must be "true" or "false"' }) })
  .transform((value) => value === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  MONGODB_URI: z
    .string({ required_error: 'is required — e.g. mongodb://127.0.0.1:27017/aesthetic_clinic_hub or a MongoDB Atlas mongodb+srv:// URI' })
    .trim()
    .regex(/^mongodb(\+srv)?:\/\/\S+$/, 'must be a mongodb:// or mongodb+srv:// connection string'),
  MONGODB_SERVER_SELECTION_TIMEOUT_MS: z.coerce.number().int().min(500).default(5000),
  JWT_SECRET: z
    .string({ required_error: 'is required — a long random value (e.g. `node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"`)' })
    .min(32, 'must be at least 32 characters'),
  /** Absolute lifetime of a sign-in without "Remember me" (browser-session cookie). */
  SESSION_TTL_HOURS: z.coerce.number().positive().max(24 * 7).default(12),
  /**
   * Absolute lifetime of a remembered sign-in. Must exceed SESSION_IDLE_DAYS, or the approved 60-day
   * inactivity rule never takes effect (a 30-day cap would end every session first) — hence 90 days,
   * the previous configured maximum. Confirm or change it (docs/supervisor-decisions.md J).
   */
  REMEMBER_ME_DAYS: z.coerce.number().int().positive().max(365).default(90),
  /** Approved policy (Phase 7): a session ends after 60 days without qualifying activity. */
  SESSION_IDLE_DAYS: z.coerce.number().int().min(1).max(365).default(60),
  /** Where rate-limit counters live: "memory" (one process) or "mongodb" (shared by every API instance). */
  RATE_LIMIT_STORE: z.enum(['memory', 'mongodb']).optional(),
  CLIENT_ORIGINS: z
    .string()
    .default('http://localhost:5173')
    .transform((value) => value.split(',').map((origin) => origin.trim().replace(/\/$/, '')).filter(Boolean))
    .pipe(z.array(z.string().url('must be a comma-separated list of origins, e.g. http://localhost:5173')).min(1)),
  COOKIE_SECURE: booleanString.optional(),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  MEDIA_DIR: z.string().default('../src/assets/images'),
  LOG_REQUESTS: booleanString.optional(),
  /** Public address of the frontend, used to build links in messages (defaults to the first CLIENT_ORIGINS entry). */
  APP_URL: z
    .string()
    .trim()
    .url('must be the frontend URL, e.g. https://aestheticclinichub.sa')
    .refine((value) => /^https?:\/\//.test(value) && !/[?#]/.test(value), 'must be an http(s) address without a query or fragment')
    .optional(),
  /**
   * How password-reset links reach people (services/delivery.service.js). "smtp" sends e-mail through
   * the SMTP server below (Phase 7); "outbox" (development default) writes each message to a file in
   * DEV_OUTBOX_DIR; "memory" is for the automated tests; "disabled" (production default) makes the
   * endpoint answer 503 instead of pretending to send one. "log" is the old name of "outbox".
   */
  PASSWORD_RESET_DELIVERY: z.enum(['smtp', 'outbox', 'log', 'memory', 'disabled']).optional(),
  // ── SMTP (only read when PASSWORD_RESET_DELIVERY=smtp) ──
  SMTP_HOST: z.string().trim().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  /** true = TLS from the first byte (implicit TLS, usually port 465); false = plain connection upgraded with STARTTLS. */
  SMTP_SECURE: booleanString.optional(),
  /** With SMTP_SECURE=false: refuse servers that do not offer STARTTLS (default true; production cannot turn it off). */
  SMTP_REQUIRE_TLS: booleanString.optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  /** Sender, e.g. "Aesthetic Clinic Hub <no-reply@your-domain>" — an address the SMTP account may send as. */
  SMTP_FROM: z.string().trim().min(3).optional(),
  SMTP_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(10_000),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(30),
  /** Development outbox folder (relative to server/; git-ignored). */
  DEV_OUTBOX_DIR: z.string().trim().min(1).default('.dev-outbox'),
});

/** Parses and validates `env`; throws ConfigError listing every problem. */
export function loadConfig(env = process.env) {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(result.error.issues.map((issue) => `${issue.path.join('.') || 'env'} ${issue.message}`));
  }
  const values = result.data;
  const production = values.NODE_ENV === 'production';
  const cookieSecure = values.COOKIE_SECURE ?? production;

  const problems = [];
  if (production && PLACEHOLDER_SECRET.test(values.JWT_SECRET)) problems.push('JWT_SECRET still contains the .env.example placeholder text');
  if (values.COOKIE_SAME_SITE === 'none' && !cookieSecure) problems.push('COOKIE_SAME_SITE=none requires COOKIE_SECURE=true (browsers reject it otherwise)');
  if (production && !cookieSecure) problems.push('COOKIE_SECURE must be true in production');
  const requestedDelivery = values.PASSWORD_RESET_DELIVERY ?? { production: 'disabled', test: 'memory' }[values.NODE_ENV] ?? 'outbox';
  if (production && !['disabled', 'smtp'].includes(requestedDelivery)) {
    problems.push(`PASSWORD_RESET_DELIVERY=${requestedDelivery} is for development only — it would write reset links to production logs or files on the server; use "smtp" with a configured SMTP server, or "disabled"`);
  }
  const smtp = requestedDelivery === 'smtp' ? smtpSettings(values, { production, problems }) : null;
  if (requestedDelivery === 'memory' && values.NODE_ENV !== 'test') problems.push('PASSWORD_RESET_DELIVERY=memory is for the automated tests only (NODE_ENV=test)');
  // "log" no longer writes links to the log: it is kept as an alias of the development outbox.
  const resetDelivery = requestedDelivery === 'log' ? 'outbox' : requestedDelivery;
  if (problems.length) throw new ConfigError(problems);

  const warnings = [];
  if (values.REMEMBER_ME_DAYS <= values.SESSION_IDLE_DAYS) {
    warnings.push(`REMEMBER_ME_DAYS=${values.REMEMBER_ME_DAYS} is not longer than SESSION_IDLE_DAYS=${values.SESSION_IDLE_DAYS}: remembered sessions reach their absolute end before the inactivity timeout can apply`);
  }

  return Object.freeze({
    warnings: Object.freeze(warnings),
    env: values.NODE_ENV,
    isProduction: production,
    isTest: values.NODE_ENV === 'test',
    port: values.PORT,
    mongo: Object.freeze({ uri: values.MONGODB_URI, serverSelectionTimeoutMS: values.MONGODB_SERVER_SELECTION_TIMEOUT_MS }),
    auth: Object.freeze({
      jwtSecret: values.JWT_SECRET,
      sessionTtlMs: values.SESSION_TTL_HOURS * 3600 * 1000,
      rememberMeTtlMs: values.REMEMBER_ME_DAYS * 24 * 3600 * 1000,
      /** Seeded demo accounts (published shared password) may sign in everywhere except production. */
      allowDemoAccounts: !production,
      /** A session ends after this long without qualifying activity (services/session.service.js). */
      idleTimeoutMs: values.SESSION_IDLE_DAYS * 24 * 3600 * 1000,
    }),
    rateLimit: Object.freeze({ store: values.RATE_LIMIT_STORE ?? (production ? 'mongodb' : 'memory') }),
    cookies: Object.freeze({ secure: cookieSecure, sameSite: values.COOKIE_SAME_SITE }),
    clientOrigins: Object.freeze(values.CLIENT_ORIGINS),
    trustProxy: values.TRUST_PROXY,
    mediaDir: path.resolve(SERVER_ROOT, values.MEDIA_DIR),
    logRequests: values.LOG_REQUESTS ?? values.NODE_ENV === 'development',
    appUrl: (values.APP_URL ?? values.CLIENT_ORIGINS[0]).replace(/\/$/, ''),
    passwordReset: Object.freeze({
      delivery: resetDelivery,
      ttlMs: values.PASSWORD_RESET_TTL_MINUTES * 60_000,
      outboxDir: path.resolve(SERVER_ROOT, values.DEV_OUTBOX_DIR),
      /** Set when the deprecated "log" value was used, so the server can say links now go to the outbox. */
      deprecatedLogSetting: requestedDelivery === 'log',
    }),
    /** SMTP settings (password included) — never log or return this object. */
    smtp,
  });
}

const ADDRESS = /^(?:[^<>@\s][^<>]*\s)?<?[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>?$/;

/** Validates the SMTP settings for PASSWORD_RESET_DELIVERY=smtp (problems are appended, values never echoed). */
function smtpSettings(values, { production, problems }) {
  if (!values.SMTP_HOST) problems.push('SMTP_HOST is required when PASSWORD_RESET_DELIVERY=smtp');
  if (!values.SMTP_PORT) problems.push('SMTP_PORT is required when PASSWORD_RESET_DELIVERY=smtp (e.g. 587 with STARTTLS or 465 with SMTP_SECURE=true — use what your provider documents)');
  if (!values.SMTP_FROM) problems.push('SMTP_FROM is required when PASSWORD_RESET_DELIVERY=smtp (an address the SMTP account may send as)');
  else if (!ADDRESS.test(values.SMTP_FROM)) problems.push('SMTP_FROM must be an e-mail address, optionally with a name: "Name <address@domain>"');
  if (Boolean(values.SMTP_USER) !== Boolean(values.SMTP_PASS)) problems.push('SMTP_USER and SMTP_PASS must be set together (or both left empty for a server that needs no login)');
  const secure = values.SMTP_SECURE ?? false;
  const requireTls = values.SMTP_REQUIRE_TLS ?? true;
  if (production && !secure && !requireTls) problems.push('SMTP_REQUIRE_TLS=false is not allowed in production: mail (with reset links) would cross the network unencrypted');
  if (production && !values.APP_URL) problems.push('APP_URL is required in production when PASSWORD_RESET_DELIVERY=smtp (reset links are built from it, never from the request)');
  else if (production && !values.APP_URL.startsWith('https://')) problems.push('APP_URL must be an https:// address in production (reset links carry a secret token)');
  return Object.freeze({
    host: values.SMTP_HOST,
    port: values.SMTP_PORT,
    secure,
    requireTls,
    user: values.SMTP_USER || null,
    pass: values.SMTP_PASS || null,
    from: values.SMTP_FROM,
    timeoutMs: values.SMTP_TIMEOUT_MS,
  });
}

/** Connection string with the password masked, for logs. */
export const redactMongoUri = (uri) => uri.replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:****@');
