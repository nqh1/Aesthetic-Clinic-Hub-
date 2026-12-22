/**
 * Response envelope shared by every endpoint:
 *   success → { success: true, data, meta? }
 *   error   → { success: false, message, code, errors?, details? }   (see middleware/errorHandler.js)
 * The frontend http() helper unwraps `data`; paginated lists put
 * { items, total, page, pageSize, totalPages } in `data`, the same shape the
 * mock services return.
 */
export function ok(res, data, { status = 200, meta } = {}) {
  return res.status(status).json(meta ? { success: true, data, meta } : { success: true, data });
}

export const created = (res, data) => ok(res, data, { status: 201 });
