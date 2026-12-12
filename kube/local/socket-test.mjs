import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';
import { createConnection } from 'node:net';

const testHost = 'dealflow-clamav';
await lookup(testHost);
const allowed = process.env.HOSTNAME.startsWith('dealflow-worker-');
const socket = createConnection({ host: testHost, port: 3310 });
socket.setTimeout(3000, () => socket.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
socket.on('connect', () => socket.write('zPING\0'));
const chunks = [];
try {
  for await (const chunk of socket) chunks.push(chunk);
} catch (error) {
  if (!allowed && error.code === 'ETIMEDOUT') process.exit(0);
  throw error;
}
assert(allowed, 'An API pod reached the isolated scanner');
assert.equal(Buffer.concat(chunks).toString().replace(/\0$/, ''), 'PONG');
