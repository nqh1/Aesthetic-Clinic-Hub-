import { badRequest } from '../utils/ApiError.js';

/** Zod issues → { field: firstMessage } (nested paths joined with dots). */
export function fieldErrors(issues) {
  return issues.reduce((errors, issue) => {
    const key = issue.path.join('.') || 'request';
    if (!errors[key]) errors[key] = issue.message;
    return errors;
  }, {});
}

/**
 * Validates and normalises request parts with Zod schemas. Parsed values are
 * exposed as req.valid.{body,query,params}; unknown fields are stripped, so
 * handlers never see unexpected input (e.g. a client-supplied `role`).
 */
export function validate(schemas) {
  const middleware = (req, _res, next) => {
    const valid = {};
    const errors = {};
    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
      const result = schemas[part].safeParse(req[part] ?? {});
      if (result.success) valid[part] = result.data;
      else Object.assign(errors, fieldErrors(result.error.issues));
    }
    if (Object.keys(errors).length) return next(badRequest('Please check the highlighted fields.', errors));
    req.valid = valid;
    return next();
  };
  // Named after the parts it checks, for the route inventory (npm run routes).
  return Object.defineProperty(middleware, 'name', { value: `validate(${Object.keys(schemas).join(', ')})` });
}
