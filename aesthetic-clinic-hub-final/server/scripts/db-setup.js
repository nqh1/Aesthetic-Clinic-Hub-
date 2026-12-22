/**
 * npm run db:setup — repeatable database initialisation (development or production):
 *   1. validate the environment, 2. connect, 3. create missing collections,
 *   4. create missing indexes (never drops), 5. apply pending migrations,
 *   6. verify collections, indexes, references and slot reservations.
 * Safe to re-run: it never deletes data. It does not load demo data (see npm run seed).
 */
import { runMigrations } from '../src/db/migrations.js';
import { ensureCollections, ensureIndexes } from '../src/db/setup.js';
import { verifyDatabase } from '../src/db/verify.js';
import { printReport, runDatabaseTask } from './lib/cli.js';

await runDatabaseTask('db:setup', async ({ log }) => {
  const created = await ensureCollections();
  log(created.length ? `Created collections: ${created.join(', ')}` : 'All collections already exist.');
  const indexes = await ensureIndexes();
  const failed = indexes.filter((item) => item.error);
  failed.forEach((item) => log(`✗ ${item.model}: could not create indexes — ${item.error}`));
  log(`Indexes ensured on ${indexes.length - failed.length}/${indexes.length} collections (${indexes.reduce((sum, item) => sum + (item.count ?? 0), 0)} in total).`);
  const applied = await runMigrations({ log });
  log(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'No pending migrations.');
  return printReport(await verifyDatabase(), log) && failed.length === 0;
});
