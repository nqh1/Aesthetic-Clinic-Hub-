import mongoose from 'mongoose';
import { Schema } from './helpers.js';

/**
 * Shared rate-limit counters (Phase 7), used when RATE_LIMIT_STORE=mongodb so
 * that several API instances count requests together. One document per
 * limiter, client and fixed window: `_id = "<prefix>:<client>:<window start>"`.
 * A TTL index removes a counter once its window has ended. No request data is
 * stored — only the client key (IP address) the limiter already uses.
 */
const counterSchema = new Schema(
  {
    _id: { type: String, required: true, maxlength: 200 },
    count: { type: Number, required: true, min: 0 },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false },
);

counterSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RateLimitCounter = mongoose.models.RateLimitCounter ?? mongoose.model('RateLimitCounter', counterSchema);
