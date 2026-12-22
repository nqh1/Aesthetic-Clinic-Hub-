/** Escapes user text for use inside a RegExp (search boxes must never inject patterns). */
export const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Saudi mobile in any common format → E.164 (+9665XXXXXXXX), or null when it is not a Saudi mobile. */
export function toSaudiE164(value = '') {
  const digits = String(value).replace(/[\s-]/g, '').replace(/^(\+?966|0)/, '');
  return /^5\d{8}$/.test(digits) ? `+966${digits}` : null;
}
