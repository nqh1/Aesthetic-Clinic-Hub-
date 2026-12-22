/** npm run db:migrate — applies pending data migrations (also part of db:setup). Each runs once. */
import { pendingMigrations, runMigrations } from '../src/db/migrations.js';
import { runDatabaseTask } from './lib/cli.js';

await runDatabaseTask('db:migrate', async ({ log }) => {
  if ((await pendingMigrations()).length === 0) {
    log('No pending migrations.');
    return true;
  }
  const applied = await runMigrations({ log });
  log(`Applied: ${applied.join(', ')}`);
  return true;
});
