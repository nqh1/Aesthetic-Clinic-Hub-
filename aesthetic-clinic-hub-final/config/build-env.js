/**
 * Frontend configuration safety checks, run by vite.config.js before every
 * dev-server start and build (and unit-tested in test/build-env.test.js).
 *
 * The three ways to run the frontend:
 *   npm run dev          development server — mock data by default; any VITE_* setting allowed
 *   npm run build        PRODUCTION build — must use the real API, explicitly configured
 *   npm run build:demo   demo build (vite build --mode demo) — mock data and demo accounts on purpose
 *
 * A production build therefore refuses to start when VITE_USE_MOCK_API is not
 * exactly "false" (unset means mock data), when VITE_API_DOMAINS is set (that
 * mixes mock and API data), or when VITE_API_BASE_URL is missing or unsafe.
 * Every mode refuses server-only secrets with a VITE_ prefix, because VITE_
 * variables are bundled into code that every visitor can read.
 */

export const DEMO_MODE = 'demo';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const SECRET_NAME = /SECRET|PASSWORD|PASSWD|PRIVATE|MONGODB|JWT|SMTP|MAIL_API|API_KEY|TOKEN/i;

/** Why a VITE_API_BASE_URL value is unsafe for a production build, or null when it is fine. */
function apiBaseUrlProblem(value) {
  if (value.startsWith('//')) return 'must not be protocol-relative';
  if (value.startsWith('/')) return null; // same origin, behind the site's reverse proxy (e.g. /api)
  let url;
  try {
    url = new URL(value);
  } catch {
    return 'must be a path on the same site (e.g. /api) or an absolute https:// URL';
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) return null; // local production-mode testing only
  return 'must use https:// (plain http:// is accepted for localhost only)';
}

/**
 * @param {{ command: 'serve' | 'build', mode: string, env: Record<string, string | undefined> }} options
 *   `env` holds the VITE_* variables Vite will bundle (loadEnv(mode, root, 'VITE_')).
 * @returns {string[]} problems — empty when the configuration is safe for this command and mode.
 */
export function checkFrontendEnv({ command, mode, env }) {
  const problems = [];
  const value = (name) => (env[name] ?? '').trim();
  const mock = value('VITE_USE_MOCK_API');

  Object.keys(env)
    .filter((name) => name.startsWith('VITE_') && SECRET_NAME.test(name.slice(5)))
    .forEach((name) => problems.push(`${name} looks like a server secret, but every VITE_ variable is bundled into the browser code. Keep secrets in server/.env without the VITE_ prefix.`));
  if (mock && !['true', 'false'].includes(mock)) problems.push(`VITE_USE_MOCK_API must be "true" or "false" (got "${mock}").`);

  if (command !== 'build') return problems;

  if (mode === DEMO_MODE) {
    if (mock === 'false') problems.push('A demo build (npm run build:demo) runs on mock data: remove VITE_USE_MOCK_API=false, or use npm run build for the real API.');
    if (value('VITE_API_DOMAINS')) problems.push('A demo build (npm run build:demo) cannot mix in live API domains: remove VITE_API_DOMAINS.');
    return problems;
  }

  // Every other build mode is a production build.
  if (mock !== 'false') {
    problems.push(`A production build must use the real API: set VITE_USE_MOCK_API=false (it is ${mock ? `"${mock}"` : 'unset, which means mock data'}). To build the offline demo on purpose, use npm run build:demo.`);
  }
  if (value('VITE_API_DOMAINS')) problems.push('VITE_API_DOMAINS mixes mock and API data and is for development only: remove it from the production build (VITE_USE_MOCK_API=false serves every domain from the API).');
  const base = value('VITE_API_BASE_URL');
  if (!base) problems.push('VITE_API_BASE_URL is required for a production build: "/api" when the site\'s reverse proxy forwards /api to the Express API, or the API\'s https:// address.');
  else {
    const problem = apiBaseUrlProblem(base);
    if (problem) problems.push(`VITE_API_BASE_URL ${problem} (got "${base}").`);
  }
  return problems;
}

/** The error Vite shows when the checks fail. */
export function frontendEnvError(problems, { command, mode }) {
  const what = command === 'build' ? (mode === DEMO_MODE ? 'demo build' : 'production build') : 'development server';
  return new Error(
    [`Unsafe frontend configuration for the ${what} — nothing was built:`, ...problems.map((problem) => `  • ${problem}`), '', 'Settings come from the environment and from .env, .env.local, .env.[mode] files (see .env.example and README "Configuration").'].join('\n'),
  );
}
