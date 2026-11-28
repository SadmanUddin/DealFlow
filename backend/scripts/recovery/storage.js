import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

const uuid =
  '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const keyPattern = new RegExp(`^documents/(${uuid})$`, 'i');
const archivePattern = new RegExp(`^${uuid}\\.age$`, 'i');
const [mode, target, output] = process.argv.slice(2);
const { AGE_RECIPIENT, AGE_IDENTITY_FILE, RECOVERY_ENVIRONMENT } = process.env;
class RecoveryInputError extends Error {}
const requireArgs = (condition, message) => {
  if (!condition) throw new RecoveryInputError(message);
};
const runAge = async (args, input, destination) => {
  const child = spawn('age', args, { stdio: ['pipe', 'pipe', 'ignore'] });
  const exit = once(child, 'close');
  try {
    const [, , [status]] = await Promise.all([
      pipeline(input, child.stdin),
      pipeline(child.stdout, destination),
      exit,
    ]);
    requireArgs(status === 0, 'Encryption or authentication failed.');
  } catch {
    child.kill();
    throw new Error('Encryption or authentication failed.');
  }
};
try {
  requireArgs(
    target && isAbsolute(target) && RECOVERY_ENVIRONMENT,
    'Set an explicit environment and absolute archive path.'
  );
  if (mode === 'backup') {
    requireArgs(AGE_RECIPIENT, 'Backup requires AGE_RECIPIENT.');
    const { downloadObject, listDocumentObjects } =
      await import('#services/document-storage.service.js');
    await mkdir(target, { mode: 0o700 });
    let cursor;
    const files = [];
    do {
      const batch = await listDocumentObjects(cursor);
      for (const entry of batch.Contents ?? []) {
        const match = keyPattern.exec(entry.Key ?? '');
        if (!match) continue;
        const filename = match[1] + '.age';
        const object = await downloadObject(entry.Key);
        await runAge(
          ['--encrypt', '-r', AGE_RECIPIENT],
          object,
          createWriteStream(join(target, filename), {
            flags: 'wx',
            mode: 0o600,
          })
        );
        files.push(filename);
      }
      cursor = batch.NextContinuationToken;
    } while (cursor);
    await writeFile(join(target, 'manifest.json'), JSON.stringify(files), {
      mode: 0o600,
      flag: 'wx',
    });
    console.log(
      `Completed encrypted private document archive with ${files.length} objects.`
    );
  } else if (mode === 'verify' || mode === 'restore') {
    if (mode === 'restore') {
      requireArgs(
        RECOVERY_ENVIRONMENT === 'isolated-recovery' &&
          output &&
          isAbsolute(output) &&
          resolve(output) !== resolve(target),
        'Restore requires a new absolute destination in an isolated recovery environment.'
      );
    }
    requireArgs(AGE_IDENTITY_FILE, 'Verification requires AGE_IDENTITY_FILE.');
    const { readFile } = await import('node:fs/promises');
    const { Writable } = await import('node:stream');
    const files = JSON.parse(
      await readFile(join(target, 'manifest.json'), 'utf8')
    );
    requireArgs(
      Array.isArray(files) &&
        files.every(
          file => typeof file === 'string' && archivePattern.test(file)
        ) &&
        new Set(files).size === files.length,
      'Invalid storage backup manifest.'
    );
    const entries = (await readdir(target, { withFileTypes: true })).filter(
      entry => entry.name !== 'manifest.json'
    );
    const expected = new Set(files);
    requireArgs(
      entries.length === files.length &&
        entries.every(entry => entry.isFile() && expected.has(entry.name)),
      'Missing or unexpected encrypted archive file.'
    );
    if (mode === 'restore') {
      await mkdir(output, { mode: 0o700 });
      await mkdir(join(output, 'documents'), { mode: 0o700 });
    }
    for (const file of files) {
      const destination =
        mode === 'restore'
          ? createWriteStream(join(output, 'documents', file.slice(0, -4)), {
              flags: 'wx',
              mode: 0o600,
            })
          : new Writable({
              write(_chunk, _encoding, callback) {
                callback();
              },
            });
      await runAge(
        ['--decrypt', '-i', AGE_IDENTITY_FILE],
        createReadStream(join(target, file)),
        destination
      );
    }
    console.log(
      `Authenticated ${files.length} encrypted objects${mode === 'restore' ? ' and restored them to the isolated directory' : ''}.`
    );
  } else {
    throw new Error('Expected backup, verify or restore.');
  }
} catch (error) {
  // Provider and filesystem errors can contain sensitive identifiers.
  console.error(
    error instanceof RecoveryInputError
      ? error.message
      : 'Storage recovery failed. Verify archive integrity, permissions and provider configuration.'
  );
  process.exitCode = 1;
}
