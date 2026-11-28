import 'dotenv/config';
import { isIP } from 'node:net';
import { z } from 'zod';

const postgresUrl = z
  .url()
  .refine(
    value => ['postgres:', 'postgresql:'].includes(new URL(value).protocol),
    'Database URLs must use a PostgreSQL protocol'
  );

const trustedProxyList = z
  .string()
  .default('')
  .superRefine((value, context) => {
    const entries = value
      .split(',')
      .map(entry => entry.trim())
      .filter(Boolean);
    for (const entry of entries) {
      const [address, prefix, extra] = entry.split('/');
      const version = isIP(address);
      const maxPrefix = version === 4 ? 32 : version === 6 ? 128 : 0;
      const validPrefix =
        prefix === undefined ||
        (/^\d+$/.test(prefix) && Number(prefix) <= maxPrefix);
      if (!version || !validPrefix || extra !== undefined) {
        context.addIssue({
          code: 'custom',
          message:
            'ARCJET_TRUSTED_PROXIES must contain comma-separated IP addresses or CIDR ranges',
        });
      }
    }
  });

const environmentSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    ADMIN_MFA_REQUIRED: z
      .enum(['true', 'false'])
      .default('false')
      .transform(value => value === 'true'),
    ADMIN_MFA_ENCRYPTION_KEY: z
      .string()
      .regex(/^[a-fA-F0-9]{64}$/)
      .optional(),
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: postgresUrl.optional(),
    TEST_DATABASE_URL: postgresUrl.optional(),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    LISTING_VIEW_TRACKING_SINCE: z.iso.datetime().optional(),
    ARCJET_KEY: z.string().min(1, 'ARCJET_KEY is required'),
    ARCJET_TRUSTED_PROXIES: trustedProxyList,
    CORS_ORIGINS: z
      .string()
      .default('http://localhost:5173')
      .refine(
        value =>
          value.split(',').every(origin => {
            try {
              const parsedOrigin = new URL(origin.trim());
              return (
                ['http:', 'https:'].includes(parsedOrigin.protocol) &&
                parsedOrigin.origin === origin.trim()
              );
            } catch {
              return false;
            }
          }),
        'CORS_ORIGINS must be a comma-separated list of origins'
      ),
    FRONTEND_URL: z
      .url()
      .refine(value => {
        const url = new URL(value);
        return (
          ['http:', 'https:'].includes(url.protocol) &&
          !url.username &&
          !url.password
        );
      }, 'FRONTEND_URL must use HTTP(S) without credentials')
      .optional(),
    CLAMAV_HOST: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9.:-]+$/)
      .optional(),
    CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
    CLAMAV_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(30_000)
      .default(15_000),
    DOCUMENT_STORAGE_DRIVER: z.enum(['r2', 'mock']).default('mock'),
    R2_ACCOUNT_ID: z.string().optional(),
    R2_ACCESS_KEY_ID: z.string().optional(),
    R2_SECRET_ACCESS_KEY: z.string().optional(),
    R2_BUCKET_NAME: z.string().optional(),
    R2_ENDPOINT: z.url().optional(),
    R2_REGION: z.string().default('auto'),
    DOCUMENT_MAX_SIZE_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .max(10485760)
      .default(10485760),
    EMAIL_PROVIDER: z.enum(['resend', 'mock']).default('resend'),
    RESEND_API_KEY: z.string().optional(),
    EMAIL_FROM: z.string().email().default('notifications@example.com'),
    OUTBOX_POLL_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(250)
      .max(60000)
      .default(2000),
    OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  })
  .superRefine((environment, context) => {
    if (
      environment.ADMIN_MFA_REQUIRED &&
      !environment.ADMIN_MFA_ENCRYPTION_KEY
    ) {
      context.addIssue({
        code: 'custom',
        path: ['ADMIN_MFA_ENCRYPTION_KEY'],
        message:
          'An encryption key is required when administrator MFA is enforced',
      });
    }
    if (environment.NODE_ENV === 'production') {
      for (const [key, configured] of [
        ['ADMIN_MFA_REQUIRED', environment.ADMIN_MFA_REQUIRED],
        ['CLAMAV_HOST', Boolean(environment.CLAMAV_HOST)],
        [
          'DOCUMENT_STORAGE_DRIVER',
          environment.DOCUMENT_STORAGE_DRIVER === 'r2',
        ],
        [
          'RESEND_API_KEY',
          environment.EMAIL_PROVIDER === 'resend' &&
            Boolean(environment.RESEND_API_KEY?.trim()),
        ],
      ]) {
        if (!configured) {
          context.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} must be configured for production`,
          });
        }
      }
      for (const [key, urls] of [
        ['CORS_ORIGINS', environment.CORS_ORIGINS.split(',')],
        [
          'R2_ENDPOINT',
          environment.R2_ENDPOINT ? [environment.R2_ENDPOINT] : [],
        ],
        [
          'FRONTEND_URL',
          environment.FRONTEND_URL ? [environment.FRONTEND_URL] : [],
        ],
      ]) {
        if (urls.some(url => !url.trim().startsWith('https://'))) {
          context.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} must use HTTPS in production`,
          });
        }
      }
    }
    if (environment.DOCUMENT_STORAGE_DRIVER === 'r2') {
      for (const key of [
        'R2_ACCOUNT_ID',
        'R2_ACCESS_KEY_ID',
        'R2_SECRET_ACCESS_KEY',
        'R2_BUCKET_NAME',
      ]) {
        if (!environment[key])
          context.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} is required when R2 storage is enabled`,
          });
      }
    }
    const key =
      environment.NODE_ENV === 'test' ? 'TEST_DATABASE_URL' : 'DATABASE_URL';
    if (!environment[key]) {
      context.addIssue({
        code: 'custom',
        path: [key],
        message: `${key} is required for ${environment.NODE_ENV} mode`,
      });
    }
  });

export const getEnvironment = () => environmentSchema.parse(process.env);
