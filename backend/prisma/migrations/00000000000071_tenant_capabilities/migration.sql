-- Phase 2.4I.1: persisted per-tenant capability enablement (ADR-002).
--
-- A capability is module availability, never a permission. Absence of a row
-- means disabled: existing tenants receive NO capability and every commercial
-- module stays off after this migration. Enabling is an explicit, audited
-- administrative action.

CREATE TYPE "tenant_capability_key" AS ENUM (
  'crm',
  'messaging_read',
  'messaging_inbound',
  'messaging_outbound',
  'messaging_media',
  'messaging_realtime'
);

CREATE TABLE "tenant_capabilities" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "capability" "tenant_capability_key" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "enabled_at" TIMESTAMPTZ(6),
    "enabled_by" UUID,
    "reason" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenant_capabilities_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_tenant_capabilities_tenant_capability"
  ON "tenant_capabilities" ("tenant_id", "capability");
CREATE INDEX "idx_tenant_capabilities_tenant_enabled"
  ON "tenant_capabilities" ("tenant_id", "enabled");
CREATE INDEX "idx_tenant_capabilities_capability"
  ON "tenant_capabilities" ("capability");

ALTER TABLE "tenant_capabilities"
  ADD CONSTRAINT "tenant_capabilities_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "tenant_capabilities"
  ADD CONSTRAINT "tenant_capabilities_enabled_by_fkey"
  FOREIGN KEY ("enabled_by") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE NO ACTION;

-- Invariants at the storage boundary:
--  * an enabled row must record when and by whom it was enabled;
--  * a disabled row must not keep stale enablement metadata.
-- This is defense in depth: the service also enforces it.
ALTER TABLE "tenant_capabilities"
  ADD CONSTRAINT "tenant_capabilities_enablement_consistency"
  CHECK (
    ("enabled" = true AND "enabled_at" IS NOT NULL AND "enabled_by" IS NOT NULL)
    OR
    ("enabled" = false AND "enabled_at" IS NULL)
  );
