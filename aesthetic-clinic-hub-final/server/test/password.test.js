import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { User } from '../src/models/index.js';
import { hashAlgorithm, hashPassword, needsRehash, verifyPassword } from '../src/utils/password.js';
import { signIn, startTestServer, TEST_PASSWORD } from './helpers.js';

/**
 * GP1 SEC-2 ("one-way hashing of passwords using secure algorithms
 * (bcrypt/Argon2)"): new hashes are Argon2id; accounts created before Phase 6
 * (scrypt) keep working and are upgraded at their next sign-in without ending
 * their sessions.
 */
let ctx;

/** A hash in the pre-Phase 6 format, exactly as the old utils/password.js wrote it. */
function legacyScryptHash(password) {
  const salt = randomBytes(16);
  const key = scryptSync(password.normalize('NFKC'), salt, 64, { N: 2 ** 15, r: 8, p: 3, maxmem: 256 * 2 ** 15 * 8 });
  return ['scrypt', 2 ** 15, 8, 3, salt.toString('base64url'), key.toString('base64url')].join('$');
}

before(async () => {
  ctx = await startTestServer();
});
after(() => ctx?.stop());

describe('password hashing (SEC-2)', () => {
  it('stores Argon2id in PHC format with a fresh salt per hash', async () => {
    const [a, b] = await Promise.all([hashPassword('Correct-horse-9'), hashPassword('Correct-horse-9')]);
    assert.match(a, /^\$argon2id\$v=19\$m=65536,t=3,p=4\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    assert.notEqual(a, b, 'same password, different salt → different hash');
    assert.equal(await verifyPassword('Correct-horse-9', a), true);
    assert.equal(await verifyPassword('correct-horse-9', a), false);
    assert.equal(needsRehash(a), false);
    assert.equal(hashAlgorithm(a), 'argon2id');
  });

  it('still verifies legacy scrypt hashes and marks them for upgrade', async () => {
    const legacy = legacyScryptHash('Old-format-pass-1');
    assert.equal(await verifyPassword('Old-format-pass-1', legacy), true);
    assert.equal(await verifyPassword('Wrong-pass-1', legacy), false);
    assert.equal(needsRehash(legacy), true);
    assert.equal(hashAlgorithm(legacy), 'scrypt');
  });

  it('rejects malformed, tampered or unreasonably expensive stored hashes without throwing', async () => {
    const good = await hashPassword('Correct-horse-9');
    const tampered = good.slice(0, -2) + (good.endsWith('AA') ? 'BB' : 'AA');
    for (const stored of [null, '', 'plain-text', '$argon2i$v=19$m=65536,t=3,p=4$abc$def', tampered, good.replace('m=65536', 'm=99999999'), good.replace('v=19', 'v=16')]) {
      assert.equal(await verifyPassword('Correct-horse-9', stored), false, String(stored).slice(0, 40));
    }
    assert.equal(hashAlgorithm('plain-text'), 'unknown');
    await assert.rejects(hashPassword('short'), /at least 8/);
  });

  it('replaces a legacy hash at sign-in and keeps existing sessions signed in', async () => {
    const before = await signIn(ctx.api, 'hessa.o@mail.sa');
    const { tokenVersion } = await User.findOne({ email: 'hessa.o@mail.sa' }).select('+tokenVersion').lean();
    await User.updateOne({ email: 'hessa.o@mail.sa' }, { $set: { passwordHash: legacyScryptHash(TEST_PASSWORD) } });

    await assert.rejects(signIn(ctx.api, 'hessa.o@mail.sa', { password: 'Wrong-pass-12' }), /401/);
    let stored = await User.findOne({ email: 'hessa.o@mail.sa' }).select('+passwordHash').lean();
    assert.equal(hashAlgorithm(stored.passwordHash), 'scrypt', 'a failed sign-in changes nothing');

    assert.ok(await signIn(ctx.api, 'hessa.o@mail.sa'), 'the legacy hash still signs in');
    stored = await User.findOne({ email: 'hessa.o@mail.sa' }).select('+passwordHash +tokenVersion').lean();
    assert.equal(hashAlgorithm(stored.passwordHash), 'argon2id', 'upgraded on sign-in');
    assert.equal(stored.tokenVersion, tokenVersion, 'the upgrade does not end sessions');
    assert.equal((await ctx.api('/api/auth/me', { cookie: before })).status, 200, 'a session from before the upgrade still works');
    assert.ok(await signIn(ctx.api, 'hessa.o@mail.sa'), 'and the password still works');
  });

  it('never stores a password in a recoverable form for new accounts', async () => {
    const result = await ctx.api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Argon Patient', email: 'argon.patient@example.sa', phone: '+966500009999', password: 'Fresh-account-7', district: 'olaya', preferences: {} },
    });
    assert.equal(result.status, 201, result.text);
    const stored = await User.findOne({ email: 'argon.patient@example.sa' }).select('+passwordHash isDemo').lean();
    assert.equal(hashAlgorithm(stored.passwordHash), 'argon2id');
    assert.ok(!stored.passwordHash.includes('Fresh-account-7'));
    assert.equal(stored.isDemo, false, 'self-registered accounts are never demo accounts');
  });
});
