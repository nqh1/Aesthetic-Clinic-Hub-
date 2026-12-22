import { User } from '../models/index.js';
import { auditReservations } from '../services/slotLock.js';
import { hashAlgorithm } from '../utils/password.js';
import { pingDatabase } from './connection.js';
import { checkReferences } from './integrity.js';
import { pendingMigrations } from './migrations.js';
import { describeServer, inspectSchema } from './setup.js';

/**
 * Read-only database health report (`npm run db:verify`, also used by the
 * tests). Problems make the database "not ready"; warnings do not.
 */
export async function verifyDatabase() {
  const [server, ping, collections, pending] = await Promise.all([describeServer(), pingDatabase(), inspectSchema(), pendingMigrations()]);
  const problems = [];
  const warnings = [];
  collections.forEach((item) => {
    if (!item.exists) problems.push(`collection "${item.collection}" (${item.model}) does not exist`);
    item.missingIndexes.forEach((name) => problems.push(`${item.collection}: index ${name} is missing`));
    item.extraIndexes.forEach((name) => warnings.push(`${item.collection}: index ${name} is not declared by the model (kept; drop with npm run db:indexes -- --drop-extra)`));
  });
  pending.forEach((migration) => problems.push(`migration ${migration.id} has not been applied (run npm run db:setup)`));
  const ready = collections.every((item) => item.exists);
  const references = ready ? await checkReferences() : [];
  const reservations = ready ? await auditReservations() : [];
  problems.push(...references, ...reservations);
  const accounts = ready ? await auditAccounts() : null;
  if (accounts) {
    if (accounts.passwordHashes.unknown) problems.push(`${accounts.passwordHashes.unknown} account(s) have a password hash in an unknown format (they cannot sign in)`);
    if (accounts.passwordHashes.scrypt) warnings.push(`${accounts.passwordHashes.scrypt} account(s) still have a legacy scrypt password hash — each is replaced by Argon2id at its next sign-in (GP1 SEC-2)`);
    if (accounts.demo) warnings.push(`${accounts.demo} seeded demo account(s) with the shared demo password — a production server refuses to sign them in`);
  }
  return { ok: problems.length === 0, server: { ...server, latencyMs: ping }, collections, pendingMigrations: pending.map((item) => item.id), accounts, problems, warnings };
}

/** Password-hash families and demo accounts — counts only; no hash or account detail leaves this function. */
async function auditAccounts() {
  const passwordHashes = { argon2id: 0, scrypt: 0, unknown: 0 };
  let demo = 0;
  for await (const user of User.find().select('+passwordHash isDemo').lean().cursor()) {
    passwordHashes[hashAlgorithm(user.passwordHash)] += 1;
    if (user.isDemo) demo += 1;
  }
  return { passwordHashes, demo };
}
