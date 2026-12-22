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
  SESSION_TTL_HOURS: z.coerce.number().positive().max(24 * 7).default(12),
  REMEMBER_ME_DAYS: z.coerce.number().int().positive().max(90).default(30),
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
  APP_URL: z.string().url('must be the frontend URL, e.g. https://aestheticclinichub.sa').optional(),
  /**
   * How password-reset links reach people. "log" (development only) writes the link to the
   * server log; "disabled" makes the endpoint answer 503 instead of pretending to send one.
   * No e-mail/SMS provider is integrated yet (see server/README.md).
   */
  PASSWORD_RESET_DELIVERY: z.enum(['log', 'disabled']).optional(),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(30),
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
  const resetDelivery = values.PASSWORD_RESET_DELIVERY ?? (production ? 'disabled' : 'log');
  if (production && resetDelivery === 'log') problems.push('PASSWORD_RESET_DELIVERY=log would write reset links to production logs; use "disabled" until an e-mail provider is configured');
  if (problems.length) throw new ConfigError(problems);

  return Object.freeze({
    env: values.NODE_ENV,
    isProduction: production,
    isTest: values.NODE_ENV === 'test',
    port: values.PORT,
    mongo: Object.freeze({ uri: values.MONGODB_URI, serverSelectionTimeoutMS: values.MONGODB_SERVER_SELECTION_TIMEOUT_MS }),
    auth: Object.freeze({
      jwtSecret: values.JWT_SECRET,
      sessionTtlMs: values.SESSION_TTL_HOURS * 3600 * 1000,
      rememberMeTtlMs: values.REMEMBER_ME_DAYS * 24 * 3600 * 1000,
    }),
    cookies: Object.freeze({ secure: cookieSecure, sameSite: values.COOKIE_SAME_SITE }),
    clientOrigins: Object.freeze(values.CLIENT_ORIGINS),
    trustProxy: values.TRUST_PROXY,
    mediaDir: path.resolve(SERVER_ROOT, values.MEDIA_DIR),
    logRequests: values.LOG_REQUESTS ?? values.NODE_ENV === 'development',
    appUrl: (values.APP_URL ?? values.CLIENT_ORIGINS[0]).replace(/\/$/, ''),
    passwordReset: Object.freeze({ delivery: resetDelivery, ttlMs: values.PASSWORD_RESET_TTL_MINUTES * 60_000 }),
  });
}

/** Connection string with the password masked, for logs. */
export const redactMongoUri = (uri) => uri.replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:****@');
