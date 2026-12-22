import { ACTIVE_APPOINTMENT_STATUSES } from '../constants/domain.js';
import { Appointment } from '../models/index.js';
import { dayBounds, fromScheduledAt, todayKey } from '../utils/time.js';

/**
 * Appointment rules used outside the booking flow (frontend
 * src/utils/appointmentRules.js, enforced here): a treatment listing or a
 * specialist cannot be removed while an active booking today or later still
 * needs it — including patients already checked in today.
 */

/** Active appointments from today (Riyadh) onwards matching `filter`. */
export function blockingAppointments(filter) {
  return Appointment.find({ ...filter, status: { $in: ACTIVE_APPOINTMENT_STATUSES }, scheduledAt: { $gte: dayBounds(todayKey()).start } })
    .select('status scheduledAt')
    .lean();
}

/** "1 patient in the clinic now, 2 bookings today and 3 upcoming bookings" — used in removal errors. */
export function describeBlockingAppointments(appointments, today = todayKey()) {
  const inClinic = appointments.filter((apt) => ['checked_in', 'in_session'].includes(apt.status)).length;
  const todayCount = appointments.filter((apt) => !['checked_in', 'in_session'].includes(apt.status) && fromScheduledAt(apt.scheduledAt).dateKey === today).length;
  const later = appointments.length - inClinic - todayCount;
  const parts = [
    inClinic && `${inClinic} patient${inClinic > 1 ? 's' : ''} in the clinic now`,
    todayCount && `${todayCount} booking${todayCount > 1 ? 's' : ''} today`,
    later && `${later} upcoming booking${later > 1 ? 's' : ''}`,
  ].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');
}
