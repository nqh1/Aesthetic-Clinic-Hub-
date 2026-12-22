import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Stethoscope } from 'lucide-react';
import { Navigate, useNavigate, useOutletContext } from 'react-router';
import { BookingMobileBar } from '@/components/appointment/BookingMobileBar';
import { BookingSummary } from '@/components/appointment/BookingSummary';
import { BookingWorkspace } from '@/components/appointment/BookingWorkspace';
import { Button } from '@/components/common/Button';
import { IconButton } from '@/components/common/IconButton';
import { Tabs } from '@/components/common/Navigation';
import { RowSkeleton } from '@/components/common/Skeleton';
import { EmptyState, ErrorState } from '@/components/common/States';
import { ServiceMenuItem } from '@/components/clinic/ServiceMenuItem';
import { ROUTES } from '@/constants/routes';
import { specialties } from '@/data/treatments';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useBookingStore } from '@/store/bookingStore';
import { canAccessStep, firstIncompleteStep } from '@/utils/booking';
import { formatPrice } from '@/utils/format';

/** Step 2 — choose a treatment from the clinic's menu. */
export default function BookingServicePage() {
  useDocumentTitle('Book · Choose Treatment');
  const { booking, clinic, doctor, clinicLoading, clinicError, reloadClinic } = useOutletContext();
  const selectService = useBookingStore((state) => state.selectService);
  const selectDoctor = useBookingStore((state) => state.selectDoctor);
  const navigate = useNavigate();
  const [category, setCategory] = useState('all');

  // A specialist chosen before the treatment ("Book with Dr. …") narrows the menu to what they perform.
  const menu = useMemo(() => (clinic?.services ?? []).filter((service) => !doctor || service.doctorIds.includes(doctor.id)), [clinic, doctor]);

  const categories = useMemo(() => {
    const ids = [...new Set(menu.map((service) => service.treatment?.specialtyId))];
    return [{ value: 'all', label: `All Services (${menu.length})` }, ...specialties.filter((item) => ids.includes(item.id)).map((item) => ({ value: item.id, label: item.shortLabel }))];
  }, [menu]);

  // "Book this treatment": pre-select the clinic's listing for that treatment.
  useEffect(() => {
    if (!booking.treatmentId || booking.clinicServiceId) return;
    const match = menu.find((service) => service.treatmentId === booking.treatmentId);
    if (match) selectService(match.id, { doctorIds: match.doctorIds });
  }, [booking.treatmentId, booking.clinicServiceId, menu, selectService]);

  if (!canAccessStep(booking, 'service')) return <Navigate to={firstIncompleteStep(booking).path} replace />;

  const services = menu
    .filter((service) => category === 'all' || service.treatment?.specialtyId === category)
    .sort((a, b) => Number(b.treatmentId === booking.treatmentId) - Number(a.treatmentId === booking.treatmentId));
  const selected = clinic?.services.find((service) => service.id === booking.clinicServiceId);

  // Skips the specialist step when the chosen specialist performs the treatment.
  const continueToNextStep = () => navigate(firstIncompleteStep(useBookingStore.getState()).path);
  const choose = (service) => {
    selectService(service.id, { doctorIds: service.doctorIds });
    continueToNextStep();
  };

  return (
    <BookingWorkspace
      overline="Step 02 · Choose Treatment"
      title="Treatment Menu & Transparent Pricing"
      description="All prices include 15% VAT and are locked at the moment you confirm."
      aside={
        <BookingSummary clinic={clinic} service={selected} doctor={doctor} loading={clinicLoading}>
          <div className="flex gap-2">
            <Button variant="soft" leftIcon={ArrowLeft} onClick={() => navigate(ROUTES.booking.clinic)}>
              Back
            </Button>
            <Button className="flex-1" rightIcon={ArrowRight} disabled={!selected} onClick={continueToNextStep}>
              {doctor ? 'Continue to Date & Time' : 'Continue to Specialist'}
            </Button>
          </div>
        </BookingSummary>
      }
      mobileBar={
        <BookingMobileBar
          title={selected?.shortTitle ?? 'Choose a treatment'}
          detail={selected ? `${formatPrice(selected.priceMin)} • VAT incl.` : clinic?.name}
          actions={
            <>
              <IconButton icon={ArrowLeft} label="Back to clinics" variant="soft" onClick={() => navigate(ROUTES.booking.clinic)} />
              <Button rightIcon={ArrowRight} disabled={!selected} onClick={continueToNextStep}>
                Continue
              </Button>
            </>
          }
        />
      }
    >
      {clinicError ? (
        <ErrorState error={clinicError} onRetry={reloadClinic} />
      ) : clinicLoading || !clinic ? (
        <div className="space-y-space-sm">
          {Array.from({ length: 4 }, (_, index) => (
            <RowSkeleton key={index} />
          ))}
        </div>
      ) : clinic.services.length === 0 ? (
        <EmptyState title="No bookable treatments" description="This clinic has not published treatments yet." action={<Button to={ROUTES.booking.clinic}>Choose another clinic</Button>} />
      ) : (
        <>
          {doctor && (
            <div className="flex flex-col gap-2 rounded-lg bg-secondary-fixed/30 px-4 py-3 text-on-secondary-fixed sm:flex-row sm:items-center sm:justify-between">
              <p className="flex items-center gap-2 font-body-sm text-body-sm">
                <Stethoscope className="size-4 shrink-0 text-secondary" aria-hidden="true" />
                Showing treatments performed by <strong className="font-semibold">{doctor.name}</strong>.
              </p>
              <Button variant="ghost" size="sm" className="self-start text-primary sm:self-auto" onClick={() => selectDoctor(null)}>
                Show all specialists’ treatments
              </Button>
            </div>
          )}
          {menu.length === 0 ? (
            <EmptyState
              compact
              title={`${doctor?.name ?? 'This specialist'} has no bookable treatments right now`}
              description="Choose another specialist to see the clinic’s full menu."
              action={<Button onClick={() => selectDoctor(null)}>Show all treatments</Button>}
            />
          ) : (
            <>
              <Tabs variant="chips" tabs={categories} value={category} onChange={setCategory} label="Treatment categories" />
              <div className="space-y-4">
                {services.map((service) => (
                  <ServiceMenuItem key={service.id} service={service} selected={service.id === booking.clinicServiceId} onSelect={choose} />
                ))}
              </div>
            </>
          )}
        </>
      )}
    </BookingWorkspace>
  );
}
