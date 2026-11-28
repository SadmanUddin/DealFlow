import { once } from 'node:events';
import { createServer } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { scanWithClamAv } from '#services/clamav.service.js';

afterEach(() => vi.unstubAllEnvs());

it.each([
  ['stream: OK\0', 'clean'],
  ['stream: blocked FOUND\0', 'infected'],
  ['stream: OK', null],
  ['stream: daemon failure ERROR\0', null],
])(
  'only accepts a complete scanner verdict for %j',
  async (reply, expected) => {
    const bytes = Buffer.from('synthetic test data');
    const command = Buffer.from('zINSTREAM\0');
    const received = [];
    const server = createServer(socket => {
      socket.on('data', chunk => {
        received.push(chunk);
        if (
          Buffer.concat(received).length >=
          command.length + 4 + bytes.length + 4
        ) {
          socket.end(reply);
        }
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    vi.stubEnv('CLAMAV_HOST', '127.0.0.1');
    vi.stubEnv('CLAMAV_PORT', String(server.address().port));
    try {
      const result = scanWithClamAv(bytes);
      if (expected) await expect(result).resolves.toBe(expected);
      else await expect(result).rejects.toThrow();
      const frame = Buffer.concat(received);
      expect(frame.subarray(0, command.length)).toEqual(command);
      expect(frame.readUInt32BE(command.length)).toBe(bytes.length);
      expect(frame.subarray(command.length + 4, -4)).toEqual(bytes);
      expect(frame.readUInt32BE(frame.length - 4)).toBe(0);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
);
