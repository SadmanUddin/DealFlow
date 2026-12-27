import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertCurrentTestSchema,
  currentMigrations,
} from './integration/helpers/current-schema.js';

const identity = {
  database_name: 'neondb',
  database_role: 'neondb_owner',
  project_id: 'icy-cloud-01728765',
  endpoint_id: 'ep-super-king-b9pem88j',
  branch_id: 'br-soft-wave-b9n5qmny',
};
const migrations = currentMigrations.map(row => ({
  hash: row.hash,
  created_at: String(row.folderMillis),
}));
afterEach(() => vi.unstubAllEnvs());
const testTarget = () =>
  vi.stubEnv(
    'TEST_DATABASE_URL',
    'postgresql://neondb_owner:unused@ep-super-king-b9pem88j-pooler.c-7.eu-central-1.aws.neon.tech/neondb'
  );

describe('Neon integration isolation guard', () => {
  it('refuses the application endpoint before opening a SQL connection', async () => {
    vi.stubEnv(
      'TEST_DATABASE_URL',
      'postgresql://neondb_owner:unused@ep-hidden-breeze-b99dwxd8-pooler.c-7.eu-central-1.aws.neon.tech/neondb'
    );
    const sql = vi.fn();
    await expect(assertCurrentTestSchema(sql)).rejects.toThrow();
    expect(sql).not.toHaveBeenCalled();
  });
  it('refuses a different branch even when the endpoint URL matches', async () => {
    testTarget();
    const sql = vi
      .fn()
      .mockResolvedValueOnce([
        { ...identity, branch_id: 'br-billowing-mode-b91fz5gt' },
      ]);
    await expect(assertCurrentTestSchema(sql)).rejects.toThrow(
      /isolated Neon branch/
    );
    expect(sql).toHaveBeenCalledTimes(1);
  });
  it('refuses missing migrations', async () => {
    testTarget();
    const sql = vi
      .fn()
      .mockResolvedValueOnce([identity])
      .mockResolvedValueOnce(migrations.slice(0, -1));
    await expect(assertCurrentTestSchema(sql)).rejects.toThrow(
      /repository migrations/
    );
  });
  it('refuses modified migration history', async () => {
    testTarget();
    const sql = vi
      .fn()
      .mockResolvedValueOnce([identity])
      .mockResolvedValueOnce(
        migrations.map((m, i) => (i === 0 ? { ...m, hash: 'changed' } : m))
      );
    await expect(assertCurrentTestSchema(sql)).rejects.toThrow(
      /Migration hash mismatch/
    );
  });
  it('accepts only the designated branch with the exact repository migration history', async () => {
    testTarget();
    const sql = vi
      .fn()
      .mockResolvedValueOnce([identity])
      .mockResolvedValueOnce(migrations);
    await expect(assertCurrentTestSchema(sql)).resolves.toBeUndefined();
  });
});
