import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '#config/database.js';
import logger from '#config/logger.js';
import { outboxEvents } from '#models/phase6.model.js';
import { conversationDocuments } from '#models/conversation.model.js';
import { scanWithClamAv } from '#services/clamav.service.js';
import { readVerifiedDocument } from '#services/document-verification.service.js';
import { removeObject } from '#services/document-storage.service.js';

export async function processDocumentJob(event, assertLease) {
  const { documentId, storageKey } = event.payload ?? {};
  const orphan = event.type === 'document.orphan';
  if (
    (!orphan && (!Number.isSafeInteger(documentId) || documentId < 1)) ||
    typeof storageKey !== 'string' ||
    !/^documents\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      storageKey
    )
  ) {
    throw Object.assign(new Error('Invalid document job payload'), {
      permanent: true,
    });
  }
  if (orphan) {
    const [owner] = await db
      .select({ id: conversationDocuments.id })
      .from(conversationDocuments)
      .where(eq(conversationDocuments.storage_key, storageKey))
      .limit(1);
    if (!owner) {
      await assertLease();
      await removeObject(storageKey, { signal: event.signal });
    }
    return;
  }
  const identity = and(
    eq(conversationDocuments.id, documentId),
    eq(conversationDocuments.storage_key, storageKey)
  );
  const lease = sql`EXISTS (
    SELECT 1 FROM outbox_events
    WHERE id = ${event.id} AND status = 'processing'
      AND lock_token = ${event.lockToken}
      AND locked_at > now() - interval '60 seconds'
  )`;
  if (event.type === 'document.delete') {
    const [owner] = await db
      .select({
        id: conversationDocuments.id,
        status: conversationDocuments.status,
      })
      .from(conversationDocuments)
      .where(eq(conversationDocuments.storage_key, storageKey))
      .limit(1);
    if (
      owner &&
      (owner.id !== documentId || owner.status !== 'deletion_pending')
    )
      return;
    await assertLease();
    await removeObject(storageKey, { signal: event.signal });
    await assertLease();
    await db
      .update(conversationDocuments)
      .set({ status: 'deleted', updated_at: new Date() })
      .where(
        and(
          identity,
          lease,
          eq(conversationDocuments.status, 'deletion_pending')
        )
      );
    return;
  }

  const pending = and(identity, eq(conversationDocuments.status, 'pending'));
  const [row] = await db
    .select()
    .from(conversationDocuments)
    .where(pending)
    .limit(1);
  if (!row) return;
  const bytes = await readVerifiedDocument(row, event.signal);
  const verdict = await scanWithClamAv(bytes, event.signal);
  await assertLease();
  const [changed] = await db
    .update(conversationDocuments)
    .set({
      status: verdict === 'clean' ? 'available' : 'rejected',
      scanned_at: new Date(),
      updated_at: new Date(),
    })
    .where(and(pending, lease))
    .returning({ id: conversationDocuments.id });
  if (changed)
    logger.info('Document scan completed', {
      documentId,
      verdict,
      eventId: event.id,
    });
}

export const listDocumentJobFailures = () =>
  db
    .select({
      eventId: outboxEvents.id,
      type: outboxEvents.type,
      attempts: outboxEvents.attempts,
      documentId: sql`${outboxEvents.payload}->>'documentId'`,
      reason: outboxEvents.last_error,
    })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.status, 'dead'),
        inArray(outboxEvents.type, [
          'document.scan',
          'document.delete',
          'document.orphan',
        ])
      )
    )
    .orderBy(desc(outboxEvents.id))
    .limit(100);
