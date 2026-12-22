import { Appointment, SlotReservation } from '../models/index.js';
import { slotTaken } from '../utils/ApiError.js';
import { now } from '../utils/clock.js';
import { toDateKey } from '../utils/time.js';

/**
 * Database-enforced protection against overlapping bookings.
 *
 * "Check availability, then insert" is not enough: two requests can both see
 * a free slot and both insert. Instead, every active appointment claims its
 * [start, end) range inside one SlotReservation document per doctor per day.
 * A claim is ONE atomic update:
 *
 *   updateOne({ _id: "<doctor>|<day>", intervals: { $not: { $elemMatch: <overlaps> } } },
 *             { $push: { intervals: <range> } }, { upsert: true })
 *
 * MongoDB applies a single-document update atomically, so of two overlapping
 * claims exactly one matches; the other either matches nothing (the upsert
 * then collides on _id → duplicate key) or loses the race to create the day
 * document (duplicate key → re-check). Either way it gets a 409, whatever
 * the start times or durations. This works on a standalone mongod, a replica
 * set and Atlas alike (no multi-document transactions).
 *
 * The appointment is written after its claim and the claim is released if
 * that write fails. A process crash between the two steps leaves an orphan
 * range; claims older than STALE_AFTER_MS whose appointment no longer holds
 * that time are pruned automatically, and `npm run db:verify` reports them.
 */

export const STALE_AFTER_MS = 60_000;

export const lockId = (doctorId, dateKey) => `${doctorId}|${dateKey}`;

const overlapsRange = (appointmentId, start, end) => ({ appointmentId: { $ne: appointmentId }, start: { $lt: end }, end: { $gt: start } });

/** Removes ranges whose appointment no longer holds that exact time (and that are old enough not to be in flight). */
async function pruneStale(doc, candidates) {
  const cutoff = now().getTime() - STALE_AFTER_MS;
  const old = candidates.filter((item) => new Date(item.reservedAt).getTime() < cutoff);
  if (old.length === 0) return false;
  const live = await Appointment.find({ _id: { $in: old.map((item) => item.appointmentId) }, holdsSlot: true }).select('scheduledAt doctorId').lean();
  const stillHeld = (item) => live.some((apt) => apt._id === item.appointmentId && apt.doctorId === doc.doctorId && apt.scheduledAt.getTime() === new Date(item.start).getTime());
  const stale = old.filter((item) => !stillHeld(item));
  for (const item of stale) {
    await SlotReservation.updateOne({ _id: doc._id }, { $pull: { intervals: { appointmentId: item.appointmentId, start: item.start, reservedAt: item.reservedAt } } });
  }
  return stale.length > 0;
}

/**
 * Claims [start, end) for `appointmentId` on the doctor's day.
 * Throws 409 when another appointment holds an overlapping range.
 * The appointment's own existing ranges are ignored, so it can move to a
 * time that overlaps its current one (rescheduling 10:00 → 10:15).
 */
export async function claim({ doctorId, appointmentId, start, end, message }) {
  const dateKey = toDateKey(start);
  const _id = lockId(doctorId, dateKey);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await SlotReservation.updateOne(
        { _id, intervals: { $not: { $elemMatch: overlapsRange(appointmentId, start, end) } } },
        { $push: { intervals: { appointmentId, start, end, reservedAt: now() } }, $setOnInsert: { doctorId, dateKey } },
        { upsert: true },
      );
      return { lockId: _id, start, end };
    } catch (error) {
      if (error?.code !== 11000) throw error;
      // The day document exists and holds an overlapping range, or it was created by a concurrent claim.
      const doc = await SlotReservation.findById(_id).lean();
      const clashes = (doc?.intervals ?? []).filter((item) => item.appointmentId !== appointmentId && item.start < end && item.end > start);
      if (clashes.length === 0) continue;
      if (await pruneStale(doc, clashes)) continue;
      throw slotTaken(message);
    }
  }
  throw slotTaken(message);
}

/** Releases the range an appointment holds from `start` (no-op when it was already released). */
export async function release({ doctorId, appointmentId, start }) {
  await SlotReservation.updateOne({ _id: lockId(doctorId, toDateKey(start)) }, { $pull: { intervals: { appointmentId, start } } });
}

/**
 * Rebuilds every day document from the active appointments (seed, migration
 * and repair). Returns the overlaps found — two active appointments of one
 * doctor whose times intersect — which a rebuild cannot claim for both.
 */
export async function rebuildReservations({ log = () => {} } = {}) {
  const active = await Appointment.find({ holdsSlot: true }).select('doctorId scheduledAt durationMinutes').sort({ scheduledAt: 1, _id: 1 }).lean();
  const byLock = new Map();
  const overlaps = [];
  for (const apt of active) {
    const start = apt.scheduledAt;
    const end = new Date(start.getTime() + apt.durationMinutes * 60_000);
    const id = lockId(apt.doctorId, toDateKey(start));
    const entry = byLock.get(id) ?? { _id: id, doctorId: apt.doctorId, dateKey: toDateKey(start), intervals: [] };
    const clash = entry.intervals.find((item) => item.start < end && item.end > start);
    if (clash) overlaps.push(`${apt._id} overlaps ${clash.appointmentId} (doctor ${apt.doctorId})`);
    else entry.intervals.push({ appointmentId: apt._id, start, end, reservedAt: now() });
    byLock.set(id, entry);
  }
  await SlotReservation.deleteMany({});
  if (byLock.size) await SlotReservation.insertMany([...byLock.values()], { ordered: true });
  log(`SlotReservation  ${String(byLock.size).padStart(3)} doctor-days, ${active.length - overlaps.length} held ranges`);
  return { days: byLock.size, ranges: active.length - overlaps.length, overlaps };
}

/**
 * Consistency report for db:verify: every active appointment holds exactly
 * its range, no range belongs to a released appointment, and no two active
 * appointments of a doctor overlap.
 */
export async function auditReservations() {
  const [active, docs] = await Promise.all([
    Appointment.find({ holdsSlot: true }).select('doctorId scheduledAt durationMinutes').lean(),
    SlotReservation.find().lean(),
  ]);
  const problems = [];
  const held = new Map();
  docs.forEach((doc) => doc.intervals.forEach((item) => held.set(`${doc.doctorId}|${item.appointmentId}|${item.start.getTime()}`, item)));
  for (const apt of active) {
    const key = `${apt.doctorId}|${apt._id}|${apt.scheduledAt.getTime()}`;
    if (!held.has(key)) problems.push(`active appointment ${apt._id} has no slot reservation`);
    held.delete(key);
  }
  held.forEach((item) => problems.push(`orphan reservation for ${item.appointmentId} at ${item.start.toISOString()}`));
  const byDoctor = new Map();
  active.forEach((apt) => byDoctor.set(apt.doctorId, [...(byDoctor.get(apt.doctorId) ?? []), apt]));
  byDoctor.forEach((list) => {
    list.sort((a, b) => a.scheduledAt - b.scheduledAt);
    for (let i = 1; i < list.length; i += 1) {
      const prevEnd = list[i - 1].scheduledAt.getTime() + list[i - 1].durationMinutes * 60_000;
      if (list[i].scheduledAt.getTime() < prevEnd) problems.push(`appointments ${list[i - 1]._id} and ${list[i]._id} overlap`);
    }
  });
  return problems;
}
