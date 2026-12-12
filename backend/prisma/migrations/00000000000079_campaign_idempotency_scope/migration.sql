-- Phase 2.6C: complete campaign idempotency scope (additive contract).
--
-- 2.6B added the tenant-scoped intent index while keeping the global
-- (created_by, idempotency_key) index. That global index prevents a dual-tenant
-- user from reusing a key in two companies, even though the rows are independent.
--
-- After this migration uniqueness is partitioned explicitly:
--   * tenant rows:  (tenant_id, created_by, idempotency_key)
--                   WHERE tenant_id IS NOT NULL   [created in 2.6B]
--   * historical:   (created_by, idempotency_key)
--                   WHERE tenant_id IS NULL      [created here]
--
-- No data is changed. A duplicate across tenants is now allowed; a duplicate
-- inside one tenant or inside the historical partition is still rejected by
-- PostgreSQL. There is no global fallback index.

DROP INDEX IF EXISTS "campaigns_created_by_idempotency_key_key";

CREATE UNIQUE INDEX IF NOT EXISTS "uq_campaigns_creator_idempotency_historical"
  ON "campaigns"("created_by", "idempotency_key")
  WHERE "tenant_id" IS NULL;

COMMENT ON INDEX "uq_campaigns_creator_idempotency_historical" IS
  'Phase 2.6C historical idempotency partition; tenant rows use uq_campaigns_tenant_creator_idempotency.';
COMMENT ON INDEX "uq_campaigns_tenant_creator_idempotency" IS
  'Phase 2.6B/2.6C tenant idempotency; historical rows use uq_campaigns_creator_idempotency_historical.';
