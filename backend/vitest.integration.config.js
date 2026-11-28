import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/integration/*.neon.test.js'],
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      ADMIN_MFA_REQUIRED: 'false',
      JWT_SECRET: 'dealflow-integration-only-secret-never-use-outside-tests',
      ARCJET_KEY: 'ajkey_test_dummy_not_a_real_credential',
      DOCUMENT_STORAGE_DRIVER: 'mock',
      EMAIL_PROVIDER: 'mock',
    },
  },
});
