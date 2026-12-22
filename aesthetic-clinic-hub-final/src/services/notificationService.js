import { isLiveDomain } from '@/constants/config';
import { http, mockRequest } from './apiClient';
import { db } from './mock/mockDb';

/** 'notifications' calls the REST API when live (VITE_API_DOMAINS / VITE_USE_MOCK_API), else the mock database. */
const LIVE = isLiveDomain('notifications');

/**
 * Header notifications. Push notifications are Phase 2; this is the in-app feed.
 * REST endpoints (Phase 5): GET /me/notifications, PATCH /me/notifications/read
 */

/** Loaded automatically by the header on every page, so it is a background request (no session activity). */
export function getNotifications(userId) {
  if (LIVE) return http('/me/notifications', { background: true });
  return mockRequest(
    () => db.where('notifications', (item) => item.userId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 8),
    { delay: 150 },
  );
}

export function markAllNotificationsRead(userId) {
  if (LIVE) return http('/me/notifications/read', { method: 'PATCH' });
  return mockRequest(() => {
    db.where('notifications', (item) => item.userId === userId && !item.read).forEach((item) => db.update('notifications', item.id, { read: true }));
    return { ok: true };
  }, { delay: 100 });
}
