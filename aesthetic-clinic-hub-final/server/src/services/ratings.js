import { SUB_RATING_KEYS } from '../constants/domain.js';
import { Review } from '../models/index.js';

const round2 = (value) => (Number.isFinite(value) ? Math.round(value * 100) / 100 : 0);
const EMPTY = () => ({ rating: 0, reviewCount: 0, ratingBreakdown: Object.fromEntries(SUB_RATING_KEYS.map((key) => [key, 0])) });

/**
 * Rating, review count and quality breakdown from APPROVED reviews only —
 * the same derivation as the frontend mock (no stored, drifting totals).
 * `field` is 'clinicId' or 'doctorId'. Returns Map(id → stats).
 */
export async function ratingStatsBy(field, ids) {
  const stats = new Map(ids.map((id) => [id, EMPTY()]));
  if (!ids.length) return stats;
  const rows = await Review.aggregate([
    { $match: { status: 'approved', [field]: { $in: ids } } },
    {
      $group: {
        _id: `$${field}`,
        rating: { $avg: '$rating' },
        reviewCount: { $sum: 1 },
        ...Object.fromEntries(SUB_RATING_KEYS.map((key) => [key, { $avg: `$subRatings.${key}` }])),
      },
    },
  ]);
  rows.forEach((row) => {
    stats.set(row._id, {
      rating: round2(row.rating),
      reviewCount: row.reviewCount,
      ratingBreakdown: Object.fromEntries(SUB_RATING_KEYS.map((key) => [key, round2(row[key])])),
    });
  });
  return stats;
}
