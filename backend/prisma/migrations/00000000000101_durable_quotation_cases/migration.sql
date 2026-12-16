-- Phase 2.8E.5 - durable quotation case and workflow integration.
--
-- Additive only: no previous migration is rewritten, no row is backfilled, no
-- tenant/capability/permission/grant is enabled and no quotation is executed.
--
-- A quotation case is the durable commercial aggregate. Workflow executions
-- stay owned by the workflow engine and are linked, never absorbed.
--
-- Physical ownership is composite and doubles as a tenancy proof:
--   cases.(tenant_id, citizen_id)          -> citizens.(citizen_tenant_id, id)
--   cases.(tenant_id, conversation_id)     -> conversations.(conversation_tenant_id, id)
--   documents.(tenant_id, case_id)         -> cases.(tenant_id, id)
--   documents.(tenant_id, attachment_id)   -> attachments.(tenant_id, id)
--   fields.(tenant_id, case_id)            -> cases.(tenant_id, id)
--   requests.(tenant_id, case_id)          -> cases.(tenant_id, id)
--   results.(tenant_id, request_id)        -> requests.(tenant_id, id)
--   workflows.(tenant_id, execution_id)    -> workflow_executions.(tenant_id, id)
--
-- Triggers additionally prove that:
--   * a linked document result belongs to the linked attachment and a
--     succeeded job; a linked extraction belongs to the same document chain;
--   * a consolidated field only cites an extraction field of a result already
--     linked to the same case;
--   * case transitions follow the closed state machine and terminal states
--     never reopen;
--   * one logical quotation request is active per case and its pinned input
--     can never change;
--   * results are immutable, always simulated, and match their own request;
--   * commercial evidence is append-only.

CREATE TYPE "quotation_case_status" AS ENUM ('draft', 'collecting_information', 'review_required', 'ready_for_quotation', 'quoting', 'quoted', 'completed', 'cancelled', 'blocked');

CREATE TYPE "quotation_principal_kind" AS ENUM ('human_initiated', 'inbound_customer');

CREATE TYPE "quotation_field_state" AS ENUM ('extracted', 'validated', 'confirmed', 'operator_entered', 'customer_provided', 'ambiguous', 'contradictory', 'missing');

CREATE TYPE "quotation_field_source_kind" AS ENUM ('extraction', 'operator', 'customer', 'system');

CREATE TYPE "quotation_request_status" AS ENUM ('pending', 'running', 'quoted', 'rejected', 'uncertain', 'failed', 'timed_out', 'cancelled');

CREATE TYPE "quotation_outcome_status" AS ENUM ('quoted', 'rejected', 'uncertain');

CREATE TABLE "quotation_cases" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "citizen_id" UUID,
    "conversation_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "principal_kind" "quotation_principal_kind" NOT NULL DEFAULT 'human_initiated',
    "correlation_id" UUID NOT NULL,
    "quotation_type" VARCHAR(40) NOT NULL,
    "schema_id" VARCHAR(64) NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "schema_digest" CHAR(64) NOT NULL,
    "status" "quotation_case_status" NOT NULL DEFAULT 'draft',
    "status_reason" VARCHAR(100),
    "request_hash" CHAR(64) NOT NULL,
    "input_snapshot" JSONB,
    "snapshot_hash" CHAR(64),
    "missing_information" JSONB NOT NULL DEFAULT '[]',
    "readiness" JSONB,
    "readiness_hash" CHAR(64),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "quotation_cases_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "quotation_case_documents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "attachment_id" UUID NOT NULL,
    "processing_result_id" UUID,
    "extraction_result_id" UUID,
    "linked_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quotation_case_documents_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "quotation_case_fields" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "field_name" VARCHAR(64) NOT NULL,
    "field_type" VARCHAR(20) NOT NULL,
    "state" "quotation_field_state" NOT NULL,
    "source_kind" "quotation_field_source_kind" NOT NULL,
    "value" JSONB,
    "normalized_value" JSONB,
    "source_extraction_result_id" UUID,
    "source_extraction_field_id" UUID,
    "provenance" JSONB NOT NULL DEFAULT '{}',
    "review_required" BOOLEAN NOT NULL DEFAULT false,
    "review_reason" VARCHAR(80),
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "decision_reason" VARCHAR(200),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "quotation_case_fields_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "quotation_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "principal_kind" "quotation_principal_kind" NOT NULL DEFAULT 'human_initiated',
    "correlation_id" UUID NOT NULL,
    "schema_id" VARCHAR(64) NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "schema_digest" CHAR(64) NOT NULL,
    "input_snapshot" JSONB NOT NULL,
    "input_hash" CHAR(64) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "adapter_id" VARCHAR(64) NOT NULL,
    "adapter_version" VARCHAR(64) NOT NULL,
    "status" "quotation_request_status" NOT NULL DEFAULT 'pending',
    "attempt_token" UUID,
    "lease_owner" VARCHAR(100),
    "lease_expires_at" TIMESTAMPTZ(6),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "deadline_at" TIMESTAMPTZ(6) NOT NULL,
    "stop_reason" VARCHAR(100),
    "error_code" VARCHAR(80),
    "result" JSONB,
    "result_hash" CHAR(64),
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "quotation_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "quotation_results" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "adapter_id" VARCHAR(64) NOT NULL,
    "adapter_version" VARCHAR(64) NOT NULL,
    "status" "quotation_outcome_status" NOT NULL,
    "simulated" BOOLEAN NOT NULL DEFAULT true,
    "options" JSONB NOT NULL DEFAULT '[]',
    "amounts" JSONB NOT NULL DEFAULT '{}',
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "result_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quotation_results_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "quotation_case_workflows" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "purpose" VARCHAR(32) NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quotation_case_workflows_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "quotation_case_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "event_type" VARCHAR(64) NOT NULL,
    "from_status" "quotation_case_status",
    "to_status" "quotation_case_status" NOT NULL,
    "actor_user_id" UUID,
    "request_id" UUID,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quotation_case_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_quotation_cases_tenant_status" ON "quotation_cases"("tenant_id", "status", "created_at");

CREATE INDEX "idx_quotation_cases_tenant_conversation" ON "quotation_cases"("tenant_id", "conversation_id");

CREATE UNIQUE INDEX "uq_quotation_cases_tenant_id_id" ON "quotation_cases"("tenant_id", "id");

CREATE INDEX "idx_quotation_case_documents_tenant_case" ON "quotation_case_documents"("tenant_id", "case_id");

CREATE INDEX "idx_quotation_case_documents_tenant_extraction" ON "quotation_case_documents"("tenant_id", "extraction_result_id");

CREATE UNIQUE INDEX "uq_quotation_case_documents_tenant_id_id" ON "quotation_case_documents"("tenant_id", "id");

CREATE INDEX "idx_quotation_case_fields_tenant_source" ON "quotation_case_fields"("tenant_id", "source_extraction_result_id");

CREATE UNIQUE INDEX "uq_quotation_case_fields_case_name" ON "quotation_case_fields"("tenant_id", "case_id", "field_name");

CREATE UNIQUE INDEX "uq_quotation_case_fields_tenant_id_id" ON "quotation_case_fields"("tenant_id", "id");

CREATE UNIQUE INDEX "quotation_requests_attempt_token_key" ON "quotation_requests"("attempt_token");

CREATE INDEX "idx_quotation_requests_tenant_case_status" ON "quotation_requests"("tenant_id", "case_id", "status");

CREATE INDEX "idx_quotation_requests_dispatch" ON "quotation_requests"("status", "deadline_at", "created_at");

CREATE UNIQUE INDEX "uq_quotation_requests_tenant_id_id" ON "quotation_requests"("tenant_id", "id");

CREATE UNIQUE INDEX "uq_quotation_requests_idempotency" ON "quotation_requests"("tenant_id", "case_id", "idempotency_key");

CREATE UNIQUE INDEX "quotation_results_request_id_key" ON "quotation_results"("request_id");

CREATE INDEX "idx_quotation_results_tenant_case" ON "quotation_results"("tenant_id", "case_id");

CREATE UNIQUE INDEX "uq_quotation_results_tenant_id_id" ON "quotation_results"("tenant_id", "id");

CREATE UNIQUE INDEX "uq_quotation_results_tenant_request" ON "quotation_results"("tenant_id", "request_id");

CREATE INDEX "idx_quotation_case_workflows_case" ON "quotation_case_workflows"("tenant_id", "case_id");

CREATE UNIQUE INDEX "uq_quotation_case_workflows_execution" ON "quotation_case_workflows"("tenant_id", "execution_id");

CREATE INDEX "idx_quotation_case_events_case" ON "quotation_case_events"("tenant_id", "case_id", "created_at");

CREATE UNIQUE INDEX "uq_quotation_case_events_tenant_id_id" ON "quotation_case_events"("tenant_id", "id");

ALTER TABLE "quotation_cases" ADD CONSTRAINT "quotation_cases_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_cases" ADD CONSTRAINT "quotation_cases_tenant_id_citizen_id_fkey" FOREIGN KEY ("tenant_id", "citizen_id") REFERENCES "citizens"("citizen_tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_cases" ADD CONSTRAINT "quotation_cases_tenant_id_conversation_id_fkey" FOREIGN KEY ("tenant_id", "conversation_id") REFERENCES "conversations"("conversation_tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_cases" ADD CONSTRAINT "quotation_cases_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "quotation_case_documents" ADD CONSTRAINT "quotation_case_documents_tenant_id_case_id_fkey" FOREIGN KEY ("tenant_id", "case_id") REFERENCES "quotation_cases"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "quotation_case_documents" ADD CONSTRAINT "quotation_case_documents_tenant_id_attachment_id_fkey" FOREIGN KEY ("tenant_id", "attachment_id") REFERENCES "attachments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_case_documents" ADD CONSTRAINT "quotation_case_documents_tenant_id_processing_result_id_fkey" FOREIGN KEY ("tenant_id", "processing_result_id") REFERENCES "document_processing_results"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_case_documents" ADD CONSTRAINT "quotation_case_documents_tenant_id_extraction_result_id_fkey" FOREIGN KEY ("tenant_id", "extraction_result_id") REFERENCES "structured_extraction_results"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_case_documents" ADD CONSTRAINT "quotation_case_documents_linked_by_user_id_fkey" FOREIGN KEY ("linked_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "quotation_case_fields" ADD CONSTRAINT "quotation_case_fields_tenant_id_case_id_fkey" FOREIGN KEY ("tenant_id", "case_id") REFERENCES "quotation_cases"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "quotation_case_fields" ADD CONSTRAINT "quotation_case_fields_tenant_id_source_extraction_result_i_fkey" FOREIGN KEY ("tenant_id", "source_extraction_result_id") REFERENCES "structured_extraction_results"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_case_fields" ADD CONSTRAINT "quotation_case_fields_tenant_id_source_extraction_field_id_fkey" FOREIGN KEY ("tenant_id", "source_extraction_field_id") REFERENCES "structured_extraction_fields"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_case_fields" ADD CONSTRAINT "quotation_case_fields_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "quotation_requests" ADD CONSTRAINT "quotation_requests_tenant_id_case_id_fkey" FOREIGN KEY ("tenant_id", "case_id") REFERENCES "quotation_cases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_requests" ADD CONSTRAINT "quotation_requests_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "quotation_results" ADD CONSTRAINT "quotation_results_tenant_id_case_id_fkey" FOREIGN KEY ("tenant_id", "case_id") REFERENCES "quotation_cases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_results" ADD CONSTRAINT "quotation_results_tenant_id_request_id_fkey" FOREIGN KEY ("tenant_id", "request_id") REFERENCES "quotation_requests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_case_workflows" ADD CONSTRAINT "quotation_case_workflows_tenant_id_case_id_fkey" FOREIGN KEY ("tenant_id", "case_id") REFERENCES "quotation_cases"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "quotation_case_workflows" ADD CONSTRAINT "quotation_case_workflows_tenant_id_execution_id_fkey" FOREIGN KEY ("tenant_id", "execution_id") REFERENCES "workflow_executions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "quotation_case_events" ADD CONSTRAINT "quotation_case_events_tenant_id_case_id_fkey" FOREIGN KEY ("tenant_id", "case_id") REFERENCES "quotation_cases"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "quotation_case_events" ADD CONSTRAINT "quotation_case_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
-- ── One active logical quotation request per case ───────────────────────────
CREATE UNIQUE INDEX "uq_quotation_requests_active_case"
  ON "quotation_requests" ("tenant_id", "case_id")
  WHERE "status" IN ('pending', 'running');

CREATE UNIQUE INDEX "uq_quotation_case_documents_case_attachment"
  ON "quotation_case_documents" ("tenant_id", "case_id", "attachment_id");
CREATE UNIQUE INDEX "uq_quotation_case_documents_case_extraction"
  ON "quotation_case_documents" ("tenant_id", "case_id", "extraction_result_id")
  WHERE "extraction_result_id" IS NOT NULL;

-- ── Shape constraints ───────────────────────────────────────────────────────
ALTER TABLE "quotation_cases"
  ADD CONSTRAINT "quotation_cases_shape_check" CHECK (
    "schema_digest" ~ '^[0-9a-f]{64}$'
    AND "request_hash" ~ '^[0-9a-f]{64}$'
    AND ("snapshot_hash" IS NULL OR "snapshot_hash" ~ '^[0-9a-f]{64}$')
    AND ("readiness_hash" IS NULL OR "readiness_hash" ~ '^[0-9a-f]{64}$')
    AND "schema_id" ~ '^[a-z][a-z0-9-]{1,63}$'
    AND "schema_version" BETWEEN 1 AND 1000
    AND "quotation_type" ~ '^[a-z][a-z0-9_]{1,39}$'
    AND "version" >= 1
    AND jsonb_typeof("missing_information") = 'array'
    AND (
      ("status" = 'cancelled' AND "cancelled_at" IS NOT NULL)
      OR ("status" <> 'cancelled' AND "cancelled_at" IS NULL)
    )
    AND (
      ("status" = 'completed' AND "completed_at" IS NOT NULL)
      OR ("status" <> 'completed' AND "completed_at" IS NULL)
    )
  );

ALTER TABLE "quotation_case_documents"
  ADD CONSTRAINT "quotation_case_documents_shape_check" CHECK (
    "extraction_result_id" IS NULL OR "processing_result_id" IS NOT NULL
  );

ALTER TABLE "quotation_case_fields"
  ADD CONSTRAINT "quotation_case_fields_shape_check" CHECK (
    "field_name" ~ '^[a-z][a-zA-Z0-9]{0,63}$'
    AND "version" >= 1
    AND (
      ("source_extraction_result_id" IS NULL AND "source_extraction_field_id" IS NULL)
      OR ("source_extraction_result_id" IS NOT NULL AND "source_extraction_field_id" IS NOT NULL)
    )
    AND (
      "state" NOT IN ('confirmed', 'operator_entered', 'customer_provided', 'validated', 'extracted')
      OR "value" IS NOT NULL
    )
    AND (
      "state" <> 'confirmed'
      OR ("decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL)
    )
  );

ALTER TABLE "quotation_requests"
  ADD CONSTRAINT "quotation_requests_shape_check" CHECK (
    "schema_digest" ~ '^[0-9a-f]{64}$'
    AND "input_hash" ~ '^[0-9a-f]{64}$'
    AND "request_hash" ~ '^[0-9a-f]{64}$'
    AND ("result_hash" IS NULL OR "result_hash" ~ '^[0-9a-f]{64}$')
    AND "schema_id" ~ '^[a-z][a-z0-9-]{1,63}$'
    AND "schema_version" BETWEEN 1 AND 1000
    AND "adapter_id" ~ '^[a-z0-9._-]{1,64}$'
    AND "adapter_version" ~ '^[a-z0-9._-]{1,64}$'
    AND char_length("idempotency_key") BETWEEN 16 AND 128
    AND "attempts" BETWEEN 0 AND "max_attempts"
    AND "max_attempts" BETWEEN 1 AND 10
    AND "deadline_at" > "created_at"
    AND ("status" <> 'running' OR (
      "attempt_token" IS NOT NULL
      AND "lease_owner" IS NOT NULL
      AND "lease_expires_at" IS NOT NULL
      AND "lease_expires_at" <= "deadline_at"
    ))
    AND ("status" <> 'quoted' OR ("result" IS NOT NULL AND "result_hash" IS NOT NULL))
  );

ALTER TABLE "quotation_results"
  ADD CONSTRAINT "quotation_results_simulated_check" CHECK ("simulated"),
  ADD CONSTRAINT "quotation_results_shape_check" CHECK (
    "result_hash" ~ '^[0-9a-f]{64}$'
    AND jsonb_typeof("options") = 'array'
    AND jsonb_typeof("amounts") = 'object'
    AND jsonb_typeof("warnings") = 'array'
    AND jsonb_typeof("evidence") = 'object'
  );

ALTER TABLE "quotation_case_workflows"
  ADD CONSTRAINT "quotation_case_workflows_shape_check" CHECK (
    "purpose" ~ '^[a-z][a-z0-9_]{1,31}$'
  );

ALTER TABLE "quotation_case_events"
  ADD CONSTRAINT "quotation_case_events_shape_check" CHECK (
    "event_type" ~ '^[a-z][a-z0-9_.]{1,63}$'
    AND jsonb_typeof("payload") = 'object'
  );

-- ── Case lifecycle: state machine and terminal states ──────────────────────
CREATE FUNCTION "quotation_cases_guard"() RETURNS trigger AS $$
DECLARE
  allowed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'quotation_case_initial_status_invalid';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.created_at <> OLD.created_at
     OR NEW.schema_id <> OLD.schema_id OR NEW.schema_version <> OLD.schema_version
     OR NEW.schema_digest <> OLD.schema_digest OR NEW.request_hash <> OLD.request_hash
     OR NEW.quotation_type <> OLD.quotation_type THEN
    RAISE EXCEPTION 'quotation_case_identity_immutable';
  END IF;

  IF OLD.status IN ('completed', 'cancelled') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'quotation_case_terminal_status';
  END IF;

  IF NEW.status <> OLD.status THEN
    allowed := (OLD.status, NEW.status) IN (
      ('draft', 'collecting_information'),
      ('draft', 'review_required'),
      ('draft', 'blocked'),
      ('draft', 'cancelled'),
      ('collecting_information', 'review_required'),
      ('collecting_information', 'ready_for_quotation'),
      ('collecting_information', 'blocked'),
      ('collecting_information', 'cancelled'),
      ('review_required', 'collecting_information'),
      ('review_required', 'ready_for_quotation'),
      ('review_required', 'blocked'),
      ('review_required', 'cancelled'),
      ('ready_for_quotation', 'quoting'),
      ('ready_for_quotation', 'review_required'),
      ('ready_for_quotation', 'collecting_information'),
      ('ready_for_quotation', 'blocked'),
      ('ready_for_quotation', 'cancelled'),
      ('quoting', 'quoted'),
      ('quoting', 'review_required'),
      ('quoting', 'blocked'),
      ('quoting', 'cancelled'),
      ('quoted', 'completed'),
      ('quoted', 'cancelled'),
      ('blocked', 'collecting_information'),
      ('blocked', 'review_required'),
      ('blocked', 'cancelled')
    );
    IF NOT allowed THEN
      RAISE EXCEPTION 'quotation_case_transition_invalid:%->%', OLD.status, NEW.status;
    END IF;
  END IF;

  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'quotation_case_version_not_incremented';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "quotation_cases_guard"
  BEFORE INSERT OR UPDATE ON "quotation_cases"
  FOR EACH ROW EXECUTE FUNCTION "quotation_cases_guard"();

-- ── Document references are verified, never copied ─────────────────────────
CREATE FUNCTION "quotation_case_documents_guard"() RETURNS trigger AS $$
DECLARE
  case_status "quotation_case_status";
  processing_attachment uuid;
  processing_status text;
  extraction_attachment uuid;
  extraction_source uuid;
  extraction_status "structured_extraction_result_status";
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.case_id <> OLD.case_id
       OR NEW.attachment_id <> OLD.attachment_id
       OR NEW.processing_result_id IS DISTINCT FROM OLD.processing_result_id
       OR NEW.extraction_result_id IS DISTINCT FROM OLD.extraction_result_id THEN
      RAISE EXCEPTION 'quotation_case_document_identity_immutable';
    END IF;
    RETURN NEW;
  END IF;

  SELECT status INTO case_status FROM quotation_cases
    WHERE tenant_id = NEW.tenant_id AND id = NEW.case_id;
  IF case_status IS NULL THEN
    RAISE EXCEPTION 'quotation_case_not_found';
  END IF;
  IF case_status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'quotation_case_terminal';
  END IF;

  IF NEW.processing_result_id IS NOT NULL THEN
    SELECT r.attachment_id, j.status::text
      INTO processing_attachment, processing_status
      FROM document_processing_results r
      JOIN document_processing_jobs j ON j.id = r.job_id
      WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.processing_result_id;
    IF processing_attachment IS NULL THEN
      RAISE EXCEPTION 'quotation_document_result_not_owned';
    END IF;
    IF processing_attachment <> NEW.attachment_id OR processing_status <> 'succeeded' THEN
      RAISE EXCEPTION 'quotation_document_result_incompatible';
    END IF;
  END IF;

  IF NEW.extraction_result_id IS NOT NULL THEN
    SELECT r.attachment_id, r.source_result_id, r.status
      INTO extraction_attachment, extraction_source, extraction_status
      FROM structured_extraction_results r
      WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.extraction_result_id;
    IF extraction_attachment IS NULL THEN
      RAISE EXCEPTION 'quotation_extraction_not_owned';
    END IF;
    IF extraction_attachment <> NEW.attachment_id
       OR extraction_source <> NEW.processing_result_id
       OR extraction_status NOT IN ('succeeded', 'partial') THEN
      RAISE EXCEPTION 'quotation_extraction_incompatible';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "quotation_case_documents_guard"
  BEFORE INSERT OR UPDATE ON "quotation_case_documents"
  FOR EACH ROW EXECUTE FUNCTION "quotation_case_documents_guard"();

-- ── Consolidated fields keep their extraction provenance ───────────────────
CREATE FUNCTION "quotation_case_fields_guard"() RETURNS trigger AS $$
DECLARE
  field_result uuid;
  linked boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.case_id <> OLD.case_id
       OR NEW.field_name <> OLD.field_name
       OR NEW.source_extraction_result_id IS DISTINCT FROM OLD.source_extraction_result_id
       OR NEW.source_extraction_field_id IS DISTINCT FROM OLD.source_extraction_field_id THEN
      RAISE EXCEPTION 'quotation_field_identity_immutable';
    END IF;
    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'quotation_field_version_not_incremented';
    END IF;
  END IF;

  IF NEW.source_extraction_field_id IS NOT NULL THEN
    SELECT f.result_id INTO field_result
      FROM structured_extraction_fields f
      WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.source_extraction_field_id;
    IF field_result IS NULL OR field_result <> NEW.source_extraction_result_id THEN
      RAISE EXCEPTION 'quotation_field_source_mismatch';
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM quotation_case_documents d
      WHERE d.tenant_id = NEW.tenant_id AND d.case_id = NEW.case_id
        AND d.extraction_result_id = NEW.source_extraction_result_id
    ) INTO linked;
    IF NOT linked THEN
      RAISE EXCEPTION 'quotation_field_source_not_linked_to_case';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "quotation_case_fields_guard"
  BEFORE INSERT OR UPDATE ON "quotation_case_fields"
  FOR EACH ROW EXECUTE FUNCTION "quotation_case_fields_guard"();

-- ── Requests: pinned identity, fenced attempts, one-way terminal state ─────
CREATE FUNCTION "quotation_requests_guard"() RETURNS trigger AS $$
DECLARE
  case_status "quotation_case_status";
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT status INTO case_status FROM quotation_cases
      WHERE tenant_id = NEW.tenant_id AND id = NEW.case_id;
    IF case_status IS NULL THEN
      RAISE EXCEPTION 'quotation_case_not_found';
    END IF;
    IF case_status <> 'quoting' THEN
      RAISE EXCEPTION 'quotation_case_not_quoting';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id OR NEW.case_id <> OLD.case_id
     OR NEW.requested_by_user_id <> OLD.requested_by_user_id
     OR NEW.correlation_id <> OLD.correlation_id
     OR NEW.schema_id <> OLD.schema_id OR NEW.schema_version <> OLD.schema_version
     OR NEW.schema_digest <> OLD.schema_digest
     OR NEW.input_snapshot::text <> OLD.input_snapshot::text
     OR NEW.input_hash <> OLD.input_hash OR NEW.request_hash <> OLD.request_hash
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.adapter_id <> OLD.adapter_id OR NEW.adapter_version <> OLD.adapter_version
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'quotation_request_identity_immutable';
  END IF;

  IF OLD.status IN ('quoted', 'rejected', 'uncertain', 'failed', 'timed_out', 'cancelled')
     AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'quotation_request_terminal_status';
  END IF;

  IF NEW.status = 'running' AND OLD.status <> 'running' THEN
    IF NEW.attempt_token IS NULL OR NEW.attempts <> OLD.attempts + 1 THEN
      RAISE EXCEPTION 'quotation_request_claim_invalid';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "quotation_requests_guard"
  BEFORE INSERT OR UPDATE ON "quotation_requests"
  FOR EACH ROW EXECUTE FUNCTION "quotation_requests_guard"();

-- ── Results are immutable and tied to their own request ────────────────────
CREATE FUNCTION "quotation_results_guard"() RETURNS trigger AS $$
DECLARE
  request_case uuid;
  request_status "quotation_request_status";
  request_adapter text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'quotation_result_immutable';
  END IF;
  SELECT case_id, status, adapter_id INTO request_case, request_status, request_adapter
    FROM quotation_requests
    WHERE tenant_id = NEW.tenant_id AND id = NEW.request_id;
  IF request_case IS NULL OR request_case <> NEW.case_id THEN
    RAISE EXCEPTION 'quotation_result_request_mismatch';
  END IF;
  IF request_status::text <> NEW.status::text THEN
    RAISE EXCEPTION 'quotation_result_status_mismatch';
  END IF;
  IF request_adapter <> NEW.adapter_id THEN
    RAISE EXCEPTION 'quotation_result_adapter_mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "quotation_results_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "quotation_results"
  FOR EACH ROW EXECUTE FUNCTION "quotation_results_guard"();

-- ── Commercial evidence is append-only ─────────────────────────────────────
CREATE FUNCTION "quotation_events_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'quotation_case_event_immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "quotation_case_events_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "quotation_case_events"
  FOR EACH ROW EXECUTE FUNCTION "quotation_events_guard"();
