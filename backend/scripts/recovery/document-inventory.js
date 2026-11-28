import { inArray } from 'drizzle-orm';
import { db } from '#config/database.js';
import { conversationDocuments } from '#models/conversation.model.js';
import { listDocumentJobFailures } from '#services/document-jobs.service.js';
import { listDocumentObjects } from '#services/document-storage.service.js';

if (!process.env.RECOVERY_ENVIRONMENT) {
  console.error(
    'Set RECOVERY_ENVIRONMENT explicitly for the selected bucket and database.'
  );
  process.exit(1);
}
try {
  const failures = await listDocumentJobFailures();
  console.log(JSON.stringify({ failures }));
  if (!process.argv.includes('--inventory')) process.exit(0);
  let cursor;
  let count = 0;
  let unmatched = 0;
  let physicallyPresentAfterDeletion = 0;
  const now = Date.now();
  for (let page = 0; page < 100; page += 1) {
    const batch = await listDocumentObjects(cursor);
    const keys = (batch.Contents ?? [])
      .filter(
        entry =>
          /^documents\/[0-9a-f-]{36}$/i.test(entry.Key ?? '') &&
          (entry.LastModified?.getTime() ?? now) < now - 86_400_000
      )
      .map(entry => entry.Key);
    if (keys.length) {
      const rows = await db
        .select({ status: conversationDocuments.status })
        .from(conversationDocuments)
        .where(inArray(conversationDocuments.storage_key, keys));
      count += keys.length;
      unmatched += keys.length - rows.length;
      physicallyPresentAfterDeletion += rows.filter(
        row => row.status === 'deleted' || row.status === 'deletion_failed'
      ).length;
    }
    cursor = batch.NextContinuationToken;
    if (!cursor) break;
  }
  console.log(
    JSON.stringify({
      agedDocumentObjects: count,
      unmatched,
      physicallyPresentAfterDeletion,
      truncated: Boolean(cursor),
    })
  );
} catch {
  console.error('Document reconciliation report failed.');
  process.exitCode = 1;
}
