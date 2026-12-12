import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import pg from 'pg';

if (process.env.PGHOST !== 'dealflow-postgres' || process.env.PGDATABASE !== 'dealflow_kube_test') {
  throw new Error('The adapter requires the disposable in-cluster PostgreSQL');
}

const pool = new pg.Pool({ max: 12, connectionTimeoutMillis: 2500 });
pool.on('error', () => console.error('Fixture database connection closed'));
const objects = new Map();
let storedBytes = 0;
const maxBytes = 12 * 1024 * 1024;
const read = async request => {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Fixture body exceeded limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

const query = async (client, { query: text, params: values }) => {
  const result = await client.query({
    text, values, rowMode: 'array',
    types: { getTypeParser: () => value => value },
  });
  return {
    command: result.command, rowCount: result.rowCount, rows: result.rows,
    fields: result.fields.map(({ name, dataTypeID }) => ({ name, dataTypeID })),
  };
};

createServer(async (request, response) => {
  const { method, url } = request;
  if (method === 'GET' && url === '/health') return response.end('OK');
  if (method === 'POST' && url === '/sql') {
    response.setHeader('content-type', 'application/json');
    let client;
    try {
      const body = JSON.parse((await read(request)).toString());
      client = await pool.connect();
      if (!body.queries) return response.end(JSON.stringify(await query(client, body)));
      await client.query('BEGIN');
      const results = [];
      for (const statement of body.queries) results.push(await query(client, statement));
      await client.query('COMMIT');
      return response.end(JSON.stringify({ results }));
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      return response.writeHead(400).end(JSON.stringify({
        message: 'Fixture query failed', code: /^[A-Z0-9]{5}$/.test(error.code) ? error.code : 'XX000',
      }));
    } finally {
      client?.release();
    }
  }

  const key = new URL(url, 'http://fixture').pathname;
  if (!key.startsWith('/dealflow_isolated/documents/')) return response.writeHead(404).end();
  const old = objects.get(key);
  if (method === 'PUT') {
    try {
      const data = await read(request);
      if (storedBytes - (old?.data.length ?? 0) + data.length > 64 * 1024 * 1024) {
        return response.writeHead(507).end();
      }
      objects.set(key, { data, type: request.headers['content-type'] });
      storedBytes += data.length - (old?.data.length ?? 0);
      return response.writeHead(200, {
        etag: '"' + createHash('sha256').update(data).digest('hex') + '"',
      }).end();
    } catch {
      return response.writeHead(413).end();
    }
  }
  if (method === 'DELETE') {
    if (old) storedBytes -= old.data.length;
    objects.delete(key);
    return response.writeHead(204).end();
  }
  if (method === 'GET' && old) {
    return response.writeHead(200, {
      'content-type': old.type || 'application/octet-stream',
      'content-length': old.data.length,
    }).end(old.data);
  }
  return response.writeHead(404).end();
}).listen(8081);
