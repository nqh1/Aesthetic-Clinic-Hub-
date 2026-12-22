import mongoose from 'mongoose';
import { ACTIVE_APPOINTMENT_STATUSES, APPOINTMENT_STATUSES, PAYMENT_METHODS } from '../constants/domain.js';
import { DATE_KEY, idField, jsonOptions, ref, Schema, subSchema, TIME_OF_DAY } from './helpers.js';

/**
 * Appointments (FR-5 booking, FR-6 clinic management). Business rules that
 * need other collections (slot availability, doctor ⇄ treatment pairing,
 * allowed transitions, visit-day guards) live in the service layer; the
 * schema enforces what a single document can guarantee.
 *
 * Overlap protection: services/slotLock.js claims each active appointment's
 * time range in a per-doctor-per-day SlotReservation document with a single
 * atomic update, so concurrent requests cannot both book overlapping times
 * (any duration, any start). The partial unique index below is a second guard
 * for identical start times.
 */

const proposalSchema = subSchema({
  dateKey: { type: String, match: DATE_KEY, required: true },
  slot: { type: String, match: TIME_OF_DAY, required: true },
  scheduledAt: { type: Date, required: true },
  proposedAt: { type: Date, default: Date.now },
});

/** Internal bookkeeping never sent to clients. */
const HIDDEN = ['holdsSlot', 'revision', 'idempotencyKey', 'decidedBy', 'createdBy'];

const appointmentSchema = new Schema(
  {
    _id: idField('apt'),
    clinicId: ref('Clinic', { required: true }),
    clinicServiceId: ref('ClinicService', { required: true }),
    treatmentId: ref('Treatment', { required: true }),
    userId: ref('User', { required: true }),
    doctorId: ref('Doctor', { required: true }),
    scheduledAt: { type: Date, required: true },
    durationMinutes: { type: Number, min: 5, max: 480, required: true },
    /** Price is locked at booking time (VAT-inclusive); vatAmount is the VAT share inside it. */
    priceCharged: { type: Number, min: 0, required: true },
    vatAmount: { type: Number, min: 0, default: 0 },
    currency: { type: String, enum: ['SAR'], default: 'SAR' },
    status: { type: String, enum: APPOINTMENT_STATUSES, default: 'pending' },
    /** Mirrors "status is active" so a partial unique index can stop double-booking. */
    holdsSlot: { type: Boolean, default: true },
    idempotencyKey: { type: String, required: true, trim: true, maxlength: 100 },
    patientNotes: { type: String, trim: true, maxlength: 1000, default: '' },
    preferences: { type: subSchema({ privateSuite: { type: Boolean, default: false }, femaleStaff: { type: Boolean, default: false } }), default: () => ({}) },
    paymentMethod: { type: String, enum: PAYMENT_METHODS, default: 'clinic' },
    suite: { type: String, trim: true, maxlength: 80, default: null },
    /** A clinic's proposed new time, waiting for the patient's answer. */
    proposal: { type: proposalSchema, default: null },
    cancelledAt: { type: Date, default: null },
    cancellationReason: { type: String, trim: true, maxlength: 500, default: null },
    /** Who cancelled: the patient, or the clinic (staff or the treating doctor). */
    cancelledBy: { type: String, enum: ['patient', 'clinic', null], default: null },
    /** FR-6 decision on a request: accepted (→ confirmed) or declined (→ cancelled). */
    decision: { type: String, enum: ['accepted', 'declined', null], default: null },
    decidedAt: { type: Date, default: null },
    decidedBy: ref('User', { default: null }),
    /** 'patient' = booked by the patient (starts pending); 'clinic' = booked by clinic staff for a patient. */
    source: { type: String, enum: ['patient', 'clinic'], default: 'patient' },
    createdBy: ref('User', { default: null }),
    /** The time before the last reschedule (shown in notifications and history). */
    previousScheduledAt: { type: Date, default: null },
    /** Incremented on every change; updates compare it so concurrent edits cannot overwrite each other. */
    revision: { type: Number, min: 0, default: 0 },
  },
  { timestamps: true, toJSON: jsonOptions(HIDDEN), toObject: jsonOptions(HIDDEN) },
);

// Double-booking prevention index from the database design: one active appointment per doctor and start time.
appointmentSchema.index({ doctorId: 1, scheduledAt: 1 }, { unique: true, partialFilterExpression: { holdsSlot: true } });
// Idempotency: a retried submission returns the existing appointment instead of creating another.
appointmentSchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true });
// Clinic lists and dashboards, patient history, a doctor's full history (all statuses), admin oversight.
appointmentSchema.index({ clinicId: 1, scheduledAt: 1 });
appointmentSchema.index({ userId: 1, scheduledAt: -1 });
appointmentSchema.index({ doctorId: 1, scheduledAt: -1 });
appointmentSchema.index({ status: 1, scheduledAt: -1 });
// "Does this listing still have bookings?" before a clinic removes a treatment.
appointmentSchema.index({ clinicServiceId: 1, status: 1 });

appointmentSchema.pre('validate', function derivedFields(next) {
  this.holdsSlot = ACTIVE_APPOINTMENT_STATUSES.includes(this.status);
  // CHECK: cancelled_at is set iff status = cancelled.
  if (this.status === 'cancelled' && !this.cancelledAt) this.cancelledAt = new Date();
  if (this.status !== 'cancelled') this.cancelledAt = null;
  next();
});

export const Appointment = mongoose.models.Appointment ?? mongoose.model('Appointment', appointmentSchema);

/** Fields every status update must set so derived values stay consistent (updates bypass the validate hook). */
export function statusFields(status, at = new Date()) {
  return {
    status,
    holdsSlot: ACTIVE_APPOINTMENT_STATUSES.includes(status),
    cancelledAt: status === 'cancelled' ? at : null,
  };
}

/**
 * Lock document for one doctor on one Riyadh day: the time ranges held by
 * that doctor's active appointments. `_id` is "<doctorId>|<YYYY-MM-DD>", so
 * there is exactly one per doctor-day and a claim is a single atomic update
 * ("push my range unless one overlaps") that MongoDB applies without races,
 * on a standalone server, a replica set or Atlas — no transactions needed.
 */
const intervalSchema = subSchema({
  appointmentId: ref('Appointment', { required: true }),
  start: { type: Date, required: true },
  end: { type: Date, required: true },
  reservedAt: { type: Date, required: true },
});

const slotReservationSchema = new Schema(
  {
    _id: { type: String, required: true, maxlength: 80 },
    doctorId: ref('Doctor', { required: true }),
    dateKey: { type: String, match: DATE_KEY, required: true },
    intervals: { type: [intervalSchema], default: [] },
  },
  { timestamps: true, toJSON: jsonOptions(), toObject: jsonOptions() },
);

slotReservationSchema.index({ doctorId: 1, dateKey: 1 });

export const SlotReservation = mongoose.models.SlotReservation ?? mongoose.model('SlotReservation', slotReservationSchema);
