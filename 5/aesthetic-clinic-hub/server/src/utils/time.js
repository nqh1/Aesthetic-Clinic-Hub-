import { now as clockNow } from './clock.js';

/**
 * Riyadh calendar helpers. Clinics operate in Riyadh time (UTC+3, no daylight
 * saving); appointments are stored as UTC instants. Booking dates travel as
 * "YYYY-MM-DD" keys and times as "HH:mm" slots in Riyadh time — the same
 * conventions as the frontend (src/utils/date.js), so both agree on every
 * day boundary.
 */

export const RIYADH_OFFSET_MINUTES = 180;
const OFFSET_MS = RIYADH_OFFSET_MINUTES * 60_000;
const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const SLOT = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** True for a real calendar date in "YYYY-MM-DD" form (rejects 2026-02-30). */
export function isDateKey(value) {
  const match = typeof value === 'string' && DATE_KEY.exec(value);
  if (!match) return false;
  const [, y, m, d] = match.map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export const isSlot = (value) => typeof value === 'string' && SLOT.test(value);

/** Instant → Riyadh date key. */
export const toDateKey = (date) => new Date(date.getTime() + OFFSET_MS).toISOString().slice(0, 10);

/** Today's Riyadh date key. */
export const todayKey = (now = clockNow()) => toDateKey(now);

/** Minutes since Riyadh midnight for an instant. */
export function minutesOfDay(date = clockNow()) {
  const riyadh = new Date(date.getTime() + OFFSET_MS);
  return riyadh.getUTCHours() * 60 + riyadh.getUTCMinutes();
}

const parts = (key) => key.split('-').map(Number);

export function addDays(key, days) {
  const [y, m, d] = parts(key);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function dayOfWeek(key) {
  const [y, m, d] = parts(key);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function slotToMinutes(slot) {
  const [h, m] = slot.split(':').map(Number);
  return h * 60 + m;
}

export const minutesToSlot = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Riyadh date key + "HH:mm" → UTC instant. */
export function toScheduledAt(dateKey, slot) {
  const [y, m, d] = parts(dateKey);
  const [h, min] = slot.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, h, min) - OFFSET_MS);
}

/** UTC instant → { dateKey, slot } in Riyadh time. */
export function fromScheduledAt(date) {
  const [dateKey, time] = new Date(new Date(date).getTime() + OFFSET_MS).toISOString().split('T');
  return { dateKey, slot: time.slice(0, 5) };
}

/** Start (inclusive) and end (exclusive) instants of a Riyadh day. */
export function dayBounds(dateKey) {
  const start = toScheduledAt(dateKey, '00:00');
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

/**
 * Booking calendar month (Sunday-first, whole weeks), the same cells as the
 * frontend getMonthMatrix: [{ key, day, inMonth }]. `month` is 0-based.
 */
export function monthMatrix(year, month) {
  const first = new Date(Date.UTC(year, month, 1));
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cells = [];
  let cursor = new Date(Date.UTC(year, month, 1 - first.getUTCDay()));
  const last = Date.UTC(year, month, lastDay);
  while (cursor.getTime() <= last || cursor.getUTCDay() !== 0) {
    cells.push({ key: cursor.toISOString().slice(0, 10), day: cursor.getUTCDate(), inMonth: cursor.getUTCMonth() === month });
    cursor = new Date(cursor.getTime() + 86_400_000);
  }
  return cells;
}
