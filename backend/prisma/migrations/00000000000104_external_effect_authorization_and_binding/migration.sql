-- Phase 2.8F.3 - external effect authorization, durable effect identity and
-- controlled transport binding.
--
-- Additive only. No previous migration is rewritten, no existing row is
-- backfilled, no budget is created, no tenant capability row is inserted, no
-- role or membership receives a permission and no real provider is enabled.
--
-- What this migration adds:
--   1. `external_tools` joins the closed tenant capability enum. Absence of a
--      row still means disabled, so every tenant stays off.
--   2. `tenant.tools.external.execute` is a catalogue permission only. It is
--      never attached to Owner or any platform role.
--   3. `provider_operation_catalog` is a physically closed enumeration seeded
--      with every operation available in 2.8F.3 marked `blocked`. A trigger
--      rejects INSERT/UPDATE/DELETE, so enabling an operation requires a new
--      migration and a code change.
--   4. `external_effect_bindings` is the durable effect intent/outcome bound to
--      an existing effect aggregate (workflow_step_effect, ai_tool_call,
--      quotation_request, outbox_event). It stores the resolved provider,
--      operation, credential version, attempt fence, idempotency declaration
--      and an immutable snapshot of the destination policy.
--   5. `external_effect_budget_bindings` joins one effect attempt to the exact
--      `usage_reservations` rows that authorized it.
--   6. `external_effect_evidence` is append-only durable evidence without
--      secret, header or response body.
--
-- The physical guarantees are:
--   * an effect id must belong to the binding's tenant (per-kind lookup);
--   * an effect identity/fence/snapshot is immutable;
--   * the closed status lifecycle never returns from a terminal state;
--   * a binding cannot become `in_flight` without at least one budget hold;
--   * a budget hold linked to an effect must match the same tenant, provider,
--     catalogue budget operation, attempt ordinal, idempotency identity and
--     request hash, and a reservation backs at most one effect;
--   * a credential reference must belong to the tenant (or be an explicit
--     platform-scoped credential), for the same provider and catalogue purpose;
--   * evidence rows are append-only.
--
-- NOTE: `ALter TYPE ... ADD VALUE` runs alone in this statement block and the
-- new value is not referenced later in the migration, which keeps it safe on
-- PostgreSQL 12+ inside Prisma's migration transaction.
ALTER TYPE "tenant_capability_key" ADD VALUE IF NOT EXISTS 'external_tools';

-- Catalogue permission only. No role, membership or Owner receives it.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" = 'tenant.tools.external.execute'
      AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'external tool permission exists with incompatible scope; inspect before migration';
  END IF;

  INSERT INTO "permissions"
    ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
  VALUES
    (gen_random_uuid(), 'Execute external tools',
     'tenant.tools.external.execute', 'tenant',
     'Authorize one catalogued external operation. Never granted automatically; availability stays blocked until provider approval.',
     TRUE, TRUE, CURRENT_TIMESTAMP)
  ON CONFLICT ("slug") DO NOTHING;
END
$$;

-- ── Closed enums ────────────────────────────────────────────────────────────

CREATE TYPE "external_effect_kind" AS ENUM (
  'workflow_step_effect',
  'ai_tool_call',
  'quotation_request',
  'outbox_event'
);

CREATE TYPE "external_effect_status" AS ENUM (
  'authorized',
  'in_flight',
  'confirmed',
  'failed',
  'uncertain',
  'denied'
);

CREATE TYPE "external_effect_evidence_kind" AS ENUM (
  'authorized',
  'dispatched',
  'revalidated',
  'response',
  'denied',
  'contained'
);

-- ── Closed provider/operation catalogue ─────────────────────────────────────

CREATE TABLE "provider_operation_catalog" (
    "provider_id" VARCHAR(64) NOT NULL,
    "operation" VARCHAR(64) NOT NULL,
    "purpose" VARCHAR(32) NOT NULL,
    "credential_operation" VARCHAR(64) NOT NULL,
    "budget_operation" VARCHAR(32) NOT NULL,
    "idempotency_mode" VARCHAR(24) NOT NULL,
    "transport_profile" VARCHAR(32) NOT NULL,
    "availability" VARCHAR(16) NOT NULL DEFAULT 'blocked',
    "requires_human_approval" BOOLEAN NOT NULL DEFAULT TRUE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_operation_catalog_pkey" PRIMARY KEY ("provider_id", "operation"),
    CONSTRAINT "chk_provider_operation_catalog_availability"
      CHECK ("availability" IN ('blocked', 'enabled')),
    CONSTRAINT "chk_provider_operation_catalog_idempotency"
      CHECK ("idempotency_mode" IN
        ('internal_only', 'provider_key', 'provider_natural', 'provider_status_query', 'none')),
    CONSTRAINT "chk_provider_operation_catalog_budget_operation"
      CHECK ("budget_operation" IN
        ('ai.generate', 'ai.tool', 'quotation.request', 'document.process', 'extraction.structured')),
    CONSTRAINT "chk_provider_operation_catalog_purpose"
      CHECK ("purpose" IN
        ('llm', 'ocr', 'storage', 'messaging', 'webhook_verification',
         'external_tool', 'quotation', 'browser'))
);

-- Every 2.8F.3 operation is seeded blocked. No row enables a provider.
INSERT INTO "provider_operation_catalog"
  ("provider_id", "operation", "purpose", "credential_operation", "budget_operation",
   "idempotency_mode", "transport_profile", "availability", "requires_human_approval")
VALUES
  ('multicotizador', 'quotation.request', 'quotation', 'quotation.request',
   'quotation.request', 'provider_key', 'https_json', 'blocked', TRUE),
  ('smtp', 'email.send', 'external_tool', 'email.send',
   'ai.tool', 'none', 'smtp_client', 'blocked', TRUE),
  ('gcp_pubsub', 'pubsub.publish', 'external_tool', 'pubsub.publish',
   'ai.tool', 'provider_key', 'managed_sdk', 'blocked', TRUE),
  ('gcp_cloud_tasks', 'cloud_tasks.enqueue', 'external_tool', 'cloud_tasks.enqueue',
   'ai.tool', 'provider_key', 'managed_sdk', 'blocked', TRUE),
  ('browser_session', 'browser.session', 'browser', 'browser.session',
   'ai.tool', 'provider_natural', 'browser_session', 'blocked', TRUE),
  ('google_document_ai', 'ocr.document.process', 'ocr', 'ocr.document_ai.process',
   'document.process', 'provider_status_query', 'managed_sdk', 'blocked', TRUE),
  ('google_cloud_storage', 'storage.object.read', 'storage', 'storage.object.read',
   'ai.tool', 'provider_key', 'https_json', 'blocked', TRUE),
  ('google_drive', 'drive.file.export', 'storage', 'drive.file.export',
   'ai.tool', 'provider_key', 'https_json', 'blocked', TRUE),
  ('openai', 'llm.generate', 'llm', 'llm.generate',
   'ai.generate', 'provider_key', 'https_json', 'blocked', TRUE),
  ('anthropic', 'llm.anthropic.generate', 'llm', 'llm.anthropic.generate',
   'ai.generate', 'provider_key', 'https_json', 'blocked', TRUE),
  ('nvidia', 'llm.nvidia.generate', 'llm', 'llm.nvidia.generate',
   'ai.generate', 'provider_key', 'https_json', 'blocked', TRUE);

CREATE OR REPLACE FUNCTION reject_provider_operation_catalog_mutation()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'provider_operation_catalog is a closed enumeration; enabling an operation requires a migration'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "trg_provider_operation_catalog_immutable"
  BEFORE INSERT OR UPDATE OR DELETE ON "provider_operation_catalog"
  FOR EACH ROW EXECUTE FUNCTION reject_provider_operation_catalog_mutation();

-- ── Durable effect bindings ─────────────────────────────────────────────────

CREATE TABLE "external_effect_bindings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "effect_kind" "external_effect_kind" NOT NULL,
    "effect_id" UUID NOT NULL,
    "provider_id" VARCHAR(64) NOT NULL,
    "operation" VARCHAR(64) NOT NULL,
    "credential_reference_id" UUID NOT NULL,
    "credential_version" INTEGER NOT NULL,
    "attempt_token" UUID NOT NULL,
    "attempt_ordinal" INTEGER NOT NULL DEFAULT 1,
    "idempotency_mode" VARCHAR(24) NOT NULL,
    "idempotency_key" VARCHAR(160) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "intent_snapshot" JSONB NOT NULL,
    "principal_kind" VARCHAR(32) NOT NULL,
    "principal_id" VARCHAR(128) NOT NULL,
    "correlation_id" VARCHAR(128) NOT NULL,
    "status" "external_effect_status" NOT NULL DEFAULT 'authorized',
    "http_status" INTEGER,
    "response_bytes" INTEGER,
    "result_hash" CHAR(64),
    "error_code" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "external_effect_bindings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_external_effect_bindings_attempt_ordinal"
      CHECK ("attempt_ordinal" >= 1),
    CONSTRAINT "chk_external_effect_bindings_credential_version"
      CHECK ("credential_version" >= 1),
    CONSTRAINT "chk_external_effect_bindings_request_hash"
      CHECK ("request_hash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "chk_external_effect_bindings_result_hash"
      CHECK ("result_hash" IS NULL OR "result_hash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "chk_external_effect_bindings_idempotency_mode"
      CHECK ("idempotency_mode" IN
        ('provider_key', 'provider_natural', 'provider_status_query', 'none')),
    CONSTRAINT "chk_external_effect_bindings_principal_kind"
      CHECK ("principal_kind" IN ('user', 'service', 'ai', 'system')),
    CONSTRAINT "chk_external_effect_bindings_correlation"
      CHECK (length("correlation_id") BETWEEN 1 AND 128),
    CONSTRAINT "chk_external_effect_bindings_intent_snapshot"
      CHECK (jsonb_typeof("intent_snapshot") = 'object'),
    CONSTRAINT "chk_external_effect_bindings_http_status"
      CHECK ("http_status" IS NULL OR ("http_status" BETWEEN 100 AND 599)),
    CONSTRAINT "chk_external_effect_bindings_response_bytes"
      CHECK ("response_bytes" IS NULL OR "response_bytes" >= 0),
    CONSTRAINT "chk_external_effect_bindings_state_fields"
      CHECK (
        ("status" IN ('authorized', 'in_flight')
          AND "finished_at" IS NULL
          AND "result_hash" IS NULL
          AND "error_code" IS NULL
          AND "http_status" IS NULL)
        OR ("status" = 'confirmed'
          AND "finished_at" IS NOT NULL
          AND "result_hash" IS NOT NULL
          AND "error_code" IS NULL)
        OR ("status" = 'failed'
          AND "finished_at" IS NOT NULL
          AND "error_code" IS NOT NULL
          AND "result_hash" IS NULL)
        OR ("status" = 'uncertain'
          AND "finished_at" IS NOT NULL
          AND "error_code" IS NOT NULL
          AND "result_hash" IS NULL)
        OR ("status" = 'denied'
          AND "finished_at" IS NOT NULL
          AND "error_code" IS NOT NULL
          AND "result_hash" IS NULL
          AND "http_status" IS NULL)
      )
);

CREATE UNIQUE INDEX "uq_external_effect_bindings_tenant_id_id"
  ON "external_effect_bindings" ("tenant_id", "id");
CREATE UNIQUE INDEX "uq_external_effect_bindings_attempt"
  ON "external_effect_bindings" ("tenant_id", "effect_kind", "effect_id", "attempt_ordinal");
CREATE UNIQUE INDEX "uq_external_effect_bindings_idempotency"
  ON "external_effect_bindings" ("tenant_id", "provider_id", "operation", "idempotency_key");
CREATE INDEX "idx_external_effect_bindings_tenant_status"
  ON "external_effect_bindings" ("tenant_id", "status", "created_at");
CREATE INDEX "idx_external_effect_bindings_effect"
  ON "external_effect_bindings" ("tenant_id", "effect_kind", "effect_id");

ALTER TABLE "external_effect_bindings"
  ADD CONSTRAINT "external_effect_bindings_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "external_effect_bindings"
  ADD CONSTRAINT "external_effect_bindings_catalog_fkey"
  FOREIGN KEY ("provider_id", "operation")
  REFERENCES "provider_operation_catalog"("provider_id", "operation")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "external_effect_bindings"
  ADD CONSTRAINT "external_effect_bindings_credential_reference_id_fkey"
  FOREIGN KEY ("credential_reference_id") REFERENCES "provider_credentials"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ── Exact budget hold binding ───────────────────────────────────────────────

CREATE TABLE "external_effect_budget_bindings" (
    "binding_id" UUID NOT NULL,
    "reservation_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "unit" "resource_budget_unit" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_effect_budget_bindings_pkey" PRIMARY KEY ("binding_id", "reservation_id")
);

CREATE UNIQUE INDEX "uq_external_effect_budget_reservation"
  ON "external_effect_budget_bindings" ("tenant_id", "reservation_id");
CREATE INDEX "idx_external_effect_budget_bindings_tenant"
  ON "external_effect_budget_bindings" ("tenant_id");

ALTER TABLE "external_effect_budget_bindings"
  ADD CONSTRAINT "external_effect_budget_bindings_binding_fkey"
  FOREIGN KEY ("tenant_id", "binding_id")
  REFERENCES "external_effect_bindings"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "external_effect_budget_bindings"
  ADD CONSTRAINT "external_effect_budget_bindings_reservation_fkey"
  FOREIGN KEY ("tenant_id", "reservation_id")
  REFERENCES "usage_reservations"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ── Append-only evidence ────────────────────────────────────────────────────

CREATE TABLE "external_effect_evidence" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "binding_id" UUID NOT NULL,
    "evidence_key" VARCHAR(64) NOT NULL,
    "evidence_kind" "external_effect_evidence_kind" NOT NULL,
    "actor" VARCHAR(128) NOT NULL,
    "reason" VARCHAR(128),
    "detail" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_effect_evidence_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_external_effect_evidence_detail"
      CHECK (jsonb_typeof("detail") = 'object')
);

CREATE UNIQUE INDEX "uq_external_effect_evidence_key"
  ON "external_effect_evidence" ("tenant_id", "binding_id", "evidence_key");
CREATE INDEX "idx_external_effect_evidence_tenant_created"
  ON "external_effect_evidence" ("tenant_id", "created_at");

ALTER TABLE "external_effect_evidence"
  ADD CONSTRAINT "external_effect_evidence_binding_fkey"
  FOREIGN KEY ("tenant_id", "binding_id")
  REFERENCES "external_effect_bindings"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ── Integrity triggers ──────────────────────────────────────────────────────

-- An effect may only be bound by the tenant that owns it. Each supported
-- aggregate is resolved explicitly; an unknown kind never passes.
CREATE OR REPLACE FUNCTION assert_external_effect_owner()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE owned BOOLEAN := FALSE;
BEGIN
  IF NEW.effect_kind = 'workflow_step_effect' THEN
    SELECT EXISTS (
      SELECT 1 FROM workflow_step_effects e
      WHERE e.id = NEW.effect_id AND e.tenant_id = NEW.tenant_id
    ) INTO owned;
  ELSIF NEW.effect_kind = 'ai_tool_call' THEN
    SELECT EXISTS (
      SELECT 1 FROM ai_tool_calls c
      JOIN ai_runs r ON r.id = c.run_id
      JOIN conversations conv ON conv.id = r.conversation_id
      WHERE c.id = NEW.effect_id AND conv.tenant_id = NEW.tenant_id
    ) INTO owned;
  ELSIF NEW.effect_kind = 'quotation_request' THEN
    SELECT EXISTS (
      SELECT 1 FROM quotation_requests q
      WHERE q.id = NEW.effect_id AND q.tenant_id = NEW.tenant_id
    ) INTO owned;
  ELSIF NEW.effect_kind = 'outbox_event' THEN
    SELECT EXISTS (
      SELECT 1 FROM outbox_events o
      WHERE o.id = NEW.effect_id AND o.tenant_id = NEW.tenant_id
    ) INTO owned;
  END IF;

  IF NOT owned THEN
    RAISE EXCEPTION 'external effect % % does not belong to tenant %',
      NEW.effect_kind, NEW.effect_id, NEW.tenant_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_effect_bindings_owner"
  BEFORE INSERT OR UPDATE OF "tenant_id", "effect_kind", "effect_id"
  ON "external_effect_bindings"
  FOR EACH ROW EXECUTE FUNCTION assert_external_effect_owner();

-- A credential reference must belong to the tenant (or be an explicit
-- platform credential), for the bound provider and catalogue purpose.
CREATE OR REPLACE FUNCTION assert_external_effect_credential_scope()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE cred RECORD;
DECLARE cat RECORD;
BEGIN
  SELECT * INTO cat FROM provider_operation_catalog
    WHERE provider_id = NEW.provider_id AND operation = NEW.operation;
  SELECT id, owner_scope, tenant_id, provider_id, purpose
    INTO cred FROM provider_credentials WHERE id = NEW.credential_reference_id;
  IF cred.id IS NULL THEN
    RAISE EXCEPTION 'credential reference % is not registered', NEW.credential_reference_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF cred.provider_id <> NEW.provider_id OR cred.purpose::text <> cat.purpose THEN
    RAISE EXCEPTION 'credential % does not match provider/purpose for % %',
      cred.id, NEW.provider_id, NEW.operation
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (
    (cred.tenant_id IS NOT NULL AND cred.tenant_id = NEW.tenant_id)
    OR (cred.owner_scope = 'platform' AND cred.tenant_id IS NULL)
  ) THEN
    RAISE EXCEPTION 'credential % is not owned by tenant %',
      cred.id, NEW.tenant_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_effect_bindings_credential_scope"
  BEFORE INSERT OR UPDATE OF "tenant_id", "provider_id", "operation", "credential_reference_id"
  ON "external_effect_bindings"
  FOR EACH ROW EXECUTE FUNCTION assert_external_effect_credential_scope();

-- Identity, fence and destination snapshot never change after insert.
CREATE OR REPLACE FUNCTION assert_external_effect_binding_identity_immutable()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
     OR NEW.effect_kind IS DISTINCT FROM OLD.effect_kind
     OR NEW.effect_id IS DISTINCT FROM OLD.effect_id
     OR NEW.provider_id IS DISTINCT FROM OLD.provider_id
     OR NEW.operation IS DISTINCT FROM OLD.operation
     OR NEW.credential_reference_id IS DISTINCT FROM OLD.credential_reference_id
     OR NEW.credential_version IS DISTINCT FROM OLD.credential_version
     OR NEW.attempt_token IS DISTINCT FROM OLD.attempt_token
     OR NEW.attempt_ordinal IS DISTINCT FROM OLD.attempt_ordinal
     OR NEW.idempotency_mode IS DISTINCT FROM OLD.idempotency_mode
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
     OR NEW.intent_snapshot IS DISTINCT FROM OLD."intent_snapshot"
     OR NEW.principal_kind IS DISTINCT FROM OLD.principal_kind
     OR NEW.principal_id IS DISTINCT FROM OLD.principal_id
     OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'external effect binding identity is immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_effect_bindings_identity_immutable"
  BEFORE UPDATE ON "external_effect_bindings"
  FOR EACH ROW EXECUTE FUNCTION assert_external_effect_binding_identity_immutable();

-- Closed one-way lifecycle and reservation-before-consumption.
CREATE OR REPLACE FUNCTION assert_external_effect_binding_transition()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE holds INTEGER;
BEGIN
  IF OLD.status = 'authorized' AND NEW.status NOT IN ('authorized', 'in_flight', 'denied') THEN
    RAISE EXCEPTION 'external effect binding cannot transition from authorized to %', NEW.status
      USING ERRCODE = 'check_violation';
  ELSIF OLD.status = 'in_flight' AND NEW.status NOT IN ('in_flight', 'confirmed', 'failed', 'uncertain') THEN
    RAISE EXCEPTION 'external effect binding cannot transition from in_flight to %', NEW.status
      USING ERRCODE = 'check_violation';
  ELSIF OLD.status IN ('confirmed', 'failed', 'uncertain', 'denied') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'external effect binding status % is terminal', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.status IN ('in_flight', 'confirmed', 'failed', 'uncertain') THEN
    SELECT count(*) INTO holds FROM external_effect_budget_bindings
      WHERE tenant_id = NEW.tenant_id AND binding_id = NEW.id;
    IF holds < 1 THEN
      RAISE EXCEPTION 'external effect binding % requires a durable budget hold before dispatch', NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.status = 'confirmed' AND (NEW.http_status IS NULL OR NEW.response_bytes IS NULL) THEN
    RAISE EXCEPTION 'confirmed effect binding requires transport evidence'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status = 'in_flight' AND NEW.status = 'confirmed'
     AND NEW.finished_at IS NULL THEN
    RAISE EXCEPTION 'confirmed effect binding requires finished_at'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_effect_bindings_transition"
  BEFORE UPDATE ON "external_effect_bindings"
  FOR EACH ROW EXECUTE FUNCTION assert_external_effect_binding_transition();

-- A budget hold is linked before dispatch and must match the effect identity.
CREATE OR REPLACE FUNCTION assert_external_effect_budget_link()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE b RECORD;
DECLARE r RECORD;
DECLARE c RECORD;
BEGIN
  SELECT * INTO b FROM external_effect_bindings
    WHERE id = NEW.binding_id AND tenant_id = NEW.tenant_id;
  IF b.id IS NULL THEN
    RAISE EXCEPTION 'effect binding % does not exist for tenant %', NEW.binding_id, NEW.tenant_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF b.status <> 'authorized' THEN
    RAISE EXCEPTION 'budget hold can only be attached to an authorized effect binding'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO c FROM provider_operation_catalog
    WHERE provider_id = b.provider_id AND operation = b.operation;

  SELECT * INTO r FROM usage_reservations
    WHERE id = NEW.reservation_id AND tenant_id = NEW.tenant_id;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'budget reservation % does not belong to tenant %',
      NEW.reservation_id, NEW.tenant_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF r.provider_id <> b.provider_id
     OR r.operation <> c.budget_operation
     OR r.attempt_ordinal <> b.attempt_ordinal
     OR r.logical_request_id <> b.idempotency_key
     OR r.request_hash <> b.request_hash
     OR r.unit <> NEW.unit THEN
    RAISE EXCEPTION 'budget reservation % does not match effect attempt identity', NEW.reservation_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF r.status <> 'reserved' THEN
    RAISE EXCEPTION 'budget reservation % is not an active hold', NEW.reservation_id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_effect_budget_bindings_match"
  BEFORE INSERT OR UPDATE ON "external_effect_budget_bindings"
  FOR EACH ROW EXECUTE FUNCTION assert_external_effect_budget_link();

-- Evidence is append-only.
CREATE OR REPLACE FUNCTION assert_external_effect_evidence_append_only()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'external effect evidence is append-only'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "trg_external_effect_evidence_append_only"
  BEFORE UPDATE OR DELETE ON "external_effect_evidence"
  FOR EACH ROW EXECUTE FUNCTION assert_external_effect_evidence_append_only();
