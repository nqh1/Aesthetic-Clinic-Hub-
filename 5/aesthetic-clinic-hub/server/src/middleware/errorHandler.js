import mongoose from 'mongoose';
import { ApiError } from '../utils/ApiError.js';
import { logger } from '../utils/logger.js';

/** Unmatched routes. */
export function notFoundHandler(req, _res, next) {
  next(new ApiError(404, 'NOT_FOUND', `No endpoint for ${req.method} ${req.originalUrl.split('?')[0]}.`));
}

const DUPLICATE_MESSAGES = {
  email: 'This email is already registered.',
  phone: 'This mobile number is already registered.',
  licenseNumber: 'This license number is already registered.',
  scfhsLicense: 'This SCFHS license is already registered.',
};

/** Maps any error to the standard error envelope { success: false, message, code, errors?, details? }. */
function toApiError(error) {
  if (error instanceof ApiError) return error;
  if (error instanceof mongoose.Error.ValidationError) {
    const errors = Object.fromEntries(Object.entries(error.errors).map(([field, issue]) => [field, issue.message]));
    return new ApiError(400, 'VALIDATION', 'Please check the highlighted fields.', { errors });
  }
  if (error instanceof mongoose.Error.CastError) return new ApiError(400, 'VALIDATION', `Invalid value for ${error.path}.`, { errors: { [error.path]: 'Invalid value.' } });
  if (error?.code === 11000) {
    const field = Object.keys(error.keyPattern ?? error.keyValue ?? {})[0] ?? 'record';
    return new ApiError(409, 'CONFLICT', DUPLICATE_MESSAGES[field] ?? 'This record already exists.', { errors: { [field]: DUPLICATE_MESSAGES[field] ?? 'Must be unique.' } });
  }
  if (error?.type === 'entity.parse.failed') return new ApiError(400, 'VALIDATION', 'The request body is not valid JSON.');
  if (error?.type === 'entity.too.large') return new ApiError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
  if (error?.message?.startsWith('Not allowed by CORS')) return new ApiError(403, 'FORBIDDEN', 'This origin is not allowed.');
  const disconnected = ['MongoNetworkError', 'MongoNotConnectedError', 'MongoServerSelectionError', 'MongoTopologyClosedError'].includes(error?.name) || /before initial connection is complete|Client must be connected|buffering timed out/.test(error?.message ?? '');
  if (error instanceof mongoose.Error.MongooseServerSelectionError || disconnected) {
    return new ApiError(503, 'DATABASE_UNAVAILABLE', 'The service is temporarily unavailable. Please try again shortly.');
  }
  return null;
}

// Express recognises error handlers by their four parameters.
export function errorHandler(error, req, res, _next) {
  const known = toApiError(error);
  // Unexpected errors are logged with their stack; the client only gets a generic message and the request id to quote.
  if (!known && !req.app.locals.config?.isTest) logger.error('unhandled error', { method: req.method, path: req.originalUrl.split('?')[0], error: error?.message, stack: error?.stack });
  if (known?.status === 503 && !req.app.locals.config?.isTest) logger.warn('database unavailable', { path: req.originalUrl.split('?')[0], error: error?.message });
  const apiError = known ?? new ApiError(500, 'INTERNAL', 'Something went wrong. Please try again later.');
  const body = { success: false, message: apiError.message, code: apiError.code };
  if (apiError.errors) body.errors = apiError.errors;
  if (apiError.details) body.details = apiError.details;
  if (req.id) body.requestId = req.id;
  res.status(apiError.status).json(body);
}
