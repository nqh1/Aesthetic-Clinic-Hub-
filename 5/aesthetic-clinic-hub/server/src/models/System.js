import mongoose from 'mongoose';
import { Schema } from './helpers.js';

/**
 * Applied data migrations (scripts/migrations/*.js). One document per
 * migration name, so `npm run db:migrate` runs each migration once and is
 * safe to repeat.
 */
const migrationSchema = new Schema(
  {
    _id: { type: String, required: true, maxlength: 120 },
    description: { type: String, maxlength: 300, default: '' },
    appliedAt: { type: Date, required: true },
    durationMs: { type: Number, min: 0, default: 0 },
    result: { type: Schema.Types.Mixed, default: null },
  },
  { versionKey: false },
);

export const Migration = mongoose.models.Migration ?? mongoose.model('Migration', migrationSchema);
