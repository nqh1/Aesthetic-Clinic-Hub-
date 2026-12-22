import { register } from 'node:module';

/** Registers the hooks, then imports the frontend seed data (see frontend-data-hooks.js). */
export async function loadFrontendData() {
  register('./frontend-data-hooks.js', import.meta.url);
  const [users, clinics, clinicServices, doctors, treatments, appointments, reviews, notifications, savedClinics, recommendations] = await Promise.all([
    import('@/data/users'),
    import('@/data/clinics'),
    import('@/data/clinicServices'),
    import('@/data/doctors'),
    import('@/data/treatments'),
    import('@/data/appointments'),
    import('@/data/reviews'),
    import('@/data/notifications'),
    import('@/data/savedClinics'),
    import('@/data/recommendations'),
  ]);
  return {
    demoPassword: users.DEMO_PASSWORD,
    users: users.users,
    clinics: clinics.clinics,
    amenities: clinics.AMENITIES,
    featuredClinicIds: clinics.FEATURED_CLINIC_IDS,
    clinicServices: clinicServices.clinicServices,
    doctors: doctors.doctors,
    doctorSchedules: doctors.doctorSchedules,
    doctorLeaves: doctors.doctorLeaves,
    specialties: treatments.specialties,
    treatments: treatments.treatments,
    appointments: appointments.appointments,
    reviews: reviews.reviews,
    notifications: notifications.notifications,
    savedClinics: savedClinics.savedClinics,
    assistantMatches: recommendations.ASSISTANT_MATCHES,
    assistantAreas: recommendations.ASSISTANT_AREAS.map((area) => area.id),
    assistantGoals: recommendations.ASSISTANT_GOALS.map((goal) => goal.id),
  };
}
