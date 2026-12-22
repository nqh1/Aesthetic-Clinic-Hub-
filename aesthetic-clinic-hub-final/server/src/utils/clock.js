/**
 * The server's notion of "now". Booking rules (lead time, past dates, visit-day
 * checks) all read it from here, so tests can pin the time across day and
 * lead-time boundaries without waiting for the wall clock.
 */
let fixedTime = null;

export const now = () => (fixedTime === null ? new Date() : new Date(fixedTime));

/** Tests only: pin the clock to a date (or pass null to follow the wall clock again). */
export function setNow(date) {
  fixedTime = date === null || date === undefined ? null : new Date(date).getTime();
}
