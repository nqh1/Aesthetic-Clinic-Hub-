/**
 * Errors the API reports to clients. `code` values match the frontend
 * ApiError codes (src/services/apiClient.js) so both modes behave alike.
 */
export class ApiError extends Error {
  constructor(status, code, message, { errors = null, details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    /** Field errors: { fieldName: 'message' } — the frontend shows them under each input. */
    this.errors = errors;
    this.details = details;
  }
}

export const badRequest = (message, errors) => new ApiError(400, 'VALIDATION', message, { errors });
export const unauthorized = (message = 'Please sign in to continue.') => new ApiError(401, 'UNAUTHORIZED', message);
export const forbidden = (message = 'You do not have permission to perform this action.') => new ApiError(403, 'FORBIDDEN', message);
export const wrongPortal = (message, portal) => new ApiError(403, 'WRONG_PORTAL', message, { details: { portal } });
export const notFound = (entity = 'Resource') => new ApiError(404, 'NOT_FOUND', `${entity} not found.`);
export const conflict = (message, errors) => new ApiError(409, 'CONFLICT', message, { errors });
/** Booking clash: the time was taken by another request (requirements §3.12 wording). */
export const slotTaken = (message = 'Selected time slot is no longer available.') => new ApiError(409, 'SLOT_TAKEN', message);
/** A concurrent change won: the client should reload before trying again. */
export const staleUpdate = (message = 'This appointment was just updated. Refresh to see the latest details, then try again.') =>
  new ApiError(409, 'STALE_UPDATE', message);
export const tooManyRequests = (message = 'Too many attempts. Please wait a moment and try again.') => new ApiError(429, 'RATE_LIMITED', message);
