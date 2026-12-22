import { useState } from 'react';
import { CalendarRange, Pencil, Plane } from 'lucide-react';
import { Avatar } from '@/components/common/Avatar';
import { Badge } from '@/components/common/Badge';
import { Button } from '@/components/common/Button';
import { Skeleton } from '@/components/common/Skeleton';
import { EmptyState, ErrorState } from '@/components/common/States';
import { PageHeader, Panel } from '@/components/dashboard/DashboardUI';
import { useAsync } from '@/hooks/useAsync';
import { useAuth } from '@/hooks/useAuth';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useToast } from '@/hooks/useToast';
import { getClinicSchedules, updateDoctorSchedule } from '@/services/doctorService';
import { cn } from '@/utils/cn';
import { addDays, dayOfWeek, fromDateKey, todayKey, WEEKDAYS } from '@/utils/date';
import { formatDate, formatSlot } from '@/utils/format';
import { ScheduleEditorModal } from './components/ScheduleEditorModal';

const DAY_COUNT = 7;

/** Cell colour: leave, busy (4+ visits), booked, open, off. */
function dayTone(day) {
  if (day.leave) return 'bg-tertiary-fixed/60 text-on-tertiary-fixed';
  if (!day.block) return 'bg-surface-container-high/60 text-outline';
  if (day.booked >= 4) return 'bg-primary-container text-on-primary-container';
  if (day.booked) return 'bg-secondary-fixed/50 text-on-secondary-fixed';
  return 'bg-surface-container-low text-on-surface-variant';
}

const hoursLabel = (block) => `${formatSlot(block.start).replace(':00', '')}–${formatSlot(block.end).replace(':00', '')}`;
const dayLabel = (dateKey) => `${WEEKDAYS[dayOfWeek(dateKey)].slice(0, 3)} ${fromDateKey(dateKey).getDate()}`;

function DayContent({ day }) {
  if (day.leave) {
    return (
      <span className="flex flex-col items-center gap-1">
        <Plane className="size-4" aria-hidden="true" /> On leave
      </span>
    );
  }
  if (!day.block) return 'Off';
  return (
    <span className="flex flex-col items-center gap-0.5">
      <span className="font-semibold">{day.booked} booked</span>
      {/* Full-strength text: at 80 % opacity the hours fell to 3.5:1 on the busiest (plum) cells (axe, Phase 6). */}
      <span>{hoursLabel(day.block)}</span>
    </span>
  );
}

function EditButton({ row, onEdit }) {
  return (
    <button
      type="button"
      onClick={() => onEdit(row)}
      aria-label={`Edit availability for ${row.doctor.name}`}
      className="rounded-md p-1.5 text-on-surface-variant hover:bg-surface-container-high hover:text-primary"
    >
      <Pencil className="size-4" aria-hidden="true" />
    </button>
  );
}

/** Wide screens: the Stitch-style specialists × days grid. */
function ScheduleTable({ rows, days, onEdit }) {
  return (
    <table className="hidden w-full border-separate border-spacing-2 text-left xl:table">
      <caption className="sr-only">Specialist schedule for the next seven days</caption>
      <thead>
        <tr className="font-label-md text-label-md text-on-surface-variant">
          <th scope="col" className="w-56">
            Specialist
          </th>
          {days.map((key, index) => (
            <th key={key} scope="col" className={cn('text-center', index === 0 && 'text-secondary')}>
              {dayLabel(key)}
              {index === 0 && <span className="block font-label-sm text-label-sm">Today</span>}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.doctor.id}>
            <th scope="row" className="rounded-lg bg-surface-container-low p-2 align-middle">
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <Avatar src={row.doctor.headshot} name={row.doctor.name} size="sm" />
                  <span className="truncate font-title-md text-body-sm font-semibold text-on-surface">{row.doctor.name}</span>
                </span>
                <EditButton row={row} onEdit={onEdit} />
              </div>
            </th>
            {row.days.map((day) => (
              <td key={day.dateKey} className={cn('h-20 rounded-lg p-2 text-center align-middle font-label-sm text-label-sm', dayTone(day))}>
                <DayContent day={day} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Below xl: one card per specialist with a wrapping day grid — no sideways scrolling. */
function ScheduleCards({ rows, onEdit }) {
  return (
    <ul className="space-y-space-sm xl:hidden">
      {rows.map((row) => (
        <li key={row.doctor.id} className="rounded-xl p-space-sm ring-1 ring-surface-container-high">
          <div className="mb-space-sm flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <Avatar src={row.doctor.headshot} name={row.doctor.name} size="sm" />
              <span className="truncate font-title-md text-title-md text-on-surface">{row.doctor.name}</span>
            </span>
            <EditButton row={row} onEdit={onEdit} />
          </div>
          <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7" aria-label={`${row.doctor.name}: next ${DAY_COUNT} days`}>
            {row.days.map((day, index) => (
              <li key={day.dateKey} className={cn('flex flex-col items-center gap-1 rounded-lg px-2 py-2.5 text-center font-label-sm text-label-sm', dayTone(day))}>
                <span className="font-semibold">
                  {dayLabel(day.dateKey)}
                  {index === 0 ? ' · Today' : ''}
                </span>
                <DayContent day={day} />
              </li>
            ))}
          </ol>
        </li>
      ))}
    </ul>
  );
}

/** 7-day clinic schedule: specialists × days with hours, bookings and leave. */
export default function ClinicSchedulePage() {
  useDocumentTitle('Schedule');
  const { user } = useAuth();
  const toast = useToast();
  const [editing, setEditing] = useState(null);
  // keepPreviousData: saving hours refreshes the grid in place.
  const schedules = useAsync(() => getClinicSchedules(user.clinicId, { days: DAY_COUNT }), [user.clinicId], { keepPreviousData: true });

  const days = Array.from({ length: DAY_COUNT }, (_, index) => addDays(todayKey(), index));
  const rows = schedules.data ?? [];

  const save = async (blocks) => {
    await updateDoctorSchedule(editing.doctor.id, user.clinicId, blocks);
    toast.success('Availability updated', editing.doctor.name);
    schedules.reload();
  };

  return (
    <>
      <PageHeader
        title="Schedule"
        meta={
          <>
            <CalendarRange className="size-4 text-secondary" aria-hidden="true" />
            <span>
              Next 7 days • {formatDate(fromDateKey(days[0]))} – {formatDate(fromDateKey(days[DAY_COUNT - 1]))} • Riyadh time
            </span>
          </>
        }
      />

      <Panel title="7-Day Specialist Grid" subtitle="Working hours, booked visits and leave for every specialist">
        {schedules.error && !schedules.data ? (
          <ErrorState error={schedules.error} onRetry={schedules.reload} />
        ) : !schedules.data ? (
          <Skeleton className="h-80 w-full" />
        ) : rows.length === 0 ? (
          <EmptyState compact title="No specialists on the roster" description="Add specialists to build your schedule." />
        ) : (
          <div className={cn('transition-opacity', schedules.isLoading && 'opacity-70')} aria-busy={schedules.isLoading || undefined}>
            <ScheduleTable rows={rows} days={days} onEdit={setEditing} />
            <ScheduleCards rows={rows} onEdit={setEditing} />
          </div>
        )}
        <div className="mt-space-md flex flex-wrap items-center gap-space-md font-label-sm text-label-sm text-on-surface-variant">
          <span className="flex items-center gap-1.5"><span className="size-3 rounded-sm bg-surface-container-low ring-1 ring-outline-variant/40" /> Open</span>
          <span className="flex items-center gap-1.5"><span className="size-3 rounded-sm bg-secondary-fixed/50" /> Booked</span>
          <span className="flex items-center gap-1.5"><span className="size-3 rounded-sm bg-primary-container" /> 4+ visits</span>
          <span className="flex items-center gap-1.5"><span className="size-3 rounded-sm bg-tertiary-fixed/60" /> Leave</span>
        </div>
      </Panel>

      {rows.some((row) => row.leaves.length) && (
        <Panel title="Upcoming Leave" titleSize="title">
          <ul className="flex flex-wrap gap-2">
            {rows.flatMap((row) =>
              row.leaves.map((leave) => (
                <li key={leave.id}>
                  <Badge tone="blush" size="lg" className="whitespace-normal">
                    {row.doctor.name} • {formatDate(fromDateKey(leave.startDate))}
                    {leave.endDate !== leave.startDate ? ` – ${formatDate(fromDateKey(leave.endDate))}` : ''} • {leave.reason}
                  </Badge>
                </li>
              )),
            )}
          </ul>
        </Panel>
      )}

      {editing && <ScheduleEditorModal key={editing.doctor.id} isOpen doctor={editing.doctor} blocks={editing.blocks} onClose={() => setEditing(null)} onSave={save} />}
      <p className="font-body-sm text-body-sm text-on-surface-variant">
        Tip: specialists can also manage their own leave from the Specialist Workstation.{' '}
        <Button variant="ghost" size="xs" className="px-1 text-primary" onClick={() => toast.info('Specialist workstation', 'Doctors sign in via the Provider Hub → Practitioner.')}>
          Learn more
        </Button>
      </p>
    </>
  );
}
