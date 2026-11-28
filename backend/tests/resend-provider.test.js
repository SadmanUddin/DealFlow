import { afterEach, expect, it, vi } from 'vitest';
import { sendResendEmail } from '#services/email/resend.provider.js';

const message = {
  to: 'fixture@example.test',
  subject: 'Synthetic notification',
  idempotencyKey: 'fixture:event:1',
};
const environment = {
  RESEND_API_KEY: 'fixture',
  EMAIL_FROM: 'noreply@example.test',
};

afterEach(() => vi.unstubAllGlobals());

it('preserves idempotency and the throttling delay for a retry', async () => {
  const fetch = vi.fn().mockResolvedValue(
    new globalThis.Response('{}', {
      status: 429,
      headers: { 'Retry-After': '20' },
    })
  );
  vi.stubGlobal('fetch', fetch);
  await expect(sendResendEmail(message, environment)).rejects.toMatchObject({
    permanent: false,
    retryAfterMs: 20_000,
  });
  expect(fetch.mock.calls[0][1]).toMatchObject({
    headers: { 'Idempotency-Key': message.idempotencyKey },
    signal: expect.anything(),
  });
});

it('classifies invalid credentials and refuses to acknowledge a malformed success', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new globalThis.Response('{}', { status: 401 }))
    .mockResolvedValueOnce(new globalThis.Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  await expect(sendResendEmail(message, environment)).rejects.toMatchObject({
    permanent: true,
  });
  await expect(sendResendEmail(message, environment)).rejects.toThrow(
    /no delivery identifier/
  );
});
