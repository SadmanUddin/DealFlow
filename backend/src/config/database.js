import 'dotenv/config';
import { neon, neonConfig } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import { getEnvironment } from '#config/env.js';

const environment = getEnvironment();
const connectionString =
  environment.NODE_ENV === 'test'
    ? environment.TEST_DATABASE_URL
    : environment.DATABASE_URL;
neonConfig.fetchFunction = (input, options = {}) =>
  globalThis.fetch(input, {
    ...options,
    signal: globalThis.AbortSignal.any(
      [globalThis.AbortSignal.timeout(15_000), options.signal].filter(Boolean)
    ),
  });
const sql = neon(connectionString);
const db = drizzle(sql);
export { db, sql };

export const checkDatabase = () =>
  sql.query('SELECT 1', [], {
    fetchOptions: { signal: globalThis.AbortSignal.timeout(1500) },
  });
