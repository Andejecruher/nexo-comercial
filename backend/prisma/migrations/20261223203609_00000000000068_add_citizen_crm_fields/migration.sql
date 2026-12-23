-- Extensión aditiva de `citizens` para el CRM de contactos WhatsApp.
-- Backward-compatible: sin DROP, sin cambios a contratos existentes.
-- El drift de default de línea base (ALTER COLUMN "id" DROP DEFAULT) se excluye
-- deliberadamente, siguiendo la convención del repo (ver nota de la migración 62).

-- ── Origen del lead: extender el enum existente (aditivo) ──────────────────────
-- Un ALTER TYPE por valor; ADD VALUE IF NOT EXISTS para idempotencia (PostgreSQL 16).
ALTER TYPE "source_channel" ADD VALUE IF NOT EXISTS 'campaign';
ALTER TYPE "source_channel" ADD VALUE IF NOT EXISTS 'manual';
ALTER TYPE "source_channel" ADD VALUE IF NOT EXISTS 'import';

-- ── Campos CRM en citizens ─────────────────────────────────────────────────────
ALTER TABLE "citizens"
  ADD COLUMN "assigned_user_id" UUID,
  ADD COLUMN "crm_stage" VARCHAR(20) NOT NULL DEFAULT 'lead',
  ADD COLUMN "last_interaction_at" TIMESTAMPTZ(6),
  ADD COLUMN "notes" TEXT;

-- Etapa del pipeline comercial: restringida a los 5 valores.
ALTER TABLE "citizens"
  ADD CONSTRAINT "citizens_crm_stage_valid"
    CHECK ("crm_stage" IN ('lead', 'prospect', 'customer', 'inactive', 'blocked'));

-- ── Índices compuestos por tenant (filtros de CitizenTable) ───────────────────
CREATE INDEX "citizens_tenant_id_crm_stage_idx" ON "citizens"("tenant_id", "crm_stage");

CREATE INDEX "citizens_tenant_id_source_channel_idx" ON "citizens"("tenant_id", "source_channel");

CREATE INDEX "citizens_tenant_id_assigned_user_id_idx" ON "citizens"("tenant_id", "assigned_user_id");

CREATE INDEX "citizens_tenant_id_last_interaction_at_idx" ON "citizens"("tenant_id", "last_interaction_at" DESC);

-- ── Dueño/agente del contacto ──────────────────────────────────────────────────
ALTER TABLE "citizens"
  ADD CONSTRAINT "citizens_assigned_user_id_fkey"
    FOREIGN KEY ("assigned_user_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
