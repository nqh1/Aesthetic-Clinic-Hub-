/** Pagination convention shared with the frontend mock (services/apiClient.js `paginate`). */
export const MAX_PAGE_SIZE = 100;

export function pageWindow({ page = 1, pageSize = 10 } = {}) {
  const size = Math.min(Math.max(1, Number(pageSize) || 10), MAX_PAGE_SIZE);
  const current = Math.max(1, Number(page) || 1);
  return { page: current, pageSize: size, skip: (current - 1) * size, limit: size };
}

/** Builds the response page. An out-of-range page is clamped to the last page, like the mock. */
export function pageOf(items, total, { page, pageSize }) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return { items, total, page: Math.min(page, totalPages), pageSize, totalPages };
}

/** In-memory variant for result sets that are filtered/sorted after querying. */
export function paginateArray(all, params) {
  const window = pageWindow(params);
  const totalPages = Math.max(1, Math.ceil(all.length / window.pageSize));
  const current = Math.min(window.page, totalPages);
  const start = (current - 1) * window.pageSize;
  return { items: all.slice(start, start + window.pageSize), total: all.length, page: current, pageSize: window.pageSize, totalPages };
}
