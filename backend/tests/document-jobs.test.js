import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

let engine;
let database;
const scan = vi.hoisted(() => vi.fn());
vi.mock('#config/database.js', () => ({
  get db() {
    return database;
  },
}));
vi.mock('#services/clamav.service.js', () => ({ scanWithClamAv: scan }));

const { claimOutboxBatch, processClaimedEvent } =
  await import('#services/outbox.service.js');
const { setDocumentStorageAdapter } =
  await import('#services/document-storage.service.js');
const { readVerifiedDocument } =
  await import('#services/document-verification.service.js');

const pdf = Buffer.from('%PDF-1.7\nsynthetic test document');
const fingerprint = createHash('sha256').update(pdf).digest('hex');
const objects = new Map();
const remove = vi.fn();
const find = async (statement, args = []) =>
  (await engine.query(statement, args)).rows[0];
const document = id =>
  find('SELECT * FROM conversation_documents WHERE id = $1', [id]);
const job = (type, id) =>
  find('SELECT * FROM outbox_events WHERE event_key = $1', [`${type}:${id}`]);
const run = async event => {
  const [claim] = await claimOutboxBatch(1, { eventId: event.id });
  if (!claim) throw new Error('No test job claimed');
  await processClaimedEvent(claim);
};

async function insertDocument(bytes = pdf) {
  const key = `documents/${randomUUID()}`;
  objects.set(key, bytes);
  return find(
    `
    INSERT INTO conversation_documents(conversation_id, uploaded_by, storage_key, original_filename, mime_type, size_bytes, sha256)
    VALUES (1, 1, $1, 'fixture.pdf', 'application/pdf', $2, $3) RETURNING *
  `,
    [key, pdf.length, fingerprint]
  );
}

beforeAll(async () => {
  engine = new PGlite({ extensions: { pg_trgm } });
  database = drizzle(engine);
  const root = new URL('../drizzle/', import.meta.url);
  const journal = JSON.parse(
    readFileSync(new URL('meta/_journal.json', root), 'utf8')
  );
  for (const { idx, tag } of journal.entries) {
    if (idx === 26) {
      await engine.exec(`
        INSERT INTO users(id,name,email,password,role) VALUES
          (1,'Buyer','jobs-buyer@example.test','fixture','buyer'),
          (2,'Seller','jobs-seller@example.test','fixture','seller');
        INSERT INTO business_listings(id,seller_id,title,description,status)
          VALUES (1,2,'Fixture business','Isolated test fixture','published');
        INSERT INTO conversations(id,listing_id,buyer_id,seller_id) VALUES (1,1,1,2);
        INSERT INTO conversation_documents(conversation_id,uploaded_by,storage_key,original_filename,mime_type,size_bytes,sha256,status)
          VALUES (1,1,'documents/00000000-0000-4000-8000-000000000001','legacy.pdf','application/pdf',1,repeat('a',64),'available');
      `);
    }
    await engine.exec(readFileSync(new URL(tag + '.sql', root), 'utf8'));
  }
}, 30_000);

afterAll(async () => {
  await engine?.close();
});
beforeEach(() => {
  scan.mockReset().mockResolvedValue('clean');
  remove.mockReset().mockImplementation(async key => {
    objects.delete(key);
  });
  setDocumentStorageAdapter({
    download: async key => Readable.from([objects.get(key)]),
    remove,
  });
});

it('readmits legacy files only after rescanning and queues one job per document', async () => {
  const legacy = await document(1);
  expect(legacy).toMatchObject({ status: 'pending', scanned_at: null });
  expect(await job('document.scan', legacy.id)).toBeDefined();
  const row = await insertDocument();
  await engine.query(
    "UPDATE conversation_documents SET status = 'pending' WHERE id = $1",
    [row.id]
  );
  await run(await job('document.scan', row.id));
  expect(scan).toHaveBeenCalledWith(pdf, expect.anything());
  const clean = await document(row.id);
  expect(clean.status).toBe('available');
  expect(clean.scanned_at).toBeInstanceOf(Date);
  objects.set(row.storage_key, Buffer.alloc(pdf.length));
  await expect(readVerifiedDocument(clean)).rejects.toMatchObject({
    code: 'DOCUMENT_INTEGRITY_FAILED',
  });
});

it('rejects malware and records checksum failures without calling the scanner', async () => {
  scan.mockResolvedValueOnce('infected');
  const malware = await insertDocument();
  await run(await job('document.scan', malware.id));
  expect((await document(malware.id)).status).toBe('rejected');
  const replaced = await insertDocument(Buffer.alloc(pdf.length));
  const event = await job('document.scan', replaced.id);
  await run(event);
  expect(scan).toHaveBeenCalledTimes(1);
  expect((await document(replaced.id)).status).toBe('scan_failed');
  expect((await job('document.scan', replaced.id)).status).toBe('dead');
});

it('never releases a document revoked while scanning and retries storage failures', async () => {
  const row = await insertDocument();
  scan.mockImplementationOnce(async () => {
    await engine.query(
      "UPDATE conversation_documents SET status = 'deletion_pending', deleted_at = now() WHERE id = $1",
      [row.id]
    );
    return 'clean';
  });
  await run(await job('document.scan', row.id));
  expect((await document(row.id)).status).toBe('deletion_pending');
  const deletion = await job('document.delete', row.id);
  remove.mockRejectedValueOnce(new Error('unavailable'));
  await run(deletion);
  expect((await job('document.delete', row.id)).status).toBe('pending');
  expect(objects.has(row.storage_key)).toBe(true);
  await engine.query(
    'UPDATE outbox_events SET available_at = now() WHERE id = $1',
    [deletion.id]
  );
  await run(deletion);
  expect((await document(row.id)).status).toBe('deleted');
  expect(objects.has(row.storage_key)).toBe(false);
});

it('cleans an old reserved orphan while preserving objects with a database owner', async () => {
  const owned = await insertDocument();
  const orphan = `documents/${randomUUID()}`;
  objects.set(orphan, pdf);
  for (const key of [owned.storage_key, orphan]) {
    const event = await find(
      `
      INSERT INTO outbox_events(event_key, type, payload) VALUES ($1,'document.orphan',jsonb_build_object('storageKey',$2::text))
      RETURNING id
    `,
      [`document.orphan:${key}`, key]
    );
    await run(event);
  }
  expect(objects.has(owned.storage_key)).toBe(true);
  expect(objects.has(orphan)).toBe(false);
});

it('records terminal scan outages, expired leases, and deletion failures', async () => {
  const outage = await insertDocument();
  const outageJob = await job('document.scan', outage.id);
  await engine.query('UPDATE outbox_events SET attempts = 7 WHERE id = $1', [
    outageJob.id,
  ]);
  scan.mockRejectedValueOnce(new Error('scanner unavailable'));
  await run(outageJob);
  expect((await document(outage.id)).status).toBe('scan_failed');

  const stale = await insertDocument();
  const staleJob = await job('document.scan', stale.id);
  await engine.query(
    "UPDATE outbox_events SET status = 'processing', locked_at = now() - interval '61 seconds', attempts = 8 WHERE id = $1",
    [staleJob.id]
  );
  expect(await claimOutboxBatch(1, { eventId: staleJob.id })).toEqual([]);
  expect((await document(stale.id)).status).toBe('scan_failed');

  await engine.query(
    "UPDATE conversation_documents SET status = 'deletion_pending', deleted_at = now() WHERE id = $1",
    [stale.id]
  );
  const deletion = await job('document.delete', stale.id);
  remove.mockRejectedValueOnce(
    Object.assign(new Error('storage permission denied'), { permanent: true })
  );
  await run(deletion);
  expect((await document(stale.id)).status).toBe('deletion_failed');
  const { listDocumentJobFailures } =
    await import('#services/document-jobs.service.js');
  const failures = await listDocumentJobFailures();
  expect(failures).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        eventId: deletion.id,
        type: 'document.delete',
      }),
    ])
  );
  expect(JSON.stringify(failures)).not.toContain(stale.storage_key);
});
