/**
 * npm run db:verify — read-only report: connection, expected collections,
 * declared indexes (missing / unexpected), pending migrations, reference
 * integrity and slot-reservation consistency. Exit code 1 when anything is wrong.
 *
 *   npm run db:verify -- --repair-reservations
 *     rebuilds the slot lock from the active appointments (it is derived data),
 *     e.g. after a crash left an orphan reservation. Run while bookings are quiet.
 */
import { rebuildReservations } from '../src/services/slotLock.js';
import { verifyDatabase } from '../src/db/verify.js';
import { printReport, runDatabaseTask } from './lib/cli.js';

await runDatabaseTask('db:verify', async ({ log }) => {
  if (process.argv.includes('--repair-reservations')) {
    const { overlaps } = await rebuildReservations({ log });
    overlaps.forEach((line) => log(`WARNING ${line}`));
  }
  return printReport(await verifyDatabase(), log);
});
