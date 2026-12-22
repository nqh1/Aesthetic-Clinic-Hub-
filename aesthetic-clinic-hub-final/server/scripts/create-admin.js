/**
 * Creates the first platform administrator in a real (non-demo) database.
 *
 *   ADMIN_PASSWORD='<strong password>' npm run admin:create -- --name="Full Name" --email=admin@your-domain --confirm=<database>
 *
 * The password comes from the ADMIN_PASSWORD environment variable (not the command line, so it
 * stays out of shell history listings); it is never printed. --confirm must name the connected
 * database exactly. Refuses an e-mail that already exists. Works with NODE_ENV=production.
 */
import mongoose from 'mongoose';
import { createAdministrator } from '../src/db/admin.js';
import { runDatabaseTask } from './lib/cli.js';

const arg = (name) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);

await runDatabaseTask('admin:create', async ({ log }) => {
  const database = mongoose.connection.name;
  if (arg('confirm') !== database) {
    log(`Nothing was changed. To create an administrator in "${database}", add --confirm=${database}.`);
    return false;
  }
  const result = await createAdministrator({ name: arg('name'), email: arg('email'), password: process.env.ADMIN_PASSWORD });
  if (!result.created) {
    result.problems.forEach((problem) => log(`✗ ${problem}`));
    return false;
  }
  log(`Administrator created (${result.id}). Sign in at /login/provider → Administrator.`);
  return true;
});
process.exit(process.exitCode ?? 0);
