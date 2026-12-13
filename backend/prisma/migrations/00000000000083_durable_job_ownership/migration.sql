-- Phase 2.7B: durable job ownership for bulk actions and explicit export
-- authorization classification.
--
-- Additive only. No tenant is enabled, no bulk or export operation is enabled,
-- no capability or permission is granted, and no row is backfilled.
--
-- Invariants:
--   * A bulk job has an explicit owner: either a tenant (with the membership of
--     the initiating actor) or the explicit platform-historical path
--     (tenant_id NULL). The owner is never inferred from actor_id.
--   * A bulk item may only reference a conversation owned by the same class:
--     a historical job cannot touch a private conversation and a private job
--     cannot touch a historical conversation.
--   * Job ownership, membership, payload and idempotency key are immutable;
--     item job/conversation references are immutable.
--   * Export jobs persist an explicit authorization class. Legacy rows remain
--     NULL (unclassified, contained); new rows must be classified.

-- ── 1. ConversationBulkJob ownership ────────────────────────────────────────
ALTER TABLE "conversation_bulk_jobs" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "conversation_bulk_jobs" ADD COLUMN "membership_id" UUID;

ALTER TABLE "conversation_bulk_jobs"
  ADD CONSTRAINT "conversation_bulk_jobs_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "conversation_bulk_jobs"
  ADD CONSTRAINT "conversation_bulk_jobs_membership_fkey"
  FOREIGN KEY ("tenant_id", "membership_id")
  REFERENCES "tenant_memberships"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE UNIQUE INDEX "uq_conversation_bulk_jobs_tenant_id_id"
  ON "conversation_bulk_jobs"("tenant_id", "id");
CREATE INDEX "conversation_bulk_jobs_tenant_created_idx"
  ON "conversation_bulk_jobs"("tenant_id", "createdAt");

CREATE OR REPLACE FUNCTION "enforce_conversation_bulk_job_owner"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  membership_user uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."actorId" IS DISTINCT FROM OLD."actorId"
      OR NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
      OR NEW."membership_id" IS DISTINCT FROM OLD."membership_id"
      OR NEW."requestKey" IS DISTINCT FROM OLD."requestKey"
      OR NEW."payloadHash" IS DISTINCT FROM OLD."payloadHash"
      OR NEW."payload" IS DISTINCT FROM OLD."payload" THEN
      RAISE EXCEPTION 'conversation bulk job owner and payload are immutable'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."tenant_id" IS NULL AND NEW."membership_id" IS NOT NULL THEN
    RAISE EXCEPTION 'historical bulk job cannot persist a membership'
      USING ERRCODE = '23514';
  END IF;
  IF NEW."tenant_id" IS NOT NULL THEN
    IF NEW."membership_id" IS NULL THEN
      RAISE EXCEPTION 'tenant bulk job requires a membership'
        USING ERRCODE = '23514';
    END IF;
    SELECT "user_id" INTO membership_user
    FROM "tenant_memberships"
    WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."membership_id";
    IF membership_user IS DISTINCT FROM NEW."actorId" THEN
      RAISE EXCEPTION 'bulk job actor does not own the persisted membership'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "conversation_bulk_jobs_owner_immutable"
  BEFORE INSERT OR UPDATE ON "conversation_bulk_jobs"
  FOR EACH ROW EXECUTE FUNCTION "enforce_conversation_bulk_job_owner"();

-- ── 2. ConversationBulkItem integrity ───────────────────────────────────────
ALTER TABLE "conversation_bulk_items"
  DROP CONSTRAINT "conversation_bulk_items_jobId_fkey";
ALTER TABLE "conversation_bulk_items"
  ADD CONSTRAINT "conversation_bulk_items_jobId_fkey"
  FOREIGN KEY ("jobId") REFERENCES "conversation_bulk_jobs"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE OR REPLACE FUNCTION "enforce_conversation_bulk_item_ownership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  job_tenant uuid;
  conversation_tenant uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."jobId" IS DISTINCT FROM OLD."jobId"
      OR NEW."conversationId" IS DISTINCT FROM OLD."conversationId" THEN
      RAISE EXCEPTION 'conversation bulk item references are immutable'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  SELECT "tenant_id" INTO job_tenant FROM "conversation_bulk_jobs" WHERE "id" = NEW."jobId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conversation bulk item references a missing job'
      USING ERRCODE = '23503';
  END IF;
  SELECT "conversation_tenant_id" INTO conversation_tenant
  FROM "conversations" WHERE "id" = NEW."conversationId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conversation bulk item references a missing conversation'
      USING ERRCODE = '23503';
  END IF;
  IF conversation_tenant IS DISTINCT FROM job_tenant THEN
    RAISE EXCEPTION
      'cross-tenant conversation bulk item (job tenant=%, conversation tenant=%)',
      job_tenant, conversation_tenant
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "conversation_bulk_items_owner_consistent"
  BEFORE INSERT OR UPDATE ON "conversation_bulk_items"
  FOR EACH ROW EXECUTE FUNCTION "enforce_conversation_bulk_item_ownership"();

-- ── 3. ExportJob explicit authorization class ───────────────────────────────
ALTER TABLE "export_jobs" ADD COLUMN "authorization_kind" VARCHAR(32);

ALTER TABLE "export_jobs"
  ADD CONSTRAINT "export_jobs_authorization_kind_check"
  CHECK ("authorization_kind" IS NULL OR "authorization_kind" IN ('platform_admin'));

CREATE INDEX "export_jobs_authorization_status_idx"
  ON "export_jobs"("authorization_kind", "status");

CREATE OR REPLACE FUNCTION "enforce_export_job_authorization"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW."authorization_kind" IS NULL THEN
    RAISE EXCEPTION 'export job requires an explicit authorization class'
      USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."module" IS DISTINCT FROM OLD."module"
      OR NEW."filters_json" IS DISTINCT FROM OLD."filters_json"
      OR NEW."scope_snapshot" IS DISTINCT FROM OLD."scope_snapshot"
      OR NEW."requested_by_user_id" IS DISTINCT FROM OLD."requested_by_user_id"
      OR NEW."authorization_kind" IS DISTINCT FROM OLD."authorization_kind" THEN
      RAISE EXCEPTION 'export job authorization and dataset are immutable'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "export_jobs_authorization_immutable"
  BEFORE INSERT OR UPDATE ON "export_jobs"
  FOR EACH ROW EXECUTE FUNCTION "enforce_export_job_authorization"();
