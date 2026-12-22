import { useState } from 'react';
import { CalendarCheck, CalendarClock, X } from 'lucide-react';
import { Button } from '@/components/common/Button';
import { ConfirmationModal } from '@/components/common/Overlay';
import { useToast } from '@/hooks/useToast';
import { respondToProposal } from '@/services/appointmentService';
import { cn } from '@/utils/cn';
import { fromDateKey } from '@/utils/date';
import { formatLongDate, formatSlot } from '@/utils/format';

const when = ({ dateKey, slot }) => `${formatLongDate(fromDateKey(dateKey))} at ${formatSlot(slot)}`;

/**
 * Patient answer to a clinic's proposed time. Accepting moves the booking to
 * the proposed time; declining closes a pending request or keeps a confirmed
 * booking at its original time (rules live in respondToProposal).
 * `variant="panel"` is the detail-page callout, `variant="compact"` fits list cards.
 */
export function ProposalResponse({ appointment, userId, onResponded, variant = 'panel', className }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const [confirmingDecline, setConfirmingDecline] = useState(false);
  const { proposal } = appointment;
  if (!proposal) return null;
  const closesRequest = appointment.status === 'pending';

  const respond = async (accept) => {
    setBusy(accept ? 'accept' : 'decline');
    try {
      await respondToProposal(appointment.id, { userId, accept });
      if (accept) toast.success('New time confirmed', `${appointment.clinic?.name} • ${when(proposal)}.`);
      else toast.success(closesRequest ? 'Request closed' : 'Original time kept', closesRequest ? 'You can book another time whenever you like.' : `${when(appointment)} stays booked.`);
      setConfirmingDecline(false);
      onResponded?.();
    } catch (error) {
      toast.error('Could not update your appointment', error.message);
    } finally {
      setBusy(null);
    }
  };

  const actions = (
    <>
      <Button size="sm" leftIcon={CalendarCheck} loading={busy === 'accept'} disabled={Boolean(busy)} onClick={() => respond(true)} className="shadow-none">
        Accept new time
      </Button>
      <Button variant="soft" size="sm" leftIcon={X} disabled={Boolean(busy)} onClick={() => setConfirmingDecline(true)}>
        Decline
      </Button>
    </>
  );

  return (
    <>
      {variant === 'compact' ? (
        actions
      ) : (
        <div className={cn('flex flex-col gap-space-sm rounded-xl bg-primary-fixed/50 p-space-md sm:flex-row sm:items-center sm:justify-between', className)} role="status">
          <div className="flex items-start gap-3">
            <CalendarClock className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
            <div>
              <p className="font-title-md text-title-md text-on-surface">The clinic proposed a new time</p>
              <p className="font-body-md text-body-md text-on-surface">{when(proposal)}</p>
              <p className="font-body-sm text-body-sm text-on-surface-variant">
                {closesRequest ? `You requested ${when(appointment)}. It is booked once you accept.` : `Your booking stays at ${when(appointment)} unless you accept.`}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>
        </div>
      )}
      <ConfirmationModal
        isOpen={confirmingDecline}
        onClose={() => setConfirmingDecline(false)}
        onConfirm={() => respond(false)}
        loading={busy === 'decline'}
        tone="danger"
        title="Decline the proposed time?"
        description={
          closesRequest
            ? 'Your request will be closed. You can book another time with the clinic whenever you like.'
            : `You keep your current booking on ${when(appointment)}.`
        }
        confirmLabel="Decline proposal"
        cancelLabel="Back"
      />
    </>
  );
}
