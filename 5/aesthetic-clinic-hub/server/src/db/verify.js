import { auditReservations } from '../services/slotLock.js';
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
  return { ok: problems.length === 0, server: { ...server, latencyMs: ping }, collections, pendingMigrations: pending.map((item) => item.id), problems, warnings };
}
