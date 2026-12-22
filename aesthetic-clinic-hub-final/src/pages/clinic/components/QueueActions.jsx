import { BellRing, CalendarClock, Check, ClipboardList, ConciergeBell, FolderOpen, Play, Receipt, UserCheck, X } from 'lucide-react';
import { Button } from '@/components/common/Button';
import { IconButton } from '@/components/common/IconButton';
import { canCheckIn, hasPendingProposal } from '@/utils/appointmentRules';

/**
 * Contextual queue actions per appointment status, as drawn on the Stitch
 * clinic dashboard (Completed → intake / receipt; In Consultation → Intake +
 * Finish Session; Checked-in → Call to Suite; Confirmed → Send Reminder +
 * Reschedule). Every row also opens the booking details, where the less
 * frequent actions live (no-show, cancel). Only actions the appointment rules
 * allow are shown — e.g. check-in appears on the day of the visit only.
 * `onAction(type, appointment)` is handled by useQueueActions.
 */
export function QueueActions({ appointment, onAction, busy = false }) {
  const act = (type) => () => onAction(type, appointment);
  const suite = appointment.suite?.split(' (')[0];
  const details = <IconButton icon={ClipboardList} label={`Booking details for ${appointment.patient?.name ?? 'patient'}`} size="md" onClick={act('details')} />;

  switch (appointment.status) {
    case 'completed':
    case 'no_show':
      return (
        <>
          <IconButton icon={ClipboardList} label="View medical intake" size="md" onClick={act('intake')} />
          <IconButton icon={Receipt} label="Receipt & summary" size="md" onClick={act('receipt')} />
        </>
      );
    case 'in_session':
      return (
        <>
          <Button variant="soft" size="sm" leftIcon={FolderOpen} className="text-primary" onClick={act('intake')}>
            Intake
          </Button>
          <Button size="sm" className="shadow-none" loading={busy} onClick={act('finish')}>
            Finish Session
          </Button>
        </>
      );
    case 'checked_in':
      return (
        <>
          <Button variant="soft" size="sm" onClick={act('call')}>
            Call to {suite ?? 'Suite'}
          </Button>
          <Button size="sm" leftIcon={Play} className="shadow-none" loading={busy} onClick={act('start')}>
            Start
          </Button>
          <IconButton icon={ConciergeBell} label="VIP refreshment protocol" size="md" onClick={act('refreshment')} />
          {details}
        </>
      );
    case 'confirmed':
    case 'rescheduled':
      return (
        <>
          {canCheckIn(appointment) && (
            <Button variant="soft" size="sm" leftIcon={UserCheck} loading={busy} onClick={act('checkin')}>
              Check in
            </Button>
          )}
          <Button variant="soft" size="sm" leftIcon={BellRing} onClick={act('remind')}>
            Send Reminder
          </Button>
          <Button variant="soft" size="sm" leftIcon={CalendarClock} disabled={busy} onClick={act('reschedule')}>
            {hasPendingProposal(appointment) ? 'Change proposal' : 'Reschedule'}
          </Button>
          {details}
        </>
      );
    case 'pending':
      // A proposed time is waiting for the patient: the request can only be declined meanwhile.
      if (hasPendingProposal(appointment)) {
        return (
          <>
            <Button variant="soft" size="sm" leftIcon={CalendarClock} disabled={busy} onClick={act('propose')}>
              Change proposal
            </Button>
            {details}
            <IconButton icon={X} label="Decline request" size="md" disabled={busy} onClick={act('decline')} />
          </>
        );
      }
      return (
        <>
          <Button size="sm" leftIcon={Check} className="shadow-none" loading={busy} onClick={act('accept')}>
            Accept
          </Button>
          <Button variant="soft" size="sm" leftIcon={CalendarClock} disabled={busy} onClick={act('propose')}>
            Propose Time
          </Button>
          {details}
          <IconButton icon={X} label="Decline request" size="md" disabled={busy} onClick={act('decline')} />
        </>
      );
    default:
      return details;
  }
}
