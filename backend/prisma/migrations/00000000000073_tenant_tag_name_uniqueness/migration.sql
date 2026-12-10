-- Phase 2.3.2: tenant-scoped tag name uniqueness.
--
-- Migration 21 created a global case-insensitive unique index
-- ("uq_tags_name_lower"). Migration 64 replaced the case-sensitive global
-- indexes with per-tenant ones but left the expression index in place, so two
-- different tenants could still not use the same tag name. This makes the
-- case-insensitive rule per tenant while preserving it for historical
-- unassigned rows.
DROP INDEX IF EXISTS "uq_tags_name_lower";

CREATE UNIQUE INDEX "uq_tags_tenant_name_lower"
  ON "tags" ("tag_tenant_id", lower("name"))
  WHERE "tag_tenant_id" IS NOT NULL;

CREATE UNIQUE INDEX "uq_tags_unassigned_name_lower"
  ON "tags" (lower("name"))
  WHERE "tag_tenant_id" IS NULL;
