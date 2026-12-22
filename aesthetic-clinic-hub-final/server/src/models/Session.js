import mongoose from 'mongoose';
import { ref, Schema } from './helpers.js';

/**
 * Server-side session records (Phase 7). The session cookie is still a signed
 * JWT, but it now names one of these records (`sid`), so a session can be
 * ended on the server — logout, password reset, password change, inactivity
 * — even while a browser (or a copied cookie) still holds the token.
 *
 *   createdAt       sign-in time
 *   lastActivityAt  last *qualifying* user activity (services/session.service.js);
 *                   more than SESSION_IDLE_DAYS (60) before now → the session is over
 *   expiresAt       absolute end (SESSION_TTL_HOURS or REMEMBER_ME_DAYS after sign-in),
 *                   independent of activity; a TTL index deletes the record afterwards
 *
 * The record holds no token, password or personal data — only the user id.
 */
const sessionSchema = new Schema(
  {
    _id: { type: String, required: true, maxlength: 64 },
    userId: ref('User', { required: true }),
    remember: { type: Boolean, default: false },
    createdAt: { type: Date, required: true },
    lastActivityAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false },
);

// Ending every session of one account (password reset/change) and finding them.
sessionSchema.index({ userId: 1 });
// Housekeeping: MongoDB removes a record once its absolute expiry has passed.
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Session = mongoose.models.Session ?? mongoose.model('Session', sessionSchema);
