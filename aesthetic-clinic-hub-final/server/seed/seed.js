/**
 * Development seed CLI: loads the frontend's seed data, so the UI shows the
 * same content in mock mode and API mode.
 *
 *   npm run seed                                   upsert by id — repeatable, keeps data created in the app
 *   npm run seed -- --reset --confirm=<database>   empty the seeded collections first (development only;
 *                                                  the database name must be typed out, so a wrong
 *                                                  MONGODB_URI cannot be wiped by accident)
 *
 * It first runs the same initialisation as `npm run db:setup` (collections,
 * indexes, migrations) and finishes with the reference / slot-lock checks.
 * Refuses to run with NODE_ENV=production. Appointment and leave dates are
 * relative to the day you seed — re-run it to refresh "today".
 */
import mongoose from 'mongoose';
import { printReport, runDatabaseTask } from '../scripts/lib/cli.js';
import { verifyDatabase } from '../src/db/verify.js';
import { seedDatabase } from './seedDatabase.js';

const reset = process.argv.includes('--reset');
const confirmed = process.argv.find((arg) => arg.startsWith('--confirm='))?.slice('--confirm='.length);
if (!process.env.SEED_PASSWORD) console.warn('[seed] SEED_PASSWORD not set — new seeded accounts use the frontend demo password (development only).');

await runDatabaseTask(
  'seed',
  async ({ log }) => {
    const database = mongoose.connection.name;
    if (reset && confirmed !== database) {
      log(`--reset deletes every seeded collection in "${database}" (users, clinics, appointments, reviews…).`);
      log(`Nothing was changed. To proceed, run: npm run seed -- --reset --confirm=${database}`);
      return false;
    }
    const { problems } = await seedDatabase({ password: process.env.SEED_PASSWORD, log, reset });
    if (problems.length) {
      log(`${problems.length} problem(s) in the seeded data:`);
      problems.forEach((line) => log(`  ✗ ${line}`));
      return false;
    }
    return printReport(await verifyDatabase(), log);
  },
  { refuseProduction: true },
);
// The module-hooks worker (load-frontend-data.js) must not keep a finished CLI alive.
process.exit(process.exitCode ?? 0);
