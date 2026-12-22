/**
 * npm run db:indexes — creates every index the models declare (existing
 * indexes are kept). Indexes the models no longer declare are only reported;
 * pass --drop-extra to remove them deliberately:
 *   npm run db:indexes -- --drop-extra
 */
import { ensureIndexes } from '../src/db/setup.js';
import { runDatabaseTask } from './lib/cli.js';

await runDatabaseTask('db:indexes', async ({ log }) => {
  const dropExtra = process.argv.includes('--drop-extra');
  const report = await ensureIndexes({ dropExtra });
  report.forEach((item) => {
    if (item.error) return log(`✗ ${item.model.padEnd(15)} ${item.error}`);
    const notes = [item.extra.length && `not declared (kept): ${item.extra.join(', ')}`, item.dropped.length && `dropped: ${item.dropped.join(', ')}`].filter(Boolean).join('; ');
    return log(`${item.model.padEnd(15)} ${String(item.count).padStart(2)} index(es)${notes ? ` — ${notes}` : ''}`);
  });
  return report.every((item) => !item.error);
});
