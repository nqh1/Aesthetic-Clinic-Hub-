import crypto, { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

/**
 * Password hashing (GP1 SEC-2: "one-way hashing of passwords using secure
 * algorithms (bcrypt/Argon2)"). New hashes use Argon2id from Node's built-in
 * crypto (Node.js 24.7+, no native add-on) with the RFC 9106 second
 * recommended profile: 64 MiB memory, 3 passes, 4 lanes. Hashes are stored in
 * the standard PHC string format, so other Argon2 libraries can verify them
 * and the parameters can be raised later:
 *   $argon2id$v=19$m=65536,t=3,p=4$<salt base64>$<hash base64>
 *
 * Accounts created before Phase 6 hold scrypt hashes
 * (scrypt$<N>$<r>$<p>$<salt>$<hash>). They still verify, and needsRehash()
 * tells the sign-in flow to replace them with Argon2id the next time the
 * password is entered (a hash cannot be converted without the password).
 */
if (typeof crypto.argon2 !== 'function') {
  throw new Error(`Node.js 24.7 or later is required: password hashing uses the built-in Argon2id (GP1 SEC-2). This is Node.js ${process.versions.node}.`);
}

const argon2Async = promisify(crypto.argon2);
const scryptAsync = promisify(scrypt);

const ARGON2 = { algorithm: 'argon2id', version: 19, memory: 64 * 1024, passes: 3, parallelism: 4, tagLength: 32 };
const SALT_BYTES = 16;
const PHC = /^\$argon2id\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;
/** Upper bounds when reading stored parameters, so a corrupted record cannot make one check allocate gigabytes. */
const LIMITS = { memory: 1024 * 1024, passes: 16, parallelism: 16, saltBytes: 64, tagBytes: 64 };

const b64 = (buffer) => buffer.toString('base64').replace(/=+$/, '');
const normalize = (password) => password.normalize('NFKC');

const argon2id = (password, salt, { memory, passes, parallelism, tagLength }) =>
  argon2Async('argon2id', { message: normalize(password), nonce: salt, memory, passes, parallelism, tagLength });

function parseArgon2(stored) {
  const match = PHC.exec(stored);
  if (!match) return null;
  const [, version, memory, passes, parallelism, saltText, hashText] = match;
  const params = { version: Number(version), memory: Number(memory), passes: Number(passes), parallelism: Number(parallelism) };
  const salt = Buffer.from(saltText, 'base64');
  const hash = Buffer.from(hashText, 'base64');
  if (params.version !== ARGON2.version || params.memory > LIMITS.memory || params.passes > LIMITS.passes || params.parallelism > LIMITS.parallelism) return null;
  if (salt.length < 8 || salt.length > LIMITS.saltBytes || hash.length < 16 || hash.length > LIMITS.tagBytes) return null;
  if (params.memory < 8 * params.parallelism || params.passes < 1 || params.parallelism < 1) return null;
  return { ...params, salt, hash };
}

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8) throw new Error('Password must be a string of at least 8 characters.');
  const salt = randomBytes(SALT_BYTES);
  const hash = await argon2id(password, salt, ARGON2);
  return `$argon2id$v=${ARGON2.version}$m=${ARGON2.memory},t=${ARGON2.passes},p=${ARGON2.parallelism}$${b64(salt)}$${b64(hash)}`;
}

/** Legacy (pre-Phase 6) scrypt hashes: scrypt$<N>$<r>$<p>$<salt base64url>$<hash base64url>. */
async function verifyScrypt(password, stored) {
  const [, N, r, p, saltText, keyText] = stored.split('$');
  if (!saltText || !keyText) return false;
  const params = { N: Number(N), r: Number(r), p: Number(p) };
  if (!Number.isInteger(params.N) || params.N > 2 ** 20 || params.r > 32 || params.p > 16) return false;
  const expected = Buffer.from(keyText, 'base64url');
  const actual = await scryptAsync(normalize(password), Buffer.from(saltText, 'base64url'), expected.length, { ...params, maxmem: 256 * params.N * params.r });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  if (stored.startsWith('scrypt$')) return verifyScrypt(password, stored);
  const parsed = parseArgon2(stored);
  if (!parsed) return false;
  const actual = await argon2id(password, parsed.salt, { ...parsed, tagLength: parsed.hash.length });
  return timingSafeEqual(actual, parsed.hash);
}

/** True when a stored hash is not Argon2id with the current parameters (legacy scrypt, or weaker settings). */
export function needsRehash(stored) {
  const parsed = typeof stored === 'string' ? parseArgon2(stored) : null;
  if (!parsed) return true;
  return parsed.memory < ARGON2.memory || parsed.passes < ARGON2.passes || parsed.parallelism !== ARGON2.parallelism || parsed.hash.length < ARGON2.tagLength;
}

/** The hash family, for the database report ("argon2id", "scrypt" or "unknown") — never the hash itself. */
export function hashAlgorithm(stored) {
  if (typeof stored !== 'string') return 'unknown';
  if (stored.startsWith('scrypt$')) return 'scrypt';
  return parseArgon2(stored) ? 'argon2id' : 'unknown';
}

/** A hash of a random password: lets sign-in spend the same time whether or not the account exists. */
let decoyHash;
export async function decoyPasswordCheck(password) {
  decoyHash ??= await hashPassword(randomBytes(24).toString('base64url'));
  await verifyPassword(password, decoyHash);
  return false;
}
