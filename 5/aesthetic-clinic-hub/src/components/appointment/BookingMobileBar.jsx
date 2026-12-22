import { cn } from '@/utils/cn';

/**
 * Persistent bottom action bar for the booking steps below the lg breakpoint
 * (DESIGN.md: "stacked vertical flow with persistent sticky bottom booking
 * actions"). Same treatment as the clinic profile's mobile "Book" bar.
 * `data-mobile-action-bar` reserves page space so the footer is never hidden.
 */
export function BookingMobileBar({ title, detail, actions, className }) {
  return (
    <div
      data-mobile-action-bar=""
      className={cn(
        'fixed inset-x-0 bottom-0 z-40 border-t border-surface-container-high bg-surface/95 px-margin-mobile pt-3 shadow-modal backdrop-blur-xl pb-[calc(0.75rem+env(safe-area-inset-bottom))] lg:hidden',
        className,
      )}
      role="region"
      aria-label="Booking actions"
    >
      <div className="mx-auto flex max-w-page items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-title-md text-title-md text-on-surface">{title}</p>
          {detail && <p className="truncate font-label-md text-label-md text-primary">{detail}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      </div>
    </div>
  );
}
