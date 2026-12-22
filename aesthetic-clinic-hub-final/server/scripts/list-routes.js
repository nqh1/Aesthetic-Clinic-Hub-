/**
 * Prints the API route inventory as a Markdown table, read from the live
 * router (no database connection needed):
 *
 *   npm run routes            (from server/)   or   npm run routes:api   (from the repository root)
 *
 * Columns: access (public / optional session / session), route-level role
 * guard, validated request parts, rate limit, and the controller handler.
 * Record-level rules (own appointment, own clinic, treating doctor) are
 * enforced in the services — see docs/backend-mapping.md §2 and
 * test/authorization.test.js.
 */
import { loadConfig } from '../src/config/env.js';
import { createApiRouter } from '../src/routes/index.js';
import { listRoutes } from '../src/routes/inventory.js';

// Only the router's shape is needed: a throwaway configuration that never connects anywhere.
const config = loadConfig({ NODE_ENV: 'development', MONGODB_URI: 'mongodb://127.0.0.1:27017/route_inventory', JWT_SECRET: 'route-inventory-only-'.repeat(3) });
const routes = listRoutes(createApiRouter(config));
const cell = (value) => (value ? String(value).replaceAll('|', '\\|') : '—');

console.log('| # | Method | Path | Access | Role guard | Validation | Rate limit | Handler |');
console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');
routes.forEach((route, index) => {
  console.log(`| ${index + 1} | ${route.method} | \`${route.path}\` | ${route.access} | ${cell(route.roles)} | ${cell(route.validation)} | ${cell(route.rateLimit)} | \`${route.handler}\` |`);
});
const count = (access) => routes.filter((route) => route.access === access).length;
console.log(`\n${routes.length} routes: ${count('public')} public, ${count('optional session')} with an optional session, ${count('session')} requiring a session.`);
