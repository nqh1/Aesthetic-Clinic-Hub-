/**
 * Shared bootstrap for the database scripts: validates the environment with
 * the same rules as the server (src/config/env.js), connects, runs the task,
 * disconnects, and sets a non-zero exit code on any failure.
 */
import { ConfigError, loadConfig, redactMongoUri } from '../../src/config/env.js';
import { connectDatabase, disconnectDatabase } from '../../src/db/connection.js';

export async function runDatabaseTask(name, task, { refuseProduction = false } = {}) {
  const log = (line) => console.log(`[${name}] ${line}`);
  let config;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(`[${name}] Invalid configuration:\n  • ${error.problems.join('\n  • ')}\n\nCopy server/.env.example to server/.env and fill in the values (see server/README.md).`);
    process.exit(1);
  }
  if (refuseProduction && config.isProduction) {
    console.error(`[${name}] Refusing to run with NODE_ENV=production.`);
    process.exit(1);
  }
  try {
    await connectDatabase(config.mongo, { autoIndex: false });
    log(`Connected to ${redactMongoUri(config.mongo.uri)}`);
    const ok = await task({ config, log });
    if (ok === false) process.exitCode = 1;
  } catch (error) {
    console.error(`[${name}] Failed: ${error.message}`);
    if (error.errors) Object.entries(error.errors).forEach(([field, issue]) => console.error(`  ${field}: ${issue.message ?? issue}`));
    if (error.writeErrors) error.writeErrors.slice(0, 5).forEach((item) => console.error('  ', item.errmsg ?? item.err?.errmsg));
    process.exitCode = 1;
  } finally {
    await disconnectDatabase();
  }
}

/** Prints a verifyDatabase() report. Returns true when there are no problems. */
export function printReport(report, log) {
  log(`MongoDB ${report.server.version} (${report.server.topology}), database "${report.server.database}", ping ${report.server.latencyMs} ms`);
  report.collections.forEach((item) => {
    const state = item.exists ? `${String(item.documents).padStart(5)} docs, ${String(item.indexes).padStart(2)} indexes` : 'MISSING';
    const notes = [item.missingIndexes.length && `${item.missingIndexes.length} missing index(es)`, item.extraIndexes.length && `${item.extraIndexes.length} extra index(es)`].filter(Boolean).join(', ');
    log(`  ${item.collection.padEnd(17)} ${state}${notes ? ` — ${notes}` : ''}`);
  });
  if (report.accounts) {
    const { passwordHashes, demo } = report.accounts;
    log(`  accounts: ${passwordHashes.argon2id} Argon2id, ${passwordHashes.scrypt} legacy scrypt, ${passwordHashes.unknown} unknown password hash(es); ${demo} demo account(s)`);
  }
  report.warnings.forEach((line) => log(`WARNING ${line}`));
  if (report.problems.length) {
    log(`${report.problems.length} problem(s):`);
    report.problems.slice(0, 50).forEach((line) => log(`  ✗ ${line}`));
    if (report.problems.length > 50) log(`  … and ${report.problems.length - 50} more`);
  } else {
    log('✓ Collections, indexes, migrations, references and slot reservations are consistent.');
  }
  return report.ok;
}
