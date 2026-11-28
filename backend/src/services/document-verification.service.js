import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { AppError } from '#utils/app-error.js';
import { downloadObject } from '#services/document-storage.service.js';

export async function readVerifiedDocument(row, signal) {
  const deadline = globalThis.AbortSignal.timeout(20_000);
  const requestSignal = signal
    ? globalThis.AbortSignal.any([signal, deadline])
    : deadline;
  const stream = await downloadObject(row.storage_key, {
    signal: requestSignal,
  });
  const chunks = [];
  let size = 0;
  const abort = () => stream.destroy(new Error('Document read interrupted'));
  requestSignal.addEventListener('abort', abort, { once: true });
  try {
    requestSignal.throwIfAborted();
    for await (const chunk of stream) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > row.size_bytes || size > 10_485_760) break;
      chunks.push(bytes);
    }
  } finally {
    requestSignal.removeEventListener('abort', abort);
    stream.destroy();
  }
  const bytes = Buffer.concat(chunks);
  if (
    size !== row.size_bytes ||
    createHash('sha256').update(bytes).digest('hex') !== row.sha256
  ) {
    const error = new AppError(
      503,
      'DOCUMENT_INTEGRITY_FAILED',
      'The document could not be verified'
    );
    error.permanent = true;
    throw error;
  }
  return bytes;
}

export async function openVerifiedDocument(row, reauthorize) {
  const bytes = await readVerifiedDocument(row);
  await reauthorize();
  return { row, stream: Readable.from([bytes]) };
}
