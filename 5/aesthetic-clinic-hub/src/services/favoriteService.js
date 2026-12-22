import { isLiveDomain } from '@/constants/config';
import { generateId, http, mockRequest, notFound } from './apiClient';
import { db } from './mock/mockDb';

/** 'favorites' calls the REST API when live (VITE_API_DOMAINS / VITE_USE_MOCK_API), else the mock database. */
const LIVE = isLiveDomain('favorites');

/**
 * Saved clinics per signed-in account (patient "favorites").
 * REST endpoints (implemented in server/): GET /me/saved-clinics, PUT /me/saved-clinics/:clinicId,
 * DELETE /me/saved-clinics/:clinicId. The user comes from the session cookie,
 * so `userId` is only used by the mock.
 */

export function getSavedClinicIds(userId) {
  if (LIVE) return http('/me/saved-clinics');
  return mockRequest(
    () =>
      db
        .where('savedClinics', (row) => row.userId === userId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((row) => row.clinicId),
    { delay: 150 },
  );
}

/** Idempotent: saving an already saved clinic is a no-op. */
export function saveClinic(userId, clinicId) {
  if (LIVE) return http(`/me/saved-clinics/${clinicId}`, { method: 'PUT' });
  return mockRequest(() => {
    if (!db.find('clinics', clinicId)) throw notFound('Clinic');
    const exists = db.all('savedClinics').some((row) => row.userId === userId && row.clinicId === clinicId);
    if (!exists) db.insert('savedClinics', { id: generateId('fav'), userId, clinicId, createdAt: new Date().toISOString() });
    return { clinicId, saved: true };
  }, { delay: 150 });
}

export function removeSavedClinic(userId, clinicId) {
  if (LIVE) return http(`/me/saved-clinics/${clinicId}`, { method: 'DELETE' });
  return mockRequest(() => {
    db.where('savedClinics', (row) => row.userId === userId && row.clinicId === clinicId).forEach((row) => db.remove('savedClinics', row.id));
    return { clinicId, saved: false };
  }, { delay: 150 });
}
