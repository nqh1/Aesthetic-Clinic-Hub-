import mongoose from 'mongoose';
import { APPOINTMENT_EVENTS, NOTIFICATION_TYPES, REVIEW_STATUSES } from '../constants/domain.js';
import { idField, jsonOptions, ref, Schema, subSchema } from './helpers.js';

/** Reviews (FR-8), saved clinics and in-app notifications. */

const subRating = { type: Number, min: 1, max: 5 };

const reviewSchema = new Schema(
  {
    _id: idField('rev'),
    appointmentId: ref('Appointment', { required: true }),
    clinicId: ref('Clinic', { required: true }),
    doctorId: ref('Doctor', { default: null }),
    userId: ref('User', { required: true }),
    rating: { type: Number, min: 1, max: 5, required: true },
    subRatings: { type: subSchema({ cleanliness: subRating, consultation: subRating, results: subRating, punctuality: subRating }), default: () => ({}) },
    treatmentLabel: { type: String, trim: true, maxlength: 80, default: '' },
    description: { type: String, required: true, trim: true, minlength: 20, maxlength: 1200 },
    isVerifiedPatient: { type: Boolean, default: true },
    status: { type: String, enum: REVIEW_STATUSES, default: 'pending' },
    featured: { type: Boolean, default: false },
    reply: {
      type: subSchema({
        text: { type: String, trim: true, minlength: 10, maxlength: 600, required: true },
        authorName: { type: String, trim: true, maxlength: 120 },
        createdAt: { type: Date, default: Date.now },
      }),
      default: null,
    },
  },
  { timestamps: true, toJSON: jsonOptions(), toObject: jsonOptions() },
);

// UNIQUE(appointment_id, user_id): one review per patient per visit.
reviewSchema.index({ appointmentId: 1, userId: 1 }, { unique: true });
reviewSchema.index({ clinicId: 1, status: 1, createdAt: -1 });
reviewSchema.index({ doctorId: 1, status: 1 });
reviewSchema.index({ status: 1, createdAt: -1 });

const savedClinicSchema = new Schema(
  {
    _id: idField('fav'),
    userId: ref('User', { required: true }),
    clinicId: ref('Clinic', { required: true }),
  },
  { timestamps: true, toJSON: jsonOptions(), toObject: jsonOptions() },
);

savedClinicSchema.index({ userId: 1, clinicId: 1 }, { unique: true });

const notificationSchema = new Schema(
  {
    _id: idField('ntf'),
    userId: ref('User', { required: true }),
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    body: { type: String, trim: true, maxlength: 400, default: '' },
    link: { type: String, trim: true, maxlength: 300, default: null },
    read: { type: Boolean, default: false },
    /** The appointment this notification is about (appointment events). */
    appointmentId: ref('Appointment', { default: null }),
    event: { type: String, enum: [...APPOINTMENT_EVENTS, null], default: null },
    /**
     * "<appointmentId>:<event>:<revision>" — unique per recipient, so a retried
     * request or a repeated write never notifies the same person twice.
     */
    eventKey: { type: String, trim: true, maxlength: 160, default: null },
  },
  { timestamps: true, toJSON: jsonOptions(['eventKey']), toObject: jsonOptions(['eventKey']) },
);

// Header feed (newest first) and unread lookups for the signed-in user.
notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, read: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, eventKey: 1 }, { unique: true, partialFilterExpression: { eventKey: { $type: 'string' } } });
notificationSchema.index({ appointmentId: 1 }, { partialFilterExpression: { appointmentId: { $type: 'string' } } });

export const Review = mongoose.models.Review ?? mongoose.model('Review', reviewSchema);
export const SavedClinic = mongoose.models.SavedClinic ?? mongoose.model('SavedClinic', savedClinicSchema);
export const Notification = mongoose.models.Notification ?? mongoose.model('Notification', notificationSchema);
