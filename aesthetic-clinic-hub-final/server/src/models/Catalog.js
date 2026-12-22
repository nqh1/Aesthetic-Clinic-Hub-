import mongoose from 'mongoose';
import { TREATMENT_CATEGORIES } from '../constants/domain.js';
import { idField, jsonOptions, ref, Schema, subSchema } from './helpers.js';

/**
 * Global treatment catalog: specialties (Stitch "Curated Aesthetic
 * Specialties"), treatments (`services` table) and each clinic's priced
 * listing of a treatment (`clinic_service`).
 */

const specialtySchema = new Schema(
  {
    _id: { type: String, required: true, trim: true, maxlength: 40, match: /^[a-z0-9-]+$/ },
    index: { type: String, trim: true, maxlength: 4 },
    overline: { type: String, trim: true, maxlength: 60 },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    shortLabel: { type: String, required: true, trim: true, maxlength: 60 },
    description: { type: String, trim: true, maxlength: 400 },
    image: { type: String, trim: true, maxlength: 500 },
    category: { type: String, enum: TREATMENT_CATEGORIES, required: true },
  },
  { timestamps: true, toJSON: jsonOptions(), toObject: jsonOptions() },
);

const treatmentSchema = new Schema(
  {
    _id: idField('trt'),
    name: { type: String, required: true, trim: true, minlength: 3, maxlength: 120 },
    specialtyId: ref('Specialty', { required: true }),
    category: { type: String, enum: TREATMENT_CATEGORIES, required: true },
    shortDescription: { type: String, trim: true, maxlength: 300, default: '' },
    description: { type: String, trim: true, maxlength: 2000, default: '' },
    bestFor: [{ type: String, trim: true, maxlength: 80 }],
    durationMinutes: { type: Number, min: 5, max: 480, default: 45 },
    downtime: { type: String, trim: true, maxlength: 80, default: 'Varies' },
    resultsIn: { type: String, trim: true, maxlength: 80, default: 'Varies' },
    longevity: { type: String, trim: true, maxlength: 80, default: 'Varies' },
    sessions: { type: String, trim: true, maxlength: 120, default: 'As advised' },
    anesthesia: { type: String, trim: true, maxlength: 80, default: 'As advised' },
    image: { type: String, trim: true, maxlength: 500, default: null },
    popular: { type: Boolean, default: false },
    keywords: [{ type: String, trim: true, lowercase: true, maxlength: 40 }],
  },
  { timestamps: true, toJSON: jsonOptions(), toObject: jsonOptions() },
);

treatmentSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
treatmentSchema.index({ specialtyId: 1, popular: -1 });

const clinicServiceSchema = new Schema(
  {
    _id: idField('cs'),
    clinicId: ref('Clinic', { required: true }),
    treatmentId: ref('Treatment', { required: true }),
    title: { type: String, required: true, trim: true, minlength: 5, maxlength: 90 },
    shortTitle: { type: String, trim: true, maxlength: 40 },
    tag: { type: String, trim: true, maxlength: 28, default: null },
    description: { type: String, required: true, trim: true, minlength: 20, maxlength: 300 },
    priceMin: { type: Number, required: true, min: [1, 'Price must be greater than 0 SAR.'] },
    priceMax: { type: Number, required: true, min: [1, 'Price must be greater than 0 SAR.'] },
    priceNote: { type: String, trim: true, maxlength: 50, default: '' },
    currency: { type: String, enum: ['SAR'], default: 'SAR' },
    durationMinutes: { type: Number, required: true, min: 5, max: 480 },
    /** Extra chips besides the duration chip, which is derived from durationMinutes when read. */
    highlights: [subSchema({ icon: { type: String, maxlength: 40 }, label: { type: String, maxlength: 60 } })],
    /** Specialists who perform this listing — the source of truth for doctor/treatment compatibility. */
    doctorIds: [ref('Doctor')],
    isAvailable: { type: Boolean, default: true },
    /** Removed from the menu but kept so past appointments keep their treatment details. */
    isArchived: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true, toJSON: jsonOptions(), toObject: jsonOptions() },
);

// UNIQUE(clinic_id, service_id) among listings still on the menu.
clinicServiceSchema.index({ clinicId: 1, treatmentId: 1 }, { unique: true, partialFilterExpression: { isArchived: false } });
clinicServiceSchema.index({ treatmentId: 1, isAvailable: 1 });
clinicServiceSchema.index({ doctorIds: 1 });

clinicServiceSchema.pre('validate', function priceRange(next) {
  if (this.priceMax < this.priceMin) this.invalidate('priceMax', 'Maximum price must be ≥ minimum price.');
  if (!this.shortTitle) this.shortTitle = this.title;
  if (this.isArchived && !this.archivedAt) this.archivedAt = new Date();
  next();
});

export const Specialty = mongoose.models.Specialty ?? mongoose.model('Specialty', specialtySchema);
export const Treatment = mongoose.models.Treatment ?? mongoose.model('Treatment', treatmentSchema);
export const ClinicService = mongoose.models.ClinicService ?? mongoose.model('ClinicService', clinicServiceSchema);
