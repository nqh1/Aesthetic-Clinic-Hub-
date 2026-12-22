import { ACTIVE_APPOINTMENT_STATUSES, UPCOMING_APPOINTMENT_STATUSES } from '@/constants/status';
import { fromScheduledAt, todayKey } from '@/utils/date';

/**
 * Appointment business rules shared by the mock API (which enforces them)
 * and the portals (which only offer actions that will succeed). The Express
 * API applies the same rules server-side in Phase 5.
 *
 * Every helper accepts a raw appointment record ({ status, scheduledAt }) or
 * the view model returned by the services (which also carries `dateKey`).
 */

const dateKeyOf = (appointment) => appointment.dateKey ?? fromScheduledAt(appointment.scheduledAt).dateKey;

/** Statuses a clinic can still move to a different time or cancel. */
export const MOVABLE_STATUSES = UPCOMING_APPOINTMENT_STATUSES;

/** True when the visit is scheduled for today (Riyadh time). */
export const isVisitDay = (appointment, today = todayKey()) => dateKeyOf(appointment) === today;

/** True once the scheduled start time has passed. */
export const hasStarted = (appointment, now = new Date()) => new Date(appointment.scheduledAt) <= now;

/** A clinic has proposed another time and is waiting for the patient's answer. */
export const hasPendingProposal = (appointment) => Boolean(appointment?.proposal);

/** Arrival can only be recorded on the day of the visit. */
export const canCheckIn = (appointment) => ['confirmed', 'rescheduled'].includes(appointment.status) && isVisitDay(appointment);

/** No-show can only be recorded once the appointment time has passed. */
export const canMarkNoShow = (appointment) => ['confirmed', 'rescheduled', 'checked_in'].includes(appointment.status) && hasStarted(appointment);

/** Confirmed bookings the clinic may still cancel — before the visit starts (afterwards: no-show). Pending requests are declined instead. */
export const canClinicCancel = (appointment) => ['confirmed', 'rescheduled'].includes(appointment.status) && !hasStarted(appointment);

/**
 * Date guard for status changes. Returns a user-facing message when the
 * change is not allowed yet, or null.
 */
export function statusChangeError(appointment, nextStatus, now = new Date()) {
  const dateKey = dateKeyOf(appointment);
  const today = todayKey(now);
  if (nextStatus === 'checked_in' && dateKey !== today) {
    return dateKey > today
      ? 'Patients can only be checked in on the day of their visit.'
      : 'This visit date has passed. Mark it as completed or as a no-show instead.';
  }
  if (['in_session', 'completed'].includes(nextStatus) && dateKey > today) {
    return 'A visit can only be started or completed on the day of the appointment.';
  }
  if (nextStatus === 'no_show' && !hasStarted(appointment, now)) {
    return 'A booking can only be marked as a no-show after its start time.';
  }
  if (nextStatus === 'cancelled' && appointment.status !== 'pending' && hasStarted(appointment, now)) {
    return 'This visit has already started. Mark it as completed or as a no-show instead.';
  }
  return null;
}

/**
 * Appointments that still need their treatment and specialist: any active
 * booking today or later (including patients already checked in or in
 * session today, whatever the time).
 */
export const isBlockingAppointment = (appointment, today = todayKey()) =>
  ACTIVE_APPOINTMENT_STATUSES.includes(appointment.status) && dateKeyOf(appointment) >= today;

/** "1 patient in the clinic today and 2 upcoming bookings" — used in removal errors. */
export function describeBlockingAppointments(appointments, today = todayKey()) {
  const inClinic = appointments.filter((apt) => ['checked_in', 'in_session'].includes(apt.status)).length;
  const todayCount = appointments.filter((apt) => !['checked_in', 'in_session'].includes(apt.status) && dateKeyOf(apt) === today).length;
  const later = appointments.length - inClinic - todayCount;
  const parts = [
    inClinic && `${inClinic} patient${inClinic > 1 ? 's' : ''} in the clinic now`,
    todayCount && `${todayCount} booking${todayCount > 1 ? 's' : ''} today`,
    later && `${later} upcoming booking${later > 1 ? 's' : ''}`,
  ].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] ?? '';
}
