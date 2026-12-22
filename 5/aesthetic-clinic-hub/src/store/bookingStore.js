import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

/**
 * Booking flow selections (Clinic → Treatment → Specialist → Date & Time →
 * Confirmation). Kept in sessionStorage so a refresh mid-booking does not
 * lose progress, but a new browser session starts clean.
 *
 * Selecting an earlier step clears the later steps that depend on it —
 * except a chosen specialist, who is kept when they perform the new treatment
 * (e.g. "Book with Dr. Reem" → pick one of her treatments).
 */

const newIdempotencyKey = () => globalThis.crypto?.randomUUID?.() ?? `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;

const initialState = {
  /** Treatment the patient arrived for ("Book this treatment"); pre-selects it at each clinic. */
  treatmentId: null,
  clinicId: null,
  clinicServiceId: null,
  doctorId: null, // a doctor id or 'any' (next available specialist)
  dateKey: null,
  slot: null,
  preferences: { privateSuite: false, femaleStaff: false },
  patientNotes: '',
  /** Unsubmitted Date & Time form values, kept when moving Back and forward. */
  intakeDraft: null,
  paymentMethod: 'clinic',
  idempotencyKey: newIdempotencyKey(),
  confirmedAppointmentId: null,
};

export const useBookingStore = create(
  persist(
    (set) => ({
      ...initialState,

      /** Pre-fill from a clinic profile or discovery card (?clinic=&service=&doctor=). */
      start: ({ treatmentId = null, clinicId = null, clinicServiceId = null, doctorId = null, dateKey = null, slot = null } = {}) =>
        set({
          ...initialState,
          idempotencyKey: newIdempotencyKey(),
          treatmentId,
          clinicId,
          clinicServiceId,
          doctorId,
          dateKey,
          slot,
        }),

      selectClinic: (clinicId) =>
        set((state) =>
          state.clinicId === clinicId
            ? {}
            : { clinicId, clinicServiceId: null, doctorId: null, dateKey: null, slot: null, confirmedAppointmentId: null },
        ),

      /** `doctorIds`: specialists who perform the treatment — a chosen specialist among them is kept. */
      selectService: (clinicServiceId, { doctorIds = [] } = {}) =>
        set((state) => {
          if (state.clinicServiceId === clinicServiceId) return {};
          const keepDoctor = state.doctorId === 'any' || doctorIds.includes(state.doctorId);
          return { clinicServiceId, doctorId: keepDoctor ? state.doctorId : null, dateKey: null, slot: null };
        }),

      selectDoctor: (doctorId) => set((state) => (state.doctorId === doctorId ? {} : { doctorId, dateKey: null, slot: null })),

      selectDate: (dateKey) => set((state) => (state.dateKey === dateKey ? {} : { dateKey, slot: null })),

      selectSlot: (slot) => set({ slot }),

      setDetails: ({ preferences, patientNotes }) => set({ preferences, patientNotes, intakeDraft: null }),

      saveIntakeDraft: (intakeDraft) => set({ intakeDraft }),

      /** Clears selections that no longer fit the clinic's live menu and roster. */
      applyCorrections: (patch) => set(patch),

      setPaymentMethod: (paymentMethod) => set({ paymentMethod }),

      markConfirmed: (appointmentId) => set({ confirmedAppointmentId: appointmentId }),

      reset: () => set({ ...initialState, idempotencyKey: newIdempotencyKey() }),
    }),
    {
      name: 'ach.booking',
      storage: createJSONStorage(() => sessionStorage),
    },
  ),
);
