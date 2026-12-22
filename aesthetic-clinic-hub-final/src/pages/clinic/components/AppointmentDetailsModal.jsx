import { CalendarClock, CircleCheck, ClipboardList, CreditCard, Play, Receipt, ShieldCheck, UserCheck, UserX, X, XCircle } from 'lucide-react';
import { Avatar } from '@/components/common/Avatar';
import { Button } from '@/components/common/Button';
import { Modal } from '@/components/common/Overlay';
import { StatusBadge } from '@/components/common/StatusBadge';
import { ProposalBadge } from '@/components/appointment/AppointmentCards';
import { PAYMENT_METHODS } from '@/constants/status';
import { canCheckIn, canClinicCancel, canMarkNoShow, hasPendingProposal } from '@/utils/appointmentRules';
import { includedVat } from '@/utils/clinic';
import { fromDateKey } from '@/utils/date';
import { formatDate, formatLongDate, formatPrice, formatSaudiPhone, formatSlot } from '@/utils/format';

/**
 * Status actions offered in the booking details, following the appointment
 * rules (check-in on the visit day only, no-show after the start time…).
 * Returns [{ type, label, icon, variant }] for useQueueActions.
 */
function detailActions(appointment) {
  switch (appointment.status) {
    case 'pending':
      return hasPendingProposal(appointment)
        ? [
            { type: 'propose', label: 'Change proposal', icon: CalendarClock, variant: 'soft' },
            { type: 'decline', label: 'Decline request', icon: X, variant: 'danger-soft' },
          ]
        : [
            { type: 'decline', label: 'Decline', icon: X, variant: 'danger-soft' },
            { type: 'propose', label: 'Propose time', icon: CalendarClock, variant: 'soft' },
            { type: 'accept', label: 'Accept', icon: CircleCheck, variant: 'primary' },
          ];
    case 'confirmed':
    case 'rescheduled':
      return [
        canClinicCancel(appointment) && { type: 'cancel', label: 'Cancel booking', icon: XCircle, variant: 'danger-soft' },
        canMarkNoShow(appointment) && { type: 'noshow', label: 'Mark no-show', icon: UserX, variant: 'soft' },
        { type: 'reschedule', label: hasPendingProposal(appointment) ? 'Change proposal' : 'Reschedule', icon: CalendarClock, variant: 'soft' },
        canCheckIn(appointment) && { type: 'checkin', label: 'Check in', icon: UserCheck, variant: 'primary' },
      ].filter(Boolean);
    case 'checked_in':
      return [
        canMarkNoShow(appointment) && { type: 'noshow', label: 'Mark no-show', icon: UserX, variant: 'soft' },
        { type: 'start', label: 'Start session', icon: Play, variant: 'primary' },
      ].filter(Boolean);
    case 'in_session':
      return [{ type: 'finish', label: 'Finish session', icon: CircleCheck, variant: 'primary' }];
    default:
      return [];
  }
}

/**
 * Clinic-side booking details: confidential medical intake, discretion
 * preferences, the receipt summary (Stitch "View Medical Intake" and
 * "Receipt & Summary") and the status actions allowed right now.
 */
export function AppointmentDetailsModal({ appointment, isOpen, onClose, view = 'intake', onAction, busy = false }) {
  if (!appointment) return null;
  const payment = PAYMENT_METHODS.find((method) => method.id === appointment.paymentMethod);
  const vat = includedVat(appointment.priceCharged);
  const actions = onAction ? detailActions(appointment) : [];
  const futureVisit = ['confirmed', 'rescheduled'].includes(appointment.status) && !canCheckIn(appointment) && !canMarkNoShow(appointment);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="lg"
      title={view === 'receipt' ? 'Receipt & Summary' : 'Booking Details & Medical Intake'}
      description={`${appointment.patient?.name} • ${formatLongDate(fromDateKey(appointment.dateKey))} at ${formatSlot(appointment.slot)}`}
      footer={
        actions.length > 0 ? (
          <div className="flex w-full flex-wrap justify-end gap-2">
            {actions.map((action) => (
              <Button key={action.type} variant={action.variant} leftIcon={action.icon} disabled={busy} onClick={() => onAction(action.type, appointment)}>
                {action.label}
              </Button>
            ))}
          </div>
        ) : undefined
      }
    >
      <div className="space-y-space-md">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface-container-low p-space-sm">
          <div className="flex items-center gap-3">
            <Avatar src={appointment.patient?.avatar} name={appointment.patient?.name ?? ''} size="md" />
            <div>
              <p className="font-title-md text-title-md text-on-surface">{appointment.patient?.name}</p>
              <p className="font-body-sm text-body-sm text-on-surface-variant">
                {appointment.patient?.phone ? formatSaudiPhone(appointment.patient.phone) : 'No phone on file'}
                {appointment.patient?.fileNo ? ` • File #${appointment.patient.fileNo}` : ''}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={appointment.status} />
            <ProposalBadge proposal={appointment.proposal} />
          </div>
        </div>

        <p className="font-body-sm text-body-sm text-on-surface-variant">
          {appointment.service?.title} with {appointment.doctor?.name}
          {appointment.suite ? ` • ${appointment.suite}` : ''}
        </p>

        {appointment.status === 'cancelled' && (
          <p className="rounded-lg bg-error-container/60 px-4 py-3 font-body-sm text-body-sm text-on-error-container">
            Cancelled on {formatDate(appointment.cancelledAt)}
            {appointment.cancellationReason ? ` — “${appointment.cancellationReason}”` : ''}.
          </p>
        )}
        {futureVisit && (
          <p className="rounded-lg bg-surface-container-low px-4 py-3 font-body-sm text-body-sm text-on-surface-variant">
            Check-in opens on the day of the visit.
          </p>
        )}

        {view === 'receipt' ? (
          <dl className="space-y-2 rounded-lg bg-surface-container-low p-space-md font-body-sm text-body-sm">
            <div className="flex items-center gap-2 pb-2 font-title-md text-title-md text-on-surface">
              <Receipt className="size-5 text-primary" aria-hidden="true" /> {appointment.service?.title}
            </div>
            <div className="flex justify-between text-on-surface-variant">
              <dt>Practitioner</dt>
              <dd className="text-on-surface">{appointment.doctor?.name}</dd>
            </div>
            <div className="flex justify-between text-on-surface-variant">
              <dt>Price (excl. VAT)</dt>
              <dd className="text-on-surface">{formatPrice(appointment.priceCharged - vat)}</dd>
            </div>
            <div className="flex justify-between text-on-surface-variant">
              <dt>VAT 15%</dt>
              <dd className="text-on-surface">{formatPrice(vat)}</dd>
            </div>
            <div className="flex justify-between border-t border-surface-container-high pt-2 font-title-md text-title-md text-on-surface">
              <dt>Total</dt>
              <dd className="text-primary">{formatPrice(appointment.priceCharged)}</dd>
            </div>
            <div className="flex items-center gap-2 pt-2 text-on-surface-variant">
              <CreditCard className="size-4 text-secondary" aria-hidden="true" /> {payment?.label ?? 'Pay at Clinic'} — {payment?.description}
            </div>
          </dl>
        ) : (
          <>
            <div className="rounded-lg bg-surface-container-low p-space-md">
              <p className="mb-1 flex items-center gap-2 font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">
                <ClipboardList className="size-4 text-primary" aria-hidden="true" /> Treatment history & allergies
              </p>
              <p className="font-body-md text-body-md text-on-surface">{appointment.patientNotes || 'The patient did not add intake notes.'}</p>
            </div>
            <div className="rounded-lg bg-surface-container-low p-space-md">
              <p className="mb-1 flex items-center gap-2 font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">
                <ShieldCheck className="size-4 text-secondary" aria-hidden="true" /> Discretion preferences
              </p>
              <ul className="space-y-1 font-body-md text-body-md text-on-surface">
                <li>{appointment.preferences?.privateSuite ? '✓ Private VIP room & garage escort' : '• Standard arrival'}</li>
                <li>{appointment.preferences?.femaleStaff ? '✓ Female practitioner & staff only' : '• No gender preference'}</li>
              </ul>
            </div>
            <p className="font-label-sm text-label-sm text-on-surface-variant">Confidential — visible to your clinic, the treating doctor and platform administrators.</p>
          </>
        )}
      </div>
    </Modal>
  );
}
