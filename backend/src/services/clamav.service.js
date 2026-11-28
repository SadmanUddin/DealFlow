import { createConnection } from 'node:net';
import { getEnvironment } from '#config/env.js';

export const scanWithClamAv = (bytes, signal) => {
  const env = getEnvironment();
  return new Promise((resolve, reject) => {
    const socket = createConnection({
      host: env.CLAMAV_HOST ?? '127.0.0.1',
      port: env.CLAMAV_PORT,
      signal,
    });
    let reply = '';
    const timeout = setTimeout(() => {
      socket.destroy(new Error('Scanner request timed out'));
    }, env.CLAMAV_TIMEOUT_MS);
    socket.once('connect', () => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(bytes.length);
      socket.write('zINSTREAM\0');
      socket.write(length);
      socket.write(bytes);
      socket.write(Buffer.alloc(4));
    });
    socket.on('data', chunk => {
      reply += chunk.toString('utf8');
      if (reply.length > 1024) {
        socket.destroy(new Error('Invalid scanner response'));
        return;
      }
      const end = reply.indexOf('\0');
      if (end < 0) return;
      const response = reply.slice(0, end);
      if (response === 'stream: OK') resolve('clean');
      else if (/^stream: .+ FOUND$/.test(response)) resolve('infected');
      else reject(new Error('Scanner could not verify document'));
      socket.destroy();
    });
    socket.once('error', reject);
    socket.once('close', () => {
      clearTimeout(timeout);
      reject(new Error('Scanner closed without a verdict'));
    });
  });
};
