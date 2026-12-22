import { randomUUID } from 'node:crypto';
import { runWithContext } from '../utils/requestContext.js';

/** Accepted client-supplied ids (e.g. from a load balancer): short, printable, no spaces or control characters. */
const VALID_ID = /^[A-Za-z0-9._:-]{8,64}$/;

/**
 * Gives every request an id: the caller's X-Request-Id when it is well formed,
 * otherwise a new UUID. It is echoed in the X-Request-Id response header,
 * written to every log line of the request and included in error responses.
 */
export function requestId(req, res, next) {
  const incoming = req.get('x-request-id');
  const id = incoming && VALID_ID.test(incoming) ? incoming : randomUUID();
  req.id = id;
  res.setHeader('X-Request-Id', id);
  runWithContext({ requestId: id }, next);
}
