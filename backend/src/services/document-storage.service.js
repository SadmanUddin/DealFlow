import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getEnvironment } from '#config/env.js';
import logger from '#config/logger.js';
import { AppError } from '#utils/app-error.js';

let adapter;
const getAdapter = () => {
  if (adapter) return adapter;
  const env = getEnvironment();
  if (env.DOCUMENT_STORAGE_DRIVER === 'mock') {
    throw new AppError(
      503,
      'DOCUMENT_STORAGE_UNAVAILABLE',
      'Document storage is not configured'
    );
  }
  const client = new S3Client({
    region: env.R2_REGION,
    endpoint:
      env.R2_ENDPOINT ??
      `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    },
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 3000, requestTimeout: 15_000 },
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });
  const storageError = (cause, operation) => {
    const status = cause?.$metadata?.httpStatusCode;
    const error = new AppError(
      503,
      'DOCUMENT_STORAGE_UNAVAILABLE',
      'Document storage is temporarily unavailable'
    );
    error.permanent = [400, 401, 403, 405, 413].includes(status);
    logger.warn('Object storage operation failed', { operation, status });
    return error;
  };
  const send = (command, signal) =>
    client.send(command, {
      abortSignal: globalThis.AbortSignal.any(
        [signal, globalThis.AbortSignal.timeout(20_000)].filter(Boolean)
      ),
    });
  const bucket = { Bucket: env.R2_BUCKET_NAME };
  adapter = {
    async upload(key, body, contentType) {
      const abortController = new globalThis.AbortController();
      const timer = setTimeout(() => abortController.abort(), 90_000);
      timer.unref();
      try {
        await new Upload({
          client,
          abortController,
          params: { ...bucket, Key: key, Body: body, ContentType: contentType },
          queueSize: 1,
          partSize: 5 * 1024 * 1024,
          leavePartsOnError: false,
        }).done();
      } catch (error) {
        throw storageError(error, 'upload');
      } finally {
        clearTimeout(timer);
      }
    },
    async download(key, { signal } = {}) {
      try {
        return (
          await send(new GetObjectCommand({ ...bucket, Key: key }), signal)
        ).Body;
      } catch (error) {
        throw storageError(error, 'download');
      }
    },
    async remove(key, { signal } = {}) {
      try {
        await send(new DeleteObjectCommand({ ...bucket, Key: key }), signal);
      } catch (error) {
        if (
          error?.$metadata?.httpStatusCode === 404 &&
          error.name === 'NoSuchKey'
        )
          return;
        throw storageError(error, 'delete');
      }
    },
    async inventory(cursor) {
      try {
        return await send(
          new ListObjectsV2Command({
            ...bucket,
            Prefix: 'documents/',
            MaxKeys: 100,
            ContinuationToken: cursor,
          })
        );
      } catch (error) {
        throw storageError(error, 'inventory');
      }
    },
  };
  return adapter;
};

export const setDocumentStorageAdapter = value => {
  adapter = value;
};
export const uploadObject = (...args) => getAdapter().upload(...args);
export const downloadObject = (...args) => getAdapter().download(...args);
export const removeObject = (...args) => getAdapter().remove(...args);
export const listDocumentObjects = (...args) => getAdapter().inventory(...args);
