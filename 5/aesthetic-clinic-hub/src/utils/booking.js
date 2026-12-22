import { ROUTES } from '@/constants/routes';

/**
 * Booking flow steps (Stitch stepper). Medical intake and discretion
 * preferences are captured on the Date & Time step, as in the Stitch screen.
 */
export const BOOKING_STEPS = [
  { key: 'clinic', label: 'Clinic', path: ROUTES.booking.clinic, isComplete: (state) => Boolean(state.clinicId) },
  { key: 'service', label: 'Treatment', path: ROUTES.booking.service, isComplete: (state) => Boolean(state.clinicServiceId) },
  { key: 'doctor', label: 'Specialist', path: ROUTES.booking.doctor, isComplete: (state) => Boolean(state.doctorId) },
  { key: 'dateTime', label: 'Date & Time', path: ROUTES.booking.dateTime, isComplete: (state) => Boolean(state.dateKey && state.slot && state.patientNotes) },
  { key: 'confirmation', label: 'Confirmation', path: ROUTES.booking.confirmation, isComplete: (state) => Boolean(state.confirmedAppointmentId) },
];

/** First step whose prerequisites are not met (used by step guards and /booking). */
export function firstIncompleteStep(state) {
  return BOOKING_STEPS.find((step) => !step.isComplete(state)) ?? BOOKING_STEPS[BOOKING_STEPS.length - 1];
}

/** Whether the user may open `stepKey` given the current selections. */
export function canAccessStep(state, stepKey) {
  const index = BOOKING_STEPS.findIndex((step) => step.key === stepKey);
  return BOOKING_STEPS.slice(0, index).every((step) => step.isComplete(state));
}

/**
 * Re-checks stored selections against the clinic's live menu and roster.
 * Booking links (and old sessions) can carry any ids, so the pairing is never
 * trusted as-is; createAppointment repeats the same check server-side.
 *
 * Returns null when everything fits, otherwise { patch, notice } where `patch`
 * clears the selections that no longer apply.
 */
export function reconcileBooking(state, clinic) {
  if (!clinic || clinic.id !== state.clinicId) return null;
  const patch = {};
  const notices = [];

  const service = state.clinicServiceId ? clinic.services.find((item) => item.id === state.clinicServiceId) : null;
  if (state.clinicServiceId && !service) {
    Object.assign(patch, { clinicServiceId: null, dateKey: null, slot: null });
    notices.push('That treatment is not currently offered by this clinic — please choose another.');
  }

  if (state.doctorId && state.doctorId !== 'any') {
    const doctor = clinic.doctors.find((item) => item.id === state.doctorId);
    if (!doctor) {
      Object.assign(patch, { doctorId: null, dateKey: null, slot: null });
      notices.push('That specialist is not available at this clinic — please choose another specialist.');
    } else if (service && !service.doctorIds.includes(doctor.id)) {
      Object.assign(patch, { doctorId: null, dateKey: null, slot: null });
      notices.push(`${doctor.name} does not perform ${service.shortTitle}. Please choose a specialist who does.`);
    }
  }

  return notices.length ? { patch, notice: notices.join(' ') } : null;
}
