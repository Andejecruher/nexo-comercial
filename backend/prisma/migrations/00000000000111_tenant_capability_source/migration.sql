-- Phase 7.1: distinguish a commercial (plan) projection from an explicit
-- administrative intervention on a tenant capability.
--
-- Why a new column instead of reusing `reason`/`enabled_by`:
--   * `reason` is free text and cannot be an authorization input.
--   * `enabled_by` records the last actor, not the origin of the state.
--   * A renewal must never re-enable a capability an administrator suspended.
--
-- Existing rows keep their current meaning: they were set explicitly by an
-- administrator or a local fixture, so they default to 'administrative'.
CREATE TYPE "tenant_capability_source" AS ENUM ('plan', 'administrative');

ALTER TABLE "tenant_capabilities"
  ADD COLUMN "source" "tenant_capability_source" NOT NULL DEFAULT 'administrative';

CREATE INDEX "idx_tenant_capabilities_tenant_source"
  ON "tenant_capabilities" ("tenant_id", "source");
