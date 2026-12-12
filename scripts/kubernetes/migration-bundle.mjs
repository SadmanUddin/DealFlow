import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const commit = process.argv[2];
assert.match(commit, /^[a-f0-9]{40}$/);
const fromCommit = path =>
  execFileSync('git', ['show', `${commit}:backend/drizzle/${path}`], {
    cwd: new URL('../../', import.meta.url),
  });
const { entries } = JSON.parse(fromCommit('meta/_journal.json'));
assert(entries.length > 0);
let previous = 0;
const migrations = entries.map(({ idx, tag, when }, index) => {
  assert.equal(idx, index);
  assert.match(tag, /^\d{4}_[a-z0-9_]+$/);
  assert(Number.isSafeInteger(when) && when > previous);
  previous = when;
  const bytes = fromCommit(`${tag}.sql`);
  const sql = bytes.toString('utf8');
  assert(!/^\s*\\/m.test(sql), 'Migration SQL contains a psql metacommand');
  return { when, hash: createHash('sha256').update(bytes).digest('hex'), sql };
});

const ledger = 'drizzle.__drizzle_migrations';
const expected = migrations.map(({ when, hash }, i) => `(${i + 1}, ${when}, '${hash}')`);
console.log(`BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '90s';
DO $lock$
BEGIN
  IF NOT pg_try_advisory_xact_lock(1145457734, 1) THEN
    RAISE EXCEPTION 'DealFlow schema migration is already running';
  END IF;
END
$lock$;
CREATE SCHEMA IF NOT EXISTS drizzle;
CREATE TABLE IF NOT EXISTS ${ledger} (
  id serial PRIMARY KEY, hash text NOT NULL, created_at bigint
);
CREATE TEMP TABLE dealflow_expected (position bigint, created_at bigint, hash text) ON COMMIT DROP;
INSERT INTO dealflow_expected VALUES ${expected.join(',\n')};
DO $ledger$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (SELECT row_number() OVER (ORDER BY created_at, id) AS position, created_at, hash FROM ${ledger}) actual
    LEFT JOIN dealflow_expected expected USING (position)
    WHERE actual.created_at IS DISTINCT FROM expected.created_at OR actual.hash IS DISTINCT FROM expected.hash
  ) THEN
    RAISE EXCEPTION 'Migration ledger differs from the verified release';
  END IF;
END
$ledger$;`);
for (const { when, hash, sql } of migrations) {
  console.log(`SELECT NOT EXISTS (SELECT 1 FROM ${ledger} WHERE created_at = ${when}) AS apply_migration
\\gset
\\if :apply_migration
${sql}
;
INSERT INTO ${ledger} (created_at, hash) VALUES (${when}, '${hash}');
\\endif`);
}
console.log('COMMIT;');
