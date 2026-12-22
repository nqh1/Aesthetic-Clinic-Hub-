import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

/**
 * Password hashing with scrypt (Node's built-in crypto — no native add-on).
 * Parameters follow the OWASP Password Storage Cheat Sheet equivalent
 * N=2^15, r=8, p=3 (≈32 MiB per hash). The stored string records its
 * parameters, so they can be raised later and old hashes still verify:
 *   scrypt$<N>$<r>$<p>$<salt base64url>$<hash base64url>
 */
const scryptAsync = promisify(scrypt);
const PARAMS = { N: 2 ** 15, r: 8, p: 3 };
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const maxmem = (N, r) => 256 * N * r; // headroom above scrypt's 128·N·r requirement

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8) throw new Error('Password must be a string of at least 8 characters.');
  const salt = randomBytes(SALT_BYTES);
  const { N, r, p } = PARAMS;
  const key = await scryptAsync(password.normalize('NFKC'), salt, KEY_LENGTH, { N, r, p, maxmem: maxmem(N, r) });
  return ['scrypt', N, r, p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password, stored) {
  const [algorithm, N, r, p, saltText, keyText] = String(stored ?? '').split('$');
  if (algorithm !== 'scrypt' || !saltText || !keyText || typeof password !== 'string') return false;
  const expected = Buffer.from(keyText, 'base64url');
  const params = { N: Number(N), r: Number(r), p: Number(p) };
  const actual = await scryptAsync(password.normalize('NFKC'), Buffer.from(saltText, 'base64url'), expected.length, { ...params, maxmem: maxmem(params.N, params.r) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** A hash of a random password: lets sign-in spend the same time whether or not the account exists. */
let decoyHash;
export async function decoyPasswordCheck(password) {
  decoyHash ??= await hashPassword(randomBytes(24).toString('base64url'));
  await verifyPassword(password, decoyHash);
  return false;
}
