import { createServer } from 'node:http';
import { checkDatabase } from '/app/src/config/database.js';

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    stopping = true;
  });
}

createServer(async (request, response) => {
  if (request.url === '/health') {
    response.writeHead(200).end();
    return;
  }
  if (request.url !== '/ready' || stopping) {
    response.writeHead(503).end();
    return;
  }
  try {
    await checkDatabase();
    response.writeHead(stopping ? 503 : 200).end();
  } catch {
    response.writeHead(503).end();
  }
}).listen(3001, '127.0.0.1').unref();
