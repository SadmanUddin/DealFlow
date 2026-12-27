import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import request from 'supertest';

export const currentMigrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL('../../../drizzle', import.meta.url)),
});

export async function assertCurrentTestSchema(sql) {
  assert.equal(process.env.NODE_ENV, 'test');
  const target = new URL(process.env.TEST_DATABASE_URL);
  assert.equal(
    target.hostname,
    'ep-super-king-b9pem88j-pooler.c-7.eu-central-1.aws.neon.tech'
  );
  assert.equal(decodeURIComponent(target.pathname.slice(1)), 'neondb');
  assert.equal(decodeURIComponent(target.username), 'neondb_owner');
  const [identity] = await sql`
    select current_database() as database_name, current_user as database_role,
      current_setting('neon.project_id', true) as project_id,
      current_setting('neon.endpoint_id', true) as endpoint_id,
      current_setting('neon.branch_id', true) as branch_id
  `;
  assert.deepEqual(
    identity,
    {
      database_name: 'neondb',
      database_role: 'neondb_owner',
      project_id: 'icy-cloud-01728765',
      endpoint_id: 'ep-super-king-b9pem88j',
      branch_id: 'br-soft-wave-b9n5qmny',
    },
    'Refusing integration writes outside the designated isolated Neon branch'
  );
  const migrations = await sql`
    select hash, created_at::text from drizzle.__drizzle_migrations order by created_at
  `;
  assert.equal(
    migrations.length,
    currentMigrations.length,
    'Apply current repository migrations to the isolated test branch'
  );
  for (const [index, migration] of migrations.entries()) {
    assert.equal(
      migration.hash,
      currentMigrations[index].hash,
      `Migration hash mismatch at ${index}`
    );
    assert.equal(
      Number(migration.created_at),
      currentMigrations[index].folderMillis
    );
  }
}

export async function verifyRegisteredTestUser(sql, app, email) {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.match(email, /^phase[24]-[a-f0-9-]{36}-[a-z-]+@integration\.test$/);
  const [user] = await sql`select id from public.users where email = ${email}`;
  assert.ok(user?.id, 'Expected the isolated registration fixture');
  const [event] = await sql`
    select payload from public.outbox_events
    where type = 'auth.email_verification' and payload->>'email' = ${email}
      and payload->>'userId' = ${String(user.id)}
    order by id desc limit 1
  `;
  assert.ok(
    event?.payload.encryptedToken,
    'Expected a queued verification email'
  );
  const { decryptVerificationToken } =
    await import('../../../src/services/auth.service.js');
  const result = await request(app)
    .post('/api/auth/verify-email')
    .send({ token: decryptVerificationToken(event.payload.encryptedToken) });
  assert.equal(result.status, 200);
  return user.id;
}
