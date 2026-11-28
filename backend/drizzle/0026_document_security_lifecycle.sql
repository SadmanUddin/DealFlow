ALTER TABLE "conversation_documents" DROP CONSTRAINT "conversation_documents_status_valid";--> statement-breakpoint
ALTER TABLE "conversation_documents" ADD COLUMN "scanned_at" timestamp with time zone;--> statement-breakpoint
UPDATE conversation_documents SET status = 'pending', updated_at = now() WHERE status = 'available';--> statement-breakpoint
ALTER TABLE "conversation_documents" ADD CONSTRAINT "conversation_documents_available_scanned" CHECK ("conversation_documents"."status" <> 'available' OR "conversation_documents"."scanned_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "conversation_documents" ADD CONSTRAINT "conversation_documents_status_valid" CHECK ("conversation_documents"."status" IN ('pending', 'available', 'rejected', 'scan_failed', 'deletion_pending', 'deletion_failed', 'deleted'));--> statement-breakpoint
CREATE FUNCTION enqueue_document_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  job_type text;
  document_id integer;
  object_key text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'deleted' THEN RETURN OLD; END IF;
    job_type := 'document.delete';
    document_id := OLD.id;
    object_key := OLD.storage_key;
  ELSE
    document_id := NEW.id;
    object_key := NEW.storage_key;
    IF TG_OP = 'INSERT' THEN
      UPDATE outbox_events SET status = 'processed', processed_at = now()
      WHERE event_key = 'document.orphan:' || object_key AND status = 'pending';
    END IF;
    IF NEW.status = 'pending' THEN
      job_type := 'document.scan';
    ELSIF NEW.status = 'deletion_pending' THEN
      job_type := 'document.delete';
    ELSE
      RETURN NEW;
    END IF;
  END IF;
  INSERT INTO outbox_events(event_key, type, payload)
    VALUES (job_type || ':' || document_id, job_type,
      jsonb_build_object('documentId', document_id, 'storageKey', object_key))
    ON CONFLICT (event_key) DO NOTHING;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER document_lifecycle_jobs
AFTER INSERT OR UPDATE OF status OR DELETE ON conversation_documents
FOR EACH ROW EXECUTE FUNCTION enqueue_document_lifecycle();
--> statement-breakpoint
INSERT INTO outbox_events(event_key, type, payload)
SELECT job_type || ':' || d.id, job_type,
  jsonb_build_object('documentId', d.id, 'storageKey', d.storage_key)
FROM conversation_documents d
CROSS JOIN LATERAL (
  SELECT CASE WHEN d.status = 'pending' THEN 'document.scan' ELSE 'document.delete' END AS job_type
) job
WHERE d.status IN ('pending', 'deletion_pending')
ON CONFLICT (event_key) DO NOTHING;
--> statement-breakpoint
CREATE FUNCTION record_document_job_failure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.type = 'document.scan' THEN
    UPDATE conversation_documents SET status = 'scan_failed', updated_at = now()
    WHERE id::text = NEW.payload->>'documentId'
      AND storage_key = NEW.payload->>'storageKey' AND status = 'pending';
  ELSIF NEW.type = 'document.delete' THEN
    UPDATE conversation_documents SET status = 'deletion_failed', updated_at = now()
    WHERE id::text = NEW.payload->>'documentId'
      AND storage_key = NEW.payload->>'storageKey' AND status = 'deletion_pending';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER document_outbox_dead
AFTER UPDATE OF status ON outbox_events
FOR EACH ROW WHEN (NEW.status = 'dead' AND OLD.status IS DISTINCT FROM NEW.status
  AND NEW.type IN ('document.scan', 'document.delete'))
EXECUTE FUNCTION record_document_job_failure();
