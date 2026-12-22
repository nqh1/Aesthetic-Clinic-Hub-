import { useState } from 'react';
import { CancelAppointmentDialog, RescheduleDialog } from '@/components/appointment/AppointmentDialogs';
import { useToast } from '@/hooks/useToast';
import { proposeNewTime, updateAppointmentStatus } from '@/services/appointmentService';
import { fromDateKey } from '@/utils/date';
import { formatLongDate, formatSlot } from '@/utils/format';
import { AppointmentDetailsModal } from './AppointmentDetailsModal';

const STATUS_ACTIONS = {
  accept: { status: 'confirmed', message: 'Appointment confirmed', detail: 'The patient has been notified in the app.' },
  checkin: { status: 'checked_in', message: 'Patient checked in' },
  start: { status: 'in_session', message: 'Session started' },
  finish: { status: 'completed', message: 'Session completed', detail: 'The patient will be invited to leave a verified review.' },
  noshow: { status: 'no_show', message: 'Marked as no-show' },
};

/**
 * Handles clinic queue actions (FR-6: accept / decline / propose a new time
 * and the day-of-visit stages) and owns the related dialogs. Status rules
 * (e.g. check-in only on the visit day) are enforced by the service; the
 * busy appointment id drives button-level loading instead of page skeletons.
 * `onChange` refreshes data.
 */
export function useQueueActions(onChange) {
  const toast = useToast();
  const [details, setDetails] = useState(null);
  const [declining, setDeclining] = useState(null);
  const [rescheduling, setRescheduling] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const handle = async (type, appointment) => {
    if (['intake', 'receipt', 'details'].includes(type)) return setDetails({ appointment, view: type === 'receipt' ? 'receipt' : 'intake' });
    if (type === 'decline' || type === 'cancel') {
      setDetails(null);
      return setDeclining({ appointment, mode: type === 'decline' ? 'clinic' : 'clinic-cancel' });
    }
    if (type === 'reschedule' || type === 'propose') {
      setDetails(null);
      return setRescheduling({ appointment, mode: type });
    }
    // No WhatsApp/SMS provider or staff paging exists: these actions must not claim anything was sent (docs/supervisor-decisions.md E).
    if (type === 'remind') return toast.info('Reminder not sent', `WhatsApp and SMS reminders are not connected yet, so nothing was sent to ${appointment.patient?.name ?? 'the patient'}. Contact them directly if needed.`);
    if (type === 'call') return toast.info(`Call ${appointment.patient?.name ?? 'the patient'} to ${appointment.suite ?? 'the suite'}`, 'The app does not page patients — please call them in person.');
    if (type === 'refreshment') return toast.info('VIP refreshment protocol', 'Serve cardamom coffee and dates in the suite. This is a checklist reminder — no request is sent to other staff.');

    const action = STATUS_ACTIONS[type];
    if (!action) return undefined;
    setBusyId(appointment.id);
    try {
      await updateAppointmentStatus(appointment.id, action.status);
      toast.success(action.message, action.detail ?? appointment.patient?.name);
      setDetails(null);
      await onChange?.();
    } catch (error) {
      toast.error('Could not update appointment', error.message);
    } finally {
      setBusyId(null);
    }
    return undefined;
  };

  const dialogs = (
    <>
      <AppointmentDetailsModal
        appointment={details?.appointment}
        view={details?.view}
        isOpen={Boolean(details)}
        onClose={() => setDetails(null)}
        onAction={handle}
        busy={Boolean(details && busyId === details.appointment.id)}
      />
      <CancelAppointmentDialog
        key={declining?.appointment.id}
        mode={declining?.mode ?? 'clinic'}
        appointment={declining?.appointment}
        isOpen={Boolean(declining)}
        onClose={() => setDeclining(null)}
        onConfirm={async (reason) => {
          await updateAppointmentStatus(declining.appointment.id, 'cancelled', { reason });
          toast.success(declining.mode === 'clinic' ? 'Request declined' : 'Booking cancelled', 'The patient has been notified in the app.');
          onChange?.();
        }}
      />
      <RescheduleDialog
        key={rescheduling?.appointment.id}
        appointment={rescheduling?.appointment}
        isOpen={Boolean(rescheduling)}
        title={rescheduling?.mode === 'propose' ? 'Propose a new time' : 'Propose a new time for this booking'}
        confirmLabel="Send proposal"
        onClose={() => setRescheduling(null)}
        onConfirm={async ({ dateKey, slot }) => {
          // A proposal: the booking keeps its current time until the patient accepts.
          await proposeNewTime(rescheduling.appointment.id, { dateKey, slot });
          toast.success('New time proposed', `${formatLongDate(fromDateKey(dateKey))} at ${formatSlot(slot)} was sent to ${rescheduling.appointment.patient?.name} in the app. It is booked once they accept.`);
          onChange?.();
        }}
      />
    </>
  );

  return { handle, dialogs, busyId };
}
