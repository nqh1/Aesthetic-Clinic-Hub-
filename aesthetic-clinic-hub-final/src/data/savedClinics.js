/**
 * Saved clinics (`saved_clinics` table: user_id + clinic_id, unique per pair).
 * The demo patient starts with a short list so the Saved Clinics page and
 * the header counter have real data.
 */
export const savedClinics = [
  { id: 'fav-1001', userId: 'usr-sara-al-muqrin', clinicId: 'dermaart', createdAt: '2026-08-14T09:30:00.000Z' },
  { id: 'fav-1002', userId: 'usr-sara-al-muqrin', clinicId: 'laura-skin', createdAt: '2026-08-21T17:05:00.000Z' },
  { id: 'fav-1003', userId: 'usr-sara-al-muqrin', clinicId: 'aurelia', createdAt: '2026-09-02T12:40:00.000Z' },
];
