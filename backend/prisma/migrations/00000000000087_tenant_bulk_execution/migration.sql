-- Phase 2.7F: tenant-aware bulk execution and item result metadata.
--
-- Additive and contained. No tenant is enabled, no capability or permission is
-- granted, no historical row is rewritten and no backfill runs.
--
-- Invariants:
--   * The idempotency key is scoped by owner. A historical job keeps the
--     original (actor, key) partition; a tenant job is unique per
--     (tenant, actor, key), so a dual user can reuse the same client key in two
--     independent companies without a cross-tenant conflict or a leak through
--     the conflict itself.
--   * Item lease metadata is observational. Fencing still uses the conditional
--     write on (id, status = running, claimedAt = lease start).

-- ── 1. Owner-scoped idempotency ──────────────────────────────────────────────
DROP INDEX "conversation_bulk_jobs_actorId_requestKey_key";

CREATE UNIQUE INDEX "uq_conversation_bulk_jobs_tenant_actor_request"
  ON "conversation_bulk_jobs" ("tenant_id", "actorId", "requestKey")
  WHERE "tenant_id" IS NOT NULL;

CREATE UNIQUE INDEX "uq_conversation_bulk_jobs_historical_actor_request"
  ON "conversation_bulk_jobs" ("actorId", "requestKey")
  WHERE "tenant_id" IS NULL;

-- ── 2. Item execution metadata ──────────────────────────────────────────────
ALTER TABLE "conversation_bulk_items" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "conversation_bulk_items" ADD COLUMN "result" JSONB;
ALTER TABLE "conversation_bulk_items" ADD COLUMN "finishedAt" TIMESTAMPTZ(6);

-- ── 3. Tenant claim support ────────────────────────────────────────────────
CREATE INDEX "conversation_bulk_items_job_status_idx"
  ON "conversation_bulk_items" ("jobId", "status");

-- ── 4. Explicit partial-result states ──────────────────────────────────────
-- `blocked` is an authorization/ownership refusal (no effect produced) and
-- `deferred` is a capacity refusal after bounded retries. They are distinct
-- from `failed` (domain error) and `uncertain` (external result unknown).
ALTER TABLE "conversation_bulk_items" DROP CONSTRAINT "conversation_bulk_items_status_check";
ALTER TABLE "conversation_bulk_items" ADD CONSTRAINT "conversation_bulk_items_status_check"
  CHECK ("status" = ANY (ARRAY[
    'pending', 'running', 'succeeded', 'failed', 'uncertain', 'blocked', 'deferred'
  ]));
