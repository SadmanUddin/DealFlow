import { createServer } from 'node:http';

let workerQueries = 0;
createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.method === 'GET' && req.url === '/status') {
    res.end(JSON.stringify({ workerQueries }));
    return;
  }
  if (req.method === 'POST' && req.url === '/sql') {
    try {
      const { query } = JSON.parse(await req.toArray().then(chunks => Buffer.concat(chunks)));
      if (query === 'SELECT 1') {
        res.end(JSON.stringify({ fields: [{ name: '?column?', dataTypeID: 23 }], rows: [['1']] }));
        return;
      }
      if (/\bUPDATE outbox_events\b/i.test(query)) {
        workerQueries += 1;
        res.end('{"fields":[],"rows":[]}');
        return;
      }
    } catch {
      res.writeHead(400).end('{"message":"Invalid synthetic query"}');
      return;
    }
  }
  res.writeHead(404).end('{"message":"Unexpected synthetic request"}');
}).listen(8081);
