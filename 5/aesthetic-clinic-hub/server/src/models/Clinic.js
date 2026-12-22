import mongoose from 'mongoose';
import { AMENITY_KEYS, CLINIC_STATUSES, DISTRICT_IDS } from '../constants/domain.js';
import { E164, idField, jsonOptions, ref, Schema, subSchema, TIME_OF_DAY } from './helpers.js';

/**
 * Clinic (`clinics` + `clinic_images` in the database design). One document
 * is one location: the current requirements and Stitch screens have no
 * multi-branch flow, so a separate Branch model is deferred (see
 * docs/backend-mapping.md).
 *
 * Ratings and review counts are NOT stored: they are derived from approved
 * reviews (services/ratings.js), exactly like the frontend mock.
 */

const featureSchema = subSchema({
  mohLicensed: { type: Boolean, default: false },
  vipLounge: { type: Boolean, default: false },
  valet: { type: Boolean, default: false },
  femaleDermatologists: { type: Boolean, default: false },
  weekend: { type: Boolean, default: false },
  instantConfirmation: { type: Boolean, default: false },
});

const clinicSchema = new Schema(
  {
    _id: idField('clinic'),
    name: { type: String, required: true, trim: true, minlength: 3, maxlength: 120 },
    nameAr: { type: String, trim: true, maxlength: 120, default: null },
    category: { type: String, trim: true, maxlength: 80, required: true },
    shortDescription: { type: String, trim: true, maxlength: 300, default: '' },
    description: { type: String, trim: true, maxlength: 2000, default: '' },
    philosophyTitle: { type: String, trim: true, maxlength: 120, default: null },
    standards: [subSchema({ icon: String, title: { type: String, maxlength: 80 }, text: { type: String, maxlength: 300 } })],

    // ── Location ──
    districtId: { type: String, enum: DISTRICT_IDS, required: true },
    districtLabel: { type: String, trim: true, maxlength: 80, required: true },
    address: { type: String, trim: true, maxlength: 300, required: true },
    latitude: { type: Number, min: -90, max: 90, required: true },
    longitude: { type: Number, min: -180, max: 180, required: true },
    travelNote: { type: String, trim: true, maxlength: 200, default: '' },

    // ── Contact & licensing (FR-3) ──
    contactNo: { type: String, trim: true, match: E164, required: true },
    whatsapp: { type: String, trim: true, match: /^\d{8,15}$/, default: null },
    licenseNumber: { type: String, trim: true, maxlength: 40, required: true },
    crNumber: { type: String, trim: true, match: /^\d{10}$/, default: null },
    scfhsLicense: { type: String, trim: true, maxlength: 40, default: null },
    documents: [subSchema({ type: { type: String, maxlength: 80 }, fileName: { type: String, maxlength: 200 }, size: { type: String, maxlength: 20 } })],

    // ── Verification (FR-3: only verified clinics are public) ──
    verificationStatus: { type: String, enum: CLINIC_STATUSES, default: 'pending' },
    verifiedAt: { type: Date, default: null },
    verifiedByAdminId: ref('User', { default: null }),
    rejectionReason: { type: String, trim: true, maxlength: 500, default: null },
    submittedAt: { type: Date, default: null },
    ownerId: ref('User', { required: true }),

    // ── Presentation (Stitch discovery cards & profile) ──
    teamSize: { type: Number, min: 0, default: 0 },
    teamLabel: { type: String, trim: true, maxlength: 40, default: 'Doctors' },
    startingPrice: { type: Number, min: 0, required: true },
    highlightBadge: { type: subSchema({ label: { type: String, maxlength: 40 }, tone: { type: String, maxlength: 20 } }), default: null },
    signatureTreatments: [{ type: String, trim: true, maxlength: 60 }],
    tags: [{ type: String, trim: true, maxlength: 40 }],
    amenities: [{ type: String, enum: AMENITY_KEYS }],
    features: { type: featureSchema, default: () => ({}) },
    languages: [{ type: String, trim: true, maxlength: 30 }],
    openingHours: {
      type: subSchema({
        open: { type: String, match: TIME_OF_DAY, required: true },
        close: { type: String, match: TIME_OF_DAY, required: true },
        closedDays: [{ type: Number, min: 0, max: 6 }],
      }),
      required: true,
    },
    suites: [{ type: String, trim: true, maxlength: 80 }],
    /** Position on the home page "featured clinics" row (null = not featured). */
    featuredRank: { type: Number, min: 1, max: 99, default: null },
    coverImage: { type: String, trim: true, maxlength: 500, default: null },
    featuredImage: { type: String, trim: true, maxlength: 500, default: null },
    gallery: [subSchema({ src: { type: String, maxlength: 500, required: true }, caption: { type: String, maxlength: 120 }, badge: { type: String, maxlength: 60 } })],
  },
  { timestamps: true, toJSON: jsonOptions(), toObject: jsonOptions() },
);

clinicSchema.index({ licenseNumber: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
clinicSchema.index({ verificationStatus: 1, districtId: 1 });
clinicSchema.index({ ownerId: 1 });

clinicSchema.pre('validate', function verificationPair(next) {
  // Paired CHECK from the database design: verified ⇔ verifiedAt is set.
  if (this.verificationStatus === 'verified' && !this.verifiedAt) this.verifiedAt = new Date();
  if (this.verificationStatus !== 'verified') {
    this.verifiedAt = null;
    this.verifiedByAdminId = null;
  }
  if (this.openingHours && this.openingHours.close <= this.openingHours.open) this.invalidate('openingHours.close', 'Closing time must be after opening time.');
  next();
});

export const Clinic = mongoose.models.Clinic ?? mongoose.model('Clinic', clinicSchema);
