import assert from 'node:assert/strict';
import { createConnection } from 'node:net';

async function request(payload) {
  const socket = createConnection({ host: 'clamav', port: 3310 });
  socket.setTimeout(15000, () => socket.destroy(new Error('ClamAV timeout')));
  socket.write(payload);
  const chunks = [];
  for await (const chunk of socket) chunks.push(chunk);
  return Buffer.concat(chunks).toString().replace(/\0$/, '');
}

async function scan(input) {
  const body = Buffer.from(input);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  return request(Buffer.concat([Buffer.from('zINSTREAM\0'), size, body, Buffer.alloc(4)]));
}

assert.equal(await request('zPING\0'), 'PONG');
assert.equal(await scan('DealFlow harmless smoke test'), 'stream: OK');
// EICAR is a standardized, harmless antivirus test pattern.
const eicar = 'X5O!P%@AP[4' + String.fromCharCode(92) + 'PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
assert.match(await scan(eicar), /^stream: .*EICAR.* FOUND$/i);
