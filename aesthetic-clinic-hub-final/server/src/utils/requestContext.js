import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request context (MTN-3 "central trace identifier"). The request id is
 * set once by the requestId middleware and is then available anywhere in that
 * request's async call chain — services and the logger read it without it
 * being passed around.
 */
const storage = new AsyncLocalStorage();

export const runWithContext = (context, fn) => storage.run(context, fn);
export const currentRequestId = () => storage.getStore()?.requestId ?? null;
