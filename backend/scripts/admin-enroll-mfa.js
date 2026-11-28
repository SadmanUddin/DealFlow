import 'dotenv/config';
import { createInterface } from 'node:readline/promises';
import {
  beginAdminMfa,
  activateAdminMfa,
} from '#services/admin-mfa.service.js';

const id = Number(process.env.ADMIN_ENROLL_USER_ID);
const password = process.env.ADMIN_ENROLL_PASSWORD;
const confirmed =
  process.env.ADMIN_ENROLL_CONFIRM === 'I_VERIFIED_TARGET_AND_ADMIN';
if (
  !Number.isSafeInteger(id) ||
  id < 1 ||
  !password ||
  !confirmed ||
  !process.stdin.isTTY ||
  !process.stdout.isTTY
) {
  console.error(
    'Use an isolated terminal with ADMIN_ENROLL_USER_ID, ADMIN_ENROLL_PASSWORD and ADMIN_ENROLL_CONFIRM=I_VERIFIED_TARGET_AND_ADMIN.'
  );
  process.exit(1);
}
const terminal = createInterface({
  input: process.stdin,
  output: process.stdout,
});
try {
  const { secret } = await beginAdminMfa(id, password, { operator: true });
  console.log(
    'Transfer this setup key directly to the verified administrator:',
    secret
  );
  const code = (await terminal.question('Fresh authenticator code: ')).trim();
  const { recoveryCodes } = await activateAdminMfa(id, password, code, {
    operator: true,
  });
  console.log(
    'Transfer these one-time recovery codes securely:',
    recoveryCodes.join(' ')
  );
} catch {
  console.error(
    'Administrator enrollment failed. Verify the target, password and authenticator.'
  );
  process.exitCode = 1;
} finally {
  terminal.close();
}
