-- Phase 2.8F.5.4.1 - structured extraction provider effect binding, durable
-- attempt receipts and the first OpenAI Responses operation.
--
-- Additive only. No previous migration is rewritten, no existing row is
-- backfilled, no tenant/budget/credential is created, no grant is issued and
-- the new provider operation is seeded BLOCKED. The enum value is referenced
-- only through ::text casts because PostgreSQL forbids using a value added in
-- the same transaction in any other statement.

ALTER TYPE "external_effect_kind" ADD VALUE IF NOT EXISTS 'structured_extraction_job';

-- ── Closed provider catalogue: one new blocked operation ────────────────────
--
-- The catalogue is immutable at runtime (migration 104 trigger). A controlled
-- migration temporarily disables the trigger, inserts exactly one BLOCKED row
-- and re-enables it. This is not a runtime write path.

ALTER TABLE "provider_operation_catalog"
  DISABLE TRIGGER "trg_provider_operation_catalog_immutable";

INSERT INTO "provider_operation_catalog"
  ("provider_id", "operation", "purpose", "credential_operation", "budget_operation",
   "idempotency_mode", "transport_profile", "availability", "requires_human_approval")
VALUES
  ('openai', 'openai.responses.structured_extract', 'llm',
   'llm.openai.structured_extract', 'extraction.structured',
   'none', 'https_json', 'blocked', TRUE)
ON CONFLICT ("provider_id", "operation") DO NOTHING;

ALTER TABLE "provider_operation_catalog"
  ENABLE TRIGGER "trg_provider_operation_catalog_immutable";

-- ── StructuredExtractionJob as an authorized effect aggregate ───────────────
--
-- No polymorphic reference: a nullable column plus a composite foreign key to
-- structured_extraction_jobs (tenant_id, id) proves tenant ownership. A CHECK
-- ties the column to the effect kind and to effect_id.

ALTER TABLE "external_effect_bindings"
  ADD COLUMN "structured_extraction_job_id" UUID;

ALTER TABLE "external_effect_bindings"
  ADD CONSTRAINT "chk_external_effect_bindings_structured_job"
    CHECK (
      ("effect_kind"::text = 'structured_extraction_job')
        = ("structured_extraction_job_id" IS NOT NULL)
      AND ("structured_extraction_job_id" IS NULL
        OR "structured_extraction_job_id" = "effect_id")
    );

ALTER TABLE "external_effect_bindings"
  ADD CONSTRAINT "external_effect_bindings_structured_job_fkey"
  FOREIGN KEY ("tenant_id", "structured_extraction_job_id")
  REFERENCES "structured_extraction_jobs"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- The owner trigger from migration 104 must recognize the new kind. The
-- comparison is textual so the newly added enum label is not resolved here.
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
  ELSIF NEW.effect_kind::text = 'structured_extraction_job' THEN
    SELECT EXISTS (
      SELECT 1 FROM structured_extraction_jobs j
      WHERE j.id = NEW.effect_id AND j.tenant_id = NEW.tenant_id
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

-- ── Durable attempt receipts ────────────────────────────────────────────────

CREATE TABLE "structured_extraction_dispatch_attempts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "binding_id" UUID NOT NULL,
    "attempt_ordinal" INTEGER NOT NULL,
    "attempt_token" UUID NOT NULL,
    "adapter_version" VARCHAR(64) NOT NULL,
    "provider_id" VARCHAR(64) NOT NULL,
    "model" VARCHAR(64) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "request_digest" CHAR(64) NOT NULL,
    "schema_digest" CHAR(64) NOT NULL,
    "provider_response_id" VARCHAR(128),
    "provider_request_id" VARCHAR(128),
    "reported_model" VARCHAR(64),
    "provider_status" VARCHAR(32),
    "input_tokens" BIGINT,
    "output_tokens" BIGINT,
    "cached_input_tokens" BIGINT,
    "reasoning_tokens" BIGINT,
    "usage_source" VARCHAR(24),
    "response_digest" CHAR(64),
    "outcome" VARCHAR(24) NOT NULL DEFAULT 'dispatched',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "structured_extraction_dispatch_attempts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_structured_extraction_attempts_ordinal"
      CHECK ("attempt_ordinal" >= 1),
    CONSTRAINT "chk_structured_extraction_attempts_hashes"
      CHECK ("request_hash" ~ '^[0-9a-f]{64}$'
        AND "request_digest" ~ '^[0-9a-f]{64}$'
        AND "schema_digest" ~ '^[0-9a-f]{64}$'
        AND ("response_digest" IS NULL OR "response_digest" ~ '^[0-9a-f]{64}$')),
    CONSTRAINT "chk_structured_extraction_attempts_tokens"
      CHECK (
        ("input_tokens" IS NULL OR "input_tokens" >= 0)
        AND ("output_tokens" IS NULL OR "output_tokens" >= 0)
        AND ("cached_input_tokens" IS NULL OR "cached_input_tokens" >= 0)
        AND ("reasoning_tokens" IS NULL OR "reasoning_tokens" >= 0)
      ),
    CONSTRAINT "chk_structured_extraction_attempts_usage_source"
      CHECK ("usage_source" IS NULL
        OR "usage_source" IN ('provider_reported', 'local_verified', 'missing')),
    CONSTRAINT "chk_structured_extraction_attempts_outcome"
      CHECK ("outcome" IN ('dispatched', 'confirmed', 'semantic_rejected', 'uncertain', 'failed')),
    CONSTRAINT "chk_structured_extraction_attempts_state"
      CHECK (
        ("outcome" = 'dispatched' AND "finished_at" IS NULL)
        OR ("outcome" <> 'dispatched' AND "finished_at" IS NOT NULL)
      )
);

CREATE UNIQUE INDEX "uq_structured_extraction_attempts_ordinal"
  ON "structured_extraction_dispatch_attempts" ("tenant_id", "job_id", "attempt_ordinal");
CREATE UNIQUE INDEX "uq_structured_extraction_attempts_binding"
  ON "structured_extraction_dispatch_attempts" ("tenant_id", "binding_id");
CREATE INDEX "idx_structured_extraction_attempts_job"
  ON "structured_extraction_dispatch_attempts" ("tenant_id", "job_id", "created_at");

ALTER TABLE "structured_extraction_dispatch_attempts"
  ADD CONSTRAINT "structured_extraction_attempts_job_fkey"
  FOREIGN KEY ("tenant_id", "job_id")
  REFERENCES "structured_extraction_jobs"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "structured_extraction_dispatch_attempts"
  ADD CONSTRAINT "structured_extraction_attempts_binding_fkey"
  FOREIGN KEY ("tenant_id", "binding_id")
  REFERENCES "external_effect_bindings"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- The binding of an attempt must be the same durable job and the structured
-- extraction kind. Composite FKs alone cannot express this cross-row rule.
CREATE OR REPLACE FUNCTION assert_structured_extraction_attempt_binding()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE b RECORD;
BEGIN
  SELECT effect_kind, effect_id, structured_extraction_job_id
    INTO b
    FROM external_effect_bindings
    WHERE tenant_id = NEW.tenant_id AND id = NEW.binding_id;
  IF b.effect_kind IS NULL OR b.effect_kind::text <> 'structured_extraction_job' THEN
    RAISE EXCEPTION 'attempt binding % is not a structured extraction effect', NEW.binding_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF b.effect_id <> NEW.job_id OR b.structured_extraction_job_id <> NEW.job_id THEN
    RAISE EXCEPTION 'attempt binding % does not belong to job %', NEW.binding_id, NEW.job_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_structured_extraction_attempts_binding"
  BEFORE INSERT OR UPDATE OF "tenant_id", "job_id", "binding_id"
  ON "structured_extraction_dispatch_attempts"
  FOR EACH ROW EXECUTE FUNCTION assert_structured_extraction_attempt_binding();

-- Identity and receipt evidence are write-once; the outcome is one-way.
CREATE OR REPLACE FUNCTION assert_structured_extraction_attempt_immutable()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.job_id IS DISTINCT FROM OLD.job_id
     OR NEW.binding_id IS DISTINCT FROM OLD.binding_id
     OR NEW.attempt_ordinal IS DISTINCT FROM OLD.attempt_ordinal
     OR NEW.attempt_token IS DISTINCT FROM OLD.attempt_token
     OR NEW.adapter_version IS DISTINCT FROM OLD.adapter_version
     OR NEW.provider_id IS DISTINCT FROM OLD.provider_id
     OR NEW.model IS DISTINCT FROM OLD.model
     OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
     OR NEW.request_digest IS DISTINCT FROM OLD.request_digest
     OR NEW.schema_digest IS DISTINCT FROM OLD.schema_digest
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'structured extraction attempt identity is immutable'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.provider_response_id IS NOT NULL
     AND NEW.provider_response_id IS DISTINCT FROM OLD.provider_response_id THEN
    RAISE EXCEPTION 'provider receipt is write-once'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.outcome <> 'dispatched' AND NEW.outcome <> OLD.outcome THEN
    RAISE EXCEPTION 'structured extraction attempt outcome % is terminal', OLD.outcome
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_structured_extraction_attempts_immutable"
  BEFORE UPDATE ON "structured_extraction_dispatch_attempts"
  FOR EACH ROW EXECUTE FUNCTION assert_structured_extraction_attempt_immutable();
