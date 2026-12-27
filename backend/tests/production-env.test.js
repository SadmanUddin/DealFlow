import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getEnvironment } from '#config/env.js';

beforeEach(() => {
  vi.stubEnv('CLAMAV_HOST', 'scanner.test');
  vi.stubEnv('ADMIN_MFA_REQUIRED', 'true');
  vi.stubEnv('ADMIN_MFA_ENCRYPTION_KEY', '12'.repeat(32));
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('DATABASE_URL', 'postgresql://test:test@127.0.0.1:1/test');
  vi.stubEnv('CORS_ORIGINS', 'https://dealflow.example.test');
  vi.stubEnv('FRONTEND_URL', 'https://dealflow.example.test');
  vi.stubEnv('DOCUMENT_STORAGE_DRIVER', 'r2');
  vi.stubEnv('R2_ENDPOINT', 'https://storage.example.test');
  for (const key of [
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_BUCKET_NAME',
  ]) {
    vi.stubEnv(key, 'synthetic-test-value');
  }
  vi.stubEnv('EMAIL_PROVIDER', 'resend');
  vi.stubEnv('RESEND_API_KEY', 'synthetic-test-value');
});

afterEach(() => vi.unstubAllEnvs());

it('rejects insecure production browser and email-link origins', () => {
  vi.stubEnv('CORS_ORIGINS', 'http://localhost:5173');
  vi.stubEnv('FRONTEND_URL', 'http://localhost:5173');
  expect(() => getEnvironment()).toThrow(/HTTPS in production/);
  vi.stubEnv('CORS_ORIGINS', 'https://dealflow.example.test');
  vi.stubEnv('FRONTEND_URL', 'https://dealflow.example.test');
  expect(getEnvironment().NODE_ENV).toBe('production');
});

it('rejects an insecure production storage endpoint', () => {
  vi.stubEnv('R2_ENDPOINT', 'http://127.0.0.1:8089');
  expect(() => getEnvironment()).toThrow(
    'R2_ENDPOINT must use HTTPS in production'
  );
  vi.stubEnv('R2_ENDPOINT', 'https://storage.example.test');
  expect(getEnvironment().NODE_ENV).toBe('production');
});

it.each([
  ['DOCUMENT_STORAGE_DRIVER', 'mock', /DOCUMENT_STORAGE_DRIVER/],
  ['EMAIL_PROVIDER', 'mock', /RESEND_API_KEY/],
  ['RESEND_API_KEY', ' ', /RESEND_API_KEY/],
])(
  'rejects a non-functional production adapter configuration for %s',
  (key, value, issue) => {
    vi.stubEnv(key, value);
    expect(() => getEnvironment()).toThrow(issue);
  }
);
