import { ACTIVE_APPOINTMENT_STATUSES } from '../constants/domain.js';
import { Appointment, Migration } from '../models/index.js';
import { rebuildReservations } from '../services/slotLock.js';

/**
 * Data migrations, applied in order and recorded in the `migrations`
 * collection so each runs once. Every step is written to be safe to repeat
 * (it only fills what is missing). Add new steps at the end; never edit or
 * reorder applied ones.
 */
export const MIGRATIONS = [
  {
    id: '2026-10-001-appointment-booking-fields',
    description: 'Backfill the Phase 3 appointment fields (revision, source) and re-derive holdsSlot from status.',
    async up() {
      const revision = await Appointment.updateMany({ revision: { $exists: false } }, { $set: { revision: 0 } });
      const source = await Appointment.updateMany({ source: { $exists: false } }, { $set: { source: 'patient' } });
      const holding = await Appointment.updateMany({ status: { $in: ACTIVE_APPOINTMENT_STATUSES }, holdsSlot: { $ne: true } }, { $set: { holdsSlot: true } });
      const released = await Appointment.updateMany({ status: { $nin: ACTIVE_APPOINTMENT_STATUSES }, holdsSlot: { $ne: false } }, { $set: { holdsSlot: false } });
      return { revision: revision.modifiedCount, source: source.modifiedCount, holdsSlot: holding.modifiedCount + released.modifiedCount };
    },
  },
  {
    id: '2026-10-002-slot-reservations',
    description: 'Claim the time of every existing active appointment in the slot lock (overlap protection).',
    async up({ log }) {
      const { days, ranges, overlaps } = await rebuildReservations({ log });
      // Existing double bookings cannot both be claimed; db:verify keeps reporting them until one is resolved.
      overlaps.forEach((line) => log(`WARNING ${line}`));
      return { days, ranges, overlaps };
    },
  },
];

export async function pendingMigrations() {
  const applied = new Set((await Migration.find().select('_id').lean()).map((row) => row._id));
  return MIGRATIONS.filter((migration) => !applied.has(migration.id));
}

/** Runs pending migrations in order. Returns the ids applied. */
export async function runMigrations({ log = () => {} } = {}) {
  const applied = [];
  for (const migration of await pendingMigrations()) {
    const started = Date.now();
    log(`migrating ${migration.id} — ${migration.description}`);
    const result = await migration.up({ log });
    await Migration.create({ _id: migration.id, description: migration.description, appliedAt: new Date(), durationMs: Date.now() - started, result });
    applied.push(migration.id);
  }
  return applied;
}
