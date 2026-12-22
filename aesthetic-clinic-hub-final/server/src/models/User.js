import mongoose from 'mongoose';
import { DISTRICT_IDS, ROLE_VALUES, ROLES, USER_STATUSES } from '../constants/domain.js';
import { DATE_KEY, E164, idField, jsonOptions, ref, Schema, subSchema } from './helpers.js';

/** Fields that must never appear in API responses (credentials, plus the internal demo-account marker). */
export const USER_SECRET_FIELDS = ['passwordHash', 'tokenVersion', 'passwordResetTokenHash', 'passwordResetExpiresAt', 'isDemo'];

const preferencesSchema = subSchema({
  femaleStaff: { type: Boolean, default: false },
  whatsappReminders: { type: Boolean, default: false },
  privateArrival: { type: Boolean, default: false },
});

const userSchema = new Schema(
  {
    _id: idField('usr'),
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254, match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
    phone: { type: String, trim: true, match: E164, default: null },
    role: { type: String, enum: ROLE_VALUES, required: true },
    status: { type: String, enum: USER_STATUSES, default: 'active' },

    // ── Credentials (select: false — loaded explicitly by the auth service only) ──
    passwordHash: { type: String, required: true, select: false },
    /** Incremented on password change / sign-out everywhere; tokens carrying an older value are rejected. */
    tokenVersion: { type: Number, default: 0, select: false },
    passwordResetTokenHash: { type: String, select: false, default: undefined },
    passwordResetExpiresAt: { type: Date, select: false, default: undefined },
    lastLoginAt: { type: Date, default: null },
    lastPasswordChangedAt: { type: Date, default: null },
    /**
     * Set by the development seed (npm run seed) on every account it writes: those accounts share a
     * published demo password. A production server refuses to sign them in (config.auth.allowDemoAccounts).
     */
    isDemo: { type: Boolean, default: false },

    // ── Profile ──
    district: { type: String, enum: [...DISTRICT_IDS, null], default: null },
    dateOfBirth: { type: String, match: DATE_KEY, default: null },
    preferences: { type: preferencesSchema, default: () => ({}) },
    avatar: { type: String, trim: true, maxlength: 500, default: null },
    tier: { type: String, trim: true, maxlength: 40, default: null },
    fileNo: { type: String, trim: true, maxlength: 40, default: null },
    jobTitle: { type: String, trim: true, maxlength: 80, default: null },

    // ── Role links ──
    clinicId: ref('Clinic', { default: null }),
    doctorId: ref('Doctor', { default: null }),
  },
  { timestamps: true, toJSON: jsonOptions(USER_SECRET_FIELDS), toObject: jsonOptions(USER_SECRET_FIELDS) },
);

userSchema.index({ email: 1 }, { unique: true });
// One account per mobile number; accounts without a phone are not indexed.
userSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: 'string' } } });
userSchema.index({ role: 1, status: 1, createdAt: -1 });
userSchema.index({ clinicId: 1 }, { partialFilterExpression: { clinicId: { $type: 'string' } } });
// Password-reset lookups by the (hashed) token; only accounts with an open reset are indexed.
userSchema.index({ passwordResetTokenHash: 1 }, { unique: true, partialFilterExpression: { passwordResetTokenHash: { $type: 'string' } } });

userSchema.pre('validate', function linkRoles(next) {
  if (this.role === ROLES.CLINIC && !this.clinicId) this.invalidate('clinicId', 'Clinic accounts must be linked to a clinic.');
  if (this.role === ROLES.DOCTOR && !this.doctorId) this.invalidate('doctorId', 'Doctor accounts must be linked to a doctor profile.');
  next();
});

export const User = mongoose.models.User ?? mongoose.model('User', userSchema);
