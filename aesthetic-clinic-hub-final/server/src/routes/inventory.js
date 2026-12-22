import * as account from '../controllers/account.controller.js';
import * as appointments from '../controllers/appointment.controller.js';
import * as auth from '../controllers/auth.controller.js';
import * as clinics from '../controllers/clinic.controller.js';
import * as doctors from '../controllers/doctor.controller.js';
import * as health from '../controllers/health.controller.js';
import * as reviews from '../controllers/review.controller.js';
import * as treatments from '../controllers/treatment.controller.js';

/**
 * Route inventory: every API route with the middleware that guards it, read
 * from the live router (not from documentation). Used by `npm run routes`
 * (docs/backend-mapping.md §2) and by test/authorization.test.js, so a route
 * added without a guard is caught. Role checks that depend on the record
 * (e.g. "staff of this clinic", "the treating doctor") live in the services
 * and are covered by the authorization tests, not by this table.
 */
const CONTROLLERS = { account, appointments, auth, clinics, doctors, health, reviews, treatments };
const HANDLER_NAMES = new Map(
  Object.entries(CONTROLLERS).flatMap(([file, module]) => Object.entries(module).map(([name, fn]) => [fn, `${file === 'appointments' ? 'appointment' : file.replace(/s$/, '')}.controller.${name}`])),
);

function describe(method, path, chain) {
  const handler = chain.at(-1);
  const middleware = chain.slice(0, -1).map((fn) => fn.name || 'anonymous');
  const named = (prefix) => middleware.filter((name) => name.startsWith(`${prefix}(`)).map((name) => name.slice(prefix.length + 1, -1));
  return {
    method: method.toUpperCase(),
    path,
    access: middleware.includes('authenticate') ? 'session' : middleware.includes('optionalAuth') ? 'optional session' : 'public',
    roles: named('requireRole').join(', ') || null,
    validation: named('validate').join('; ') || null,
    rateLimit: named('rateLimit').join('; ') || null,
    handler: HANDLER_NAMES.get(handler) ?? (handler.name || 'anonymous'),
    middleware,
  };
}

/** Walks a router (and mounted sub-routers) in registration order. */
export function listRoutes(router, prefix = '/api', inherited = []) {
  const routes = [];
  const guards = [...inherited];
  for (const layer of router.stack) {
    if (layer.route) {
      const chain = [...guards, ...layer.route.stack.map((item) => item.handle)];
      Object.keys(layer.route.methods).forEach((method) => routes.push(describe(method, prefix + layer.route.path, chain)));
    } else if (layer.handle?.stack) {
      routes.push(...listRoutes(layer.handle, prefix + (layer.handle.mountPath ?? ''), guards));
    } else {
      // Router-level middleware (e.g. admin.use(authenticate, requireRole('admin'))) guards every later route.
      guards.push(layer.handle);
    }
  }
  return routes;
}
