import { isLiveDomain } from '@/constants/config';
import { ASSISTANT_MATCHES } from '@/data/recommendations';
import { addDays, todayKey } from '@/utils/date';
import { http, mockRequest } from './apiClient';
import { getDoctorSlots } from './mock/availability';
import { db } from './mock/mockDb';
import { isPublicClinic } from './mock/selectors';

/** 'recommendations' calls the REST API when live (VITE_API_DOMAINS / VITE_USE_MOCK_API), else the mock database. */
const LIVE = isLiveDomain('recommendations');

/**
 * Discovery assistant ("Not sure where to start?"). Rule-based (GP1 lists
 * AI-based recommendations as Phase 2): the rule table picks the treatment;
 * the counts are active specialists at verified clinics who have a free time
 * in the next 7 days ("…can perform this matching treatment this week").
 * REST endpoint (implemented in server/): GET /recommendations?area=&goal=
 */
export function getRecommendation({ area, goal }) {
  if (LIVE) return http('/recommendations', { params: { area, goal } });
  return mockRequest(
    () => {
      const match = ASSISTANT_MATCHES[`${area}-${goal}`] ?? ASSISTANT_MATCHES['skin-prevent'];
      const offers = db
        .where('clinicServices', (service) => service.treatmentId === match.treatmentId && service.isAvailable)
        .filter((service) => isPublicClinic(db.find('clinics', service.clinicId)));
      const week = Array.from({ length: 7 }, (_, offset) => addDays(todayKey(), offset));
      const freeDoctors = new Set();
      const freeClinics = new Set();
      offers.forEach((service) =>
        service.doctorIds.forEach((doctorId) => {
          const doctor = db.find('doctors', doctorId);
          if (doctor?.status !== 'active' || !doctor.clinicIds.includes(service.clinicId)) return;
          const free = week.some((dateKey) =>
            getDoctorSlots({ clinicId: service.clinicId, doctorId, dateKey, durationMinutes: service.durationMinutes }).some((slot) => slot.status === 'available'),
          );
          if (free) {
            freeDoctors.add(doctorId);
            freeClinics.add(service.clinicId);
          }
        }),
      );
      return {
        ...match,
        specialistCount: freeDoctors.size,
        clinicCount: freeClinics.size,
        priceFrom: offers.length ? Math.min(...offers.map((service) => service.priceMin)) : null,
      };
    },
    { delay: 180 },
  );
}
