import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const { PGHOST, PGDATABASE, RECOVERY_ENVIRONMENT } = process.env;
if (!PGHOST || !PGDATABASE || !RECOVERY_ENVIRONMENT) {
  console.error('Set PGHOST, PGDATABASE and RECOVERY_ENVIRONMENT explicitly.');
  process.exit(1);
}
const root = new URL('../../drizzle/', import.meta.url);
const { entries } = JSON.parse(
  readFileSync(new URL('meta/_journal.json', root), 'utf8')
);
const expected = entries.map(({ tag, when }) =>
  [
    String(when),
    createHash('sha256')
      .update(readFileSync(new URL(tag + '.sql', root)))
      .digest('hex'),
  ].join('|')
);
const actual = spawnSync(
  'psql',
  [
    '-X',
    '-At',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    'SELECT created_at, hash FROM drizzle.__drizzle_migrations ORDER BY created_at',
  ],
  { encoding: 'utf8' }
);
if (actual.status !== 0) {
  console.error('Could not query the migration ledger.');
  process.exit(1);
}
const applied = actual.stdout.trim().split('\n').filter(Boolean);
const mismatch = applied.findIndex((row, index) => row !== expected[index]);
if (mismatch >= 0 || applied.length !== expected.length) {
  console.error(
    `Migration ledger mismatch or incomplete: ${applied.length}/${expected.length}, first differing row ${mismatch < 0 ? 'none' : mismatch + 1}.`
  );
  process.exit(1);
}
console.log(`Migration ledger verified for ${applied.length} migrations.`);
