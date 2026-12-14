-- Phase 2.8D.2B/D/E/F -- durable workflow execution and step runtime.
--
-- Additive only. This migration creates the execution aggregate behind an
-- already published, immutable version:
--
--   workflow_executions      one admitted execution of a published version
--   workflow_step_executions one logical step instance per graph node
--   workflow_step_attempts   one physical claim/lease per try
--
-- It deliberately does NOT create WorkflowWait, no trigger table, no tool
-- invocation and no AI consumer: waits belong to 2.8D.4 and tool execution to
-- 2.8D.3.
--
-- Physical guarantees (never delegated to TypeScript alone):
--   1. explicit tenant ownership on execution, step and attempt;
--   2. an execution can only reference a version of its own definition and
--      tenant (composite FKs);
--   3. the referenced version must be published and the pinned digest must
--      match it (trigger);
--   4. execution identity (tenant, version, digest, principal, actor, input,
--      request hash, idempotency key) is immutable;
--   5. terminal states never return to a non-terminal state;
--   6. a step logical identity is unique per execution and can never be
--      re-typed by a worker;
--   7. attempt numbers are monotonic per step and only one attempt may hold a
--      running lease at a time;
--   8. an attempt can only be confirmed as succeeded when the same
--      transaction persisted the step checkpoint (deferred constraint
--      trigger), and a succeeded step always has a succeeded attempt.
--
-- Operational controls stay default-off: the capability enum value is added
-- but no tenant row is created, and the three execution permissions are
-- catalogue-only (no role, membership or Owner receives them here).

-- New closed enum value for module availability. It is added first and is not
-- referenced by any statement of this migration (PostgreSQL forbids using a
-- freshly added enum value in the same transaction).
ALTER TYPE "tenant_capability_key" ADD VALUE IF NOT EXISTS 'workflows_execution';

CREATE TYPE "workflow_principal_kind" AS ENUM ('human_initiated');
CREATE TYPE "workflow_execution_status" AS ENUM (
  'pending', 'running', 'succeeded', 'failed', 'cancelled', 'revoked', 'blocked'
);
CREATE TYPE "workflow_step_status" AS ENUM (
  'pending', 'ready', 'running', 'succeeded', 'skipped', 'failed', 'blocked', 'cancelled'
);
CREATE TYPE "workflow_step_attempt_status" AS ENUM (
  'running', 'succeeded', 'failed', 'expired', 'abandoned', 'cancelled'
);

-- ── Execution aggregate ───────────────────────────────────────────────────────
CREATE TABLE "workflow_executions" (
  "id"                    UUID NOT NULL,
  "tenant_id"             UUID NOT NULL,
  "definition_id"         UUID NOT NULL,
  "workflow_version_id"   UUID NOT NULL,
  "version_digest"        CHAR(64) NOT NULL,
  "principal_kind"        "workflow_principal_kind" NOT NULL DEFAULT 'human_initiated',
  "initiated_by_user_id"  UUID NOT NULL,
  "trigger_identity"      VARCHAR(64) NOT NULL DEFAULT 'manual',
  "input"                 JSONB NOT NULL,
  "request_hash"          CHAR(64) NOT NULL,
  "idempotency_key"       VARCHAR(128) NOT NULL,
  "correlation_id"        UUID NOT NULL,
  "status"                "workflow_execution_status" NOT NULL DEFAULT 'pending',
  "deadline_at"           TIMESTAMPTZ(6),
  "max_step_attempts"     INTEGER NOT NULL DEFAULT 5,
  "stop_reason"           VARCHAR(100),
  "result"                JSONB,
  "result_hash"           CHAR(64),
  "started_at"            TIMESTAMPTZ(6),
  "finished_at"           TIMESTAMPTZ(6),
  "created_at"            TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"            TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "workflow_executions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_workflow_executions_tenant_id_id"
  ON "workflow_executions" ("tenant_id", "id");
CREATE UNIQUE INDEX "uq_workflow_executions_idempotency"
  ON "workflow_executions" (
    "tenant_id", "initiated_by_user_id", "definition_id", "idempotency_key"
  );
CREATE INDEX "idx_workflow_executions_tenant_status"
  ON "workflow_executions" ("tenant_id", "status", "created_at", "id");
CREATE INDEX "idx_workflow_executions_dispatch"
  ON "workflow_executions" ("status", "created_at", "id");

ALTER TABLE "workflow_executions"
  ADD CONSTRAINT "workflow_executions_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "workflow_executions"
  ADD CONSTRAINT "workflow_executions_initiated_by_user_id_fkey"
  FOREIGN KEY ("initiated_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "workflow_executions"
  ADD CONSTRAINT "workflow_executions_tenant_id_definition_id_fkey"
  FOREIGN KEY ("tenant_id", "definition_id")
  REFERENCES "workflow_definitions"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- The version must belong to the same tenant AND definition. A cross-tenant
-- or cross-definition version is physically impossible.
ALTER TABLE "workflow_executions"
  ADD CONSTRAINT "workflow_executions_version_fkey"
  FOREIGN KEY ("tenant_id", "definition_id", "workflow_version_id")
  REFERENCES "workflow_versions"("tenant_id", "definition_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "workflow_executions"
  ADD CONSTRAINT "workflow_executions_digest_check"
  CHECK ("version_digest" ~ '^[0-9a-f]{64}$');

ALTER TABLE "workflow_executions"
  ADD CONSTRAINT "workflow_executions_request_hash_check"
  CHECK ("request_hash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "workflow_executions"
  ADD CONSTRAINT "workflow_executions_idempotency_check"
  CHECK (char_length("idempotency_key") BETWEEN 1 AND 128);

ALTER TABLE "workflow_executions"
  ADD CONSTRAINT "workflow_executions_budget_check"
  CHECK ("max_step_attempts" BETWEEN 1 AND 20);

ALTER TABLE "workflow_executions"
  ADD CONSTRAINT "workflow_executions_document_check"
  CHECK (
    jsonb_typeof("input") = 'object'
    AND octet_length("input"::text) <= 65536
    AND ("result" IS NULL OR octet_length("result"::text) <= 65536)
  );

ALTER TABLE "workflow_executions"
  ADD CONSTRAINT "workflow_executions_terminal_check"
  CHECK (
    ("status" IN ('pending', 'running') AND "finished_at" IS NULL)
    OR ("status" IN ('succeeded', 'failed', 'cancelled', 'revoked', 'blocked')
        AND "finished_at" IS NOT NULL)
  );

ALTER TABLE "workflow_executions"
  ADD CONSTRAINT "workflow_executions_result_check"
  CHECK (
    ("status" = 'succeeded' AND "result" IS NOT NULL AND "result_hash" IS NOT NULL)
    OR ("status" <> 'succeeded' AND "result" IS NULL AND "result_hash" IS NULL)
  );

-- ── Logical step instances ───────────────────────────────────────────────────
CREATE TABLE "workflow_step_executions" (
  "id"             UUID NOT NULL,
  "tenant_id"      UUID NOT NULL,
  "execution_id"   UUID NOT NULL,
  "step_id"        VARCHAR(64) NOT NULL,
  "step_type"      VARCHAR(32) NOT NULL,
  "status"         "workflow_step_status" NOT NULL DEFAULT 'pending',
  "depends_on"     JSONB NOT NULL DEFAULT '[]',
  "input"          JSONB,
  "input_hash"     CHAR(64),
  "output"         JSONB,
  "output_hash"    CHAR(64),
  "decision"       JSONB,
  "block_reason"   VARCHAR(200),
  "attempt_count"  INTEGER NOT NULL DEFAULT 0,
  "failure_count"  INTEGER NOT NULL DEFAULT 0,
  "max_attempts"   INTEGER NOT NULL DEFAULT 5,
  "started_at"     TIMESTAMPTZ(6),
  "finished_at"    TIMESTAMPTZ(6),
  "created_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"     TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "workflow_step_executions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_workflow_step_executions_tenant_id_id"
  ON "workflow_step_executions" ("tenant_id", "id");
CREATE UNIQUE INDEX "uq_workflow_step_executions_execution_step"
  ON "workflow_step_executions" ("execution_id", "step_id");
CREATE INDEX "idx_workflow_step_executions_execution_status"
  ON "workflow_step_executions" ("execution_id", "status");
CREATE INDEX "idx_workflow_step_executions_claim"
  ON "workflow_step_executions" ("status", "id");

ALTER TABLE "workflow_step_executions"
  ADD CONSTRAINT "workflow_step_executions_tenant_id_execution_id_fkey"
  FOREIGN KEY ("tenant_id", "execution_id")
  REFERENCES "workflow_executions"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "workflow_step_executions"
  ADD CONSTRAINT "workflow_step_executions_step_type_check"
  CHECK ("step_type" IN ('validate_input', 'transform_data', 'condition', 'finish'));

ALTER TABLE "workflow_step_executions"
  ADD CONSTRAINT "workflow_step_executions_dependency_check"
  CHECK (
    jsonb_typeof("depends_on") = 'array'
    AND jsonb_array_length("depends_on") <= 20
  );

ALTER TABLE "workflow_step_executions"
  ADD CONSTRAINT "workflow_step_executions_attempt_check"
  CHECK (
    "attempt_count" >= 0 AND "failure_count" >= 0
    AND "failure_count" <= "attempt_count"
    AND "max_attempts" BETWEEN 1 AND 20
    AND "attempt_count" <= 1000
  );

ALTER TABLE "workflow_step_executions"
  ADD CONSTRAINT "workflow_step_executions_document_check"
  CHECK (
    ("input" IS NULL OR octet_length("input"::text) <= 65536)
    AND ("output" IS NULL OR octet_length("output"::text) <= 65536)
    AND ("decision" IS NULL OR octet_length("decision"::text) <= 8192)
  );

ALTER TABLE "workflow_step_executions"
  ADD CONSTRAINT "workflow_step_executions_terminal_check"
  CHECK (
    ("status" IN ('pending', 'ready', 'running') AND "finished_at" IS NULL)
    OR ("status" IN ('succeeded', 'skipped', 'failed', 'blocked', 'cancelled')
        AND "finished_at" IS NOT NULL)
  );

ALTER TABLE "workflow_step_executions"
  ADD CONSTRAINT "workflow_step_executions_output_check"
  CHECK (
    ("status" = 'succeeded' AND "output" IS NOT NULL AND "output_hash" IS NOT NULL)
    OR ("status" <> 'succeeded')
  );

-- ── Physical attempts ────────────────────────────────────────────────────────
CREATE TABLE "workflow_step_attempts" (
  "id"                UUID NOT NULL,
  "tenant_id"         UUID NOT NULL,
  "execution_id"      UUID NOT NULL,
  "step_execution_id" UUID NOT NULL,
  "attempt_number"    INTEGER NOT NULL,
  "attempt_token"     UUID NOT NULL,
  "worker_id"         VARCHAR(100) NOT NULL,
  "status"            "workflow_step_attempt_status" NOT NULL DEFAULT 'running',
  "claimed_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
  "lease_expires_at"  TIMESTAMPTZ(6) NOT NULL,
  "heartbeat_at"      TIMESTAMPTZ(6),
  "error_code"        VARCHAR(64),
  "error_message"     TEXT,
  "finished_at"       TIMESTAMPTZ(6),
  "created_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "workflow_step_attempts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_workflow_step_attempts_step_number"
  ON "workflow_step_attempts" ("step_execution_id", "attempt_number");
CREATE UNIQUE INDEX "uq_workflow_step_attempts_token"
  ON "workflow_step_attempts" ("attempt_token");
-- At most one live lease per logical step: the physical fence for a claim.
CREATE UNIQUE INDEX "uq_workflow_step_attempts_running"
  ON "workflow_step_attempts" ("step_execution_id")
  WHERE "status" = 'running';
CREATE INDEX "idx_workflow_step_attempts_lease"
  ON "workflow_step_attempts" ("status", "lease_expires_at");

ALTER TABLE "workflow_step_attempts"
  ADD CONSTRAINT "workflow_step_attempts_tenant_id_execution_id_fkey"
  FOREIGN KEY ("tenant_id", "execution_id")
  REFERENCES "workflow_executions"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "workflow_step_attempts"
  ADD CONSTRAINT "workflow_step_attempts_tenant_id_step_id_fkey"
  FOREIGN KEY ("tenant_id", "step_execution_id")
  REFERENCES "workflow_step_executions"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "workflow_step_attempts"
  ADD CONSTRAINT "workflow_step_attempts_number_check"
  CHECK ("attempt_number" >= 1 AND "attempt_number" <= 1000);

ALTER TABLE "workflow_step_attempts"
  ADD CONSTRAINT "workflow_step_attempts_lease_check"
  CHECK ("lease_expires_at" > "claimed_at");

ALTER TABLE "workflow_step_attempts"
  ADD CONSTRAINT "workflow_step_attempts_terminal_check"
  CHECK (
    ("status" = 'running' AND "finished_at" IS NULL)
    OR ("status" <> 'running' AND "finished_at" IS NOT NULL)
  );

-- ── Execution guard: ownership, pinned published version, immutable identity ─
CREATE OR REPLACE FUNCTION "guard_workflow_execution"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  referenced RECORD;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT v."status" AS status, v."digest" AS digest,
           v."tenant_id" AS tenant_id, v."definition_id" AS definition_id
      INTO referenced
      FROM "workflow_versions" v
      WHERE v."id" = NEW."workflow_version_id";
    IF referenced IS NULL
      OR referenced.tenant_id IS DISTINCT FROM NEW."tenant_id"
      OR referenced.definition_id IS DISTINCT FROM NEW."definition_id" THEN
      RAISE EXCEPTION 'Workflow execution references a foreign version'
        USING ERRCODE = '23514';
    END IF;
    IF referenced.status <> 'published' THEN
      RAISE EXCEPTION 'Workflow execution requires a published version'
        USING ERRCODE = '23514';
    END IF;
    IF referenced.digest IS DISTINCT FROM NEW."version_digest" THEN
      RAISE EXCEPTION 'Workflow execution digest does not match its version'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
    OR NEW."definition_id" IS DISTINCT FROM OLD."definition_id"
    OR NEW."workflow_version_id" IS DISTINCT FROM OLD."workflow_version_id"
    OR NEW."version_digest" IS DISTINCT FROM OLD."version_digest"
    OR NEW."principal_kind" IS DISTINCT FROM OLD."principal_kind"
    OR NEW."initiated_by_user_id" IS DISTINCT FROM OLD."initiated_by_user_id"
    OR NEW."trigger_identity" IS DISTINCT FROM OLD."trigger_identity"
    OR NEW."input" IS DISTINCT FROM OLD."input"
    OR NEW."request_hash" IS DISTINCT FROM OLD."request_hash"
    OR NEW."idempotency_key" IS DISTINCT FROM OLD."idempotency_key"
    OR NEW."correlation_id" IS DISTINCT FROM OLD."correlation_id"
    OR NEW."deadline_at" IS DISTINCT FROM OLD."deadline_at"
    OR NEW."max_step_attempts" IS DISTINCT FROM OLD."max_step_attempts" THEN
    RAISE EXCEPTION 'Workflow execution identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" NOT IN ('pending', 'running') THEN
    IF NEW."status" IS DISTINCT FROM OLD."status" THEN
      RAISE EXCEPTION 'Workflow execution % is terminal', OLD."id" USING ERRCODE = '23514';
    END IF;
  END IF;

  IF OLD."result" IS NOT NULL AND NEW."result" IS DISTINCT FROM OLD."result" THEN
    RAISE EXCEPTION 'Workflow execution result is immutable' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER "workflow_executions_guard"
  BEFORE INSERT OR UPDATE ON "workflow_executions"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_execution"();

CREATE OR REPLACE FUNCTION "guard_workflow_execution_delete"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Workflow execution % is durable evidence and cannot be deleted', OLD."id"
    USING ERRCODE = '23514';
END $$;

CREATE TRIGGER "workflow_executions_delete_guard"
  BEFORE DELETE ON "workflow_executions"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_execution_delete"();

-- ── Step guard: logical identity immutable, terminal states final ────────────
CREATE OR REPLACE FUNCTION "guard_workflow_step_execution"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
      OR NEW."execution_id" IS DISTINCT FROM OLD."execution_id"
      OR NEW."step_id" IS DISTINCT FROM OLD."step_id"
      OR NEW."step_type" IS DISTINCT FROM OLD."step_type"
      OR NEW."depends_on" IS DISTINCT FROM OLD."depends_on"
      OR NEW."max_attempts" IS DISTINCT FROM OLD."max_attempts" THEN
      RAISE EXCEPTION 'Workflow step identity is immutable' USING ERRCODE = '23514';
    END IF;

    IF NEW."attempt_count" < OLD."attempt_count"
      OR NEW."failure_count" < OLD."failure_count" THEN
      RAISE EXCEPTION 'Workflow step counters cannot decrease' USING ERRCODE = '23514';
    END IF;

    IF OLD."status" NOT IN ('pending', 'ready', 'running') THEN
      IF NEW."status" IS DISTINCT FROM OLD."status" THEN
        RAISE EXCEPTION 'Workflow step % is terminal', OLD."id" USING ERRCODE = '23514';
      END IF;
      IF NEW."output" IS DISTINCT FROM OLD."output"
        OR NEW."decision" IS DISTINCT FROM OLD."decision" THEN
        RAISE EXCEPTION 'Workflow step checkpoint is immutable once terminal'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER "workflow_step_executions_guard"
  BEFORE UPDATE ON "workflow_step_executions"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_step_execution"();

-- ── Attempt guard: identity and lease evidence immutable ─────────────────────
CREATE OR REPLACE FUNCTION "guard_workflow_step_attempt"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
      OR NEW."execution_id" IS DISTINCT FROM OLD."execution_id"
      OR NEW."step_execution_id" IS DISTINCT FROM OLD."step_execution_id"
      OR NEW."attempt_number" IS DISTINCT FROM OLD."attempt_number"
      OR NEW."attempt_token" IS DISTINCT FROM OLD."attempt_token"
      OR NEW."worker_id" IS DISTINCT FROM OLD."worker_id"
      OR NEW."claimed_at" IS DISTINCT FROM OLD."claimed_at" THEN
      RAISE EXCEPTION 'Workflow attempt identity is immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" <> 'running' AND NEW."status" IS DISTINCT FROM OLD."status" THEN
      RAISE EXCEPTION 'Workflow attempt % is already settled', OLD."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER "workflow_step_attempts_guard"
  BEFORE UPDATE ON "workflow_step_attempts"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_step_attempt"();

-- ── Checkpoint atomicity (deferred) ──────────────────────────────────────────
-- A succeeded attempt and its step checkpoint must commit together; a
-- succeeded step must have a succeeded attempt. This is the physical form of
-- "no duplicate results, no success without a checkpoint".
CREATE OR REPLACE FUNCTION "assert_attempt_checkpoint"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  step RECORD;
BEGIN
  IF NEW."status" = 'succeeded' THEN
    SELECT s."status" AS status, s."output" AS output
      INTO step
      FROM "workflow_step_executions" s
      WHERE s."id" = NEW."step_execution_id";
    IF step IS NULL
      OR step.status <> 'succeeded'
      OR step.output IS NULL THEN
      RAISE EXCEPTION 'Attempt % succeeded without a persisted step checkpoint', NEW."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "workflow_step_attempts_checkpoint"
  AFTER INSERT OR UPDATE ON "workflow_step_attempts"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "assert_attempt_checkpoint"();

CREATE OR REPLACE FUNCTION "assert_step_has_succeeded_attempt"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."status" = 'succeeded' AND NOT EXISTS (
    SELECT 1 FROM "workflow_step_attempts" a
    WHERE a."step_execution_id" = NEW."id" AND a."status" = 'succeeded'
  ) THEN
    RAISE EXCEPTION 'Workflow step % succeeded without a succeeded attempt', NEW."id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "workflow_step_executions_checkpoint"
  AFTER INSERT OR UPDATE ON "workflow_step_executions"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "assert_step_has_succeeded_attempt"();

-- ── Execution permission catalogue (no grant) ───────────────────────────────
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" IN (
      'tenant.workflows.execution.start',
      'tenant.workflows.execution.read',
      'tenant.workflows.execution.cancel'
    )
    AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'Workflow execution permission exists with incompatible scope; inspect before migration';
  END IF;
END
$$;

INSERT INTO "permissions"
  ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
VALUES
  (gen_random_uuid(), 'Start workflow executions',
   'tenant.workflows.execution.start', 'tenant',
   'Admit a durable execution of a published tenant workflow version. Never grants step types that are blocked.',
   TRUE, TRUE, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Read workflow executions',
   'tenant.workflows.execution.read', 'tenant',
   'Read tenant-owned workflow executions, their steps and authorized results.',
   TRUE, TRUE, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Cancel workflow executions',
   'tenant.workflows.execution.cancel', 'tenant',
   'Request cancellation of a tenant-owned workflow execution. Does not reverse confirmed results.',
   TRUE, TRUE, CURRENT_TIMESTAMP)
ON CONFLICT ("slug") DO NOTHING;
