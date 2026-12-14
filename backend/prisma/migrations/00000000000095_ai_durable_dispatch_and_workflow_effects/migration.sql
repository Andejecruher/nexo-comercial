-- Phase 2.8D.3B/E/F -- durable AI dispatch, workflow/AI linkage and effect
-- receipts.
--
-- Additive only. It never rewrites a previous migration, never backfills rows
-- and never enables a tenant, capability or grant.
--
--   1. ai_runs can exist as `pending` admission (no lease, no attempt token).
--      A worker claims it exclusively; no `running` row is unclaimed work.
--   2. workflow_step_executions.ai_run_id is the durable, immutable link to the
--      single child AiRun of an `ai_execution` step.
--   3. workflow_step_effects is the durable receipt of one logical domain
--      effect: stable identity across attempts, confirmed/uncertain/
--      incompatible outcomes and no automatic retry.
--   4. Physical guards keep identity immutable and forbid reviving a settled
--      receipt or run.

-- ── 1. AI run dispatch shape ──────────────────────────────────────────────────
ALTER TABLE "ai_runs" ADD COLUMN "dispatch_attempts" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "ai_runs" DROP CONSTRAINT "ai_runs_execution_coherent";
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_execution_coherent" CHECK (
  (principal_kind IS NULL AND source_message_id IS NULL AND configuration_digest IS NULL
    AND policy_identity IS NULL AND deadline IS NULL AND lease_until IS NULL
    AND attempt_token IS NULL AND stop_reason IS NULL AND max_tool_calls IS NULL
    AND actor_user_id IS NULL)
  OR (principal_kind = 'historical_compat' AND actor_user_id IS NULL
    AND source_message_id IS NOT NULL AND configuration_digest IS NOT NULL
    AND configuration_digest ~ '^[0-9a-f]{64}$' AND policy_identity IS NOT NULL
    AND deadline IS NOT NULL AND deadline > created_at
    AND max_tool_calls IS NOT NULL AND max_tool_calls >= 0
    AND tool_calls_count BETWEEN 0 AND max_tool_calls
    AND steps BETWEEN 0 AND max_steps AND dispatch_attempts >= 0
    AND (
      (attempt_token IS NULL AND lease_until IS NULL
        AND status::text IN ('pending', 'skipped', 'failed'))
      OR (attempt_token IS NOT NULL AND lease_until IS NOT NULL
        AND lease_until <= deadline
        AND status::text IN ('running', 'completed', 'failed', 'skipped'))
    ))
  OR (principal_kind = 'human_initiated' AND actor_user_id IS NOT NULL
    AND source_message_id IS NOT NULL AND configuration_digest IS NOT NULL
    AND configuration_digest ~ '^[0-9a-f]{64}$' AND policy_identity IS NOT NULL
    AND deadline IS NOT NULL AND deadline > created_at
    AND max_tool_calls IS NOT NULL AND max_tool_calls >= 0
    AND tool_calls_count BETWEEN 0 AND max_tool_calls
    AND steps BETWEEN 0 AND max_steps AND dispatch_attempts >= 0
    AND (
      (attempt_token IS NULL AND lease_until IS NULL
        AND status::text IN ('pending', 'skipped', 'failed'))
      OR (attempt_token IS NOT NULL AND lease_until IS NOT NULL
        AND lease_until <= deadline
        AND status::text IN ('running', 'completed', 'failed', 'skipped'))
    ))
);

-- Discovery of pending work never scans settled runs.
CREATE INDEX "idx_ai_runs_dispatch" ON "ai_runs" ("created_at", "id")
  WHERE "status" = 'pending';

-- A run is claimed exactly once per attempt. The transition guard below makes
-- the state machine physical instead of a TypeScript convention.
CREATE OR REPLACE FUNCTION "guard_ai_run_dispatch"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."dispatch_attempts" < OLD."dispatch_attempts" THEN
    RAISE EXCEPTION 'AI run dispatch attempts cannot decrease' USING ERRCODE = '23514';
  END IF;

  IF NEW."status" = OLD."status" THEN
    IF OLD."status" = 'pending'
      AND (NEW."attempt_token" IS DISTINCT FROM OLD."attempt_token"
        OR NEW."lease_until" IS DISTINCT FROM OLD."lease_until") THEN
      RAISE EXCEPTION 'AI run lease requires a claimed status' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status"::text IN ('completed', 'failed', 'skipped') THEN
    RAISE EXCEPTION 'AI run is terminal' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'pending' THEN
    IF NEW."status" = 'running' THEN
      IF NEW."attempt_token" IS NULL OR NEW."lease_until" IS NULL
        OR NEW."dispatch_attempts" <> OLD."dispatch_attempts" + 1 THEN
        RAISE EXCEPTION 'AI run claim requires a token, lease and one dispatch attempt'
          USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status"::text IN ('skipped', 'failed') THEN
      IF NEW."attempt_token" IS NOT NULL OR NEW."lease_until" IS NOT NULL THEN
        RAISE EXCEPTION 'Unclaimed AI run cannot keep a lease' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'Invalid AI run transition from pending' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- running -> pending is the only recovery transition, and only when no tool
  -- invocation was ever recorded for this run (a recorded invocation is
  -- evidence that must not be silently replayed from a new model answer).
  IF NEW."status" = 'pending' THEN
    IF NEW."attempt_token" IS NOT NULL OR NEW."lease_until" IS NOT NULL THEN
      RAISE EXCEPTION 'Recovered AI run must release its lease' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM "ai_tool_calls" c WHERE c."run_id" = OLD."id") THEN
      RAISE EXCEPTION 'AI run with tool invocations cannot return to pending'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status"::text NOT IN ('completed', 'failed', 'skipped') THEN
    RAISE EXCEPTION 'Invalid AI run transition from running' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "ai_runs_dispatch_guard"
  BEFORE UPDATE ON "ai_runs"
  FOR EACH ROW EXECUTE FUNCTION "guard_ai_run_dispatch"();

-- ── 2. Workflow step -> child AiRun ───────────────────────────────────────────
ALTER TABLE "workflow_step_executions" ADD COLUMN "ai_run_id" UUID;
CREATE UNIQUE INDEX "uq_workflow_step_executions_ai_run"
  ON "workflow_step_executions" ("ai_run_id");

ALTER TABLE "workflow_step_executions"
  ADD CONSTRAINT "workflow_step_executions_ai_run_id_fkey"
  FOREIGN KEY ("ai_run_id") REFERENCES "ai_runs"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

-- The 2.8D.2 guard treated every status outside pending/ready/running as
-- terminal. `waiting` is internal coordination and must become ready again;
-- `uncertain` is terminal and must never be revived automatically.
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

    IF OLD."ai_run_id" IS NOT NULL AND NEW."ai_run_id" IS DISTINCT FROM OLD."ai_run_id" THEN
      RAISE EXCEPTION 'Workflow step AI run link is immutable' USING ERRCODE = '23514';
    END IF;

    IF NEW."attempt_count" < OLD."attempt_count"
      OR NEW."failure_count" < OLD."failure_count" THEN
      RAISE EXCEPTION 'Workflow step counters cannot decrease' USING ERRCODE = '23514';
    END IF;

    IF OLD."status"::text NOT IN ('pending', 'ready', 'running', 'waiting') THEN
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

-- A step may only be linked to a run of its own tenant, initiated by the same
-- actor as the parent execution, and only an ai_execution step may own a run.
CREATE OR REPLACE FUNCTION "guard_workflow_step_ai_run"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."ai_run_id" IS DISTINCT FROM OLD."ai_run_id"
    AND NEW."ai_run_id" IS NOT NULL THEN
    IF OLD."ai_run_id" IS NOT NULL THEN
      RAISE EXCEPTION 'Workflow step AI run link is immutable' USING ERRCODE = '23514';
    END IF;
    IF NEW."step_type" <> 'ai_execution' THEN
      RAISE EXCEPTION 'Only an ai_execution step can own an AI run' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM "ai_runs" r
      JOIN "conversations" c ON c."id" = r."conversation_id"
      JOIN "workflow_executions" e ON e."id" = NEW."execution_id"
      WHERE r."id" = NEW."ai_run_id"
        AND c."conversation_tenant_id" = NEW."tenant_id"
        AND r."principal_kind" = 'human_initiated'
        AND r."actor_user_id" = e."initiated_by_user_id"
    ) THEN
      RAISE EXCEPTION 'Workflow step AI run is outside the parent authority'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "workflow_step_executions_ai_run_guard"
  BEFORE UPDATE OF "ai_run_id" ON "workflow_step_executions"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_step_ai_run"();

-- 2.8D.3 integrates ai_execution and domain_tool. wait_for_event (2.8D.4) and
-- external_tool stay physically rejected.
ALTER TABLE "workflow_step_executions"
  DROP CONSTRAINT "workflow_step_executions_step_type_check";
ALTER TABLE "workflow_step_executions"
  ADD CONSTRAINT "workflow_step_executions_step_type_check"
  CHECK ("step_type" IN (
    'validate_input', 'transform_data', 'condition', 'ai_execution', 'domain_tool', 'finish'
  ));

-- `waiting` holds no claim and is not terminal; `uncertain` is terminal.
ALTER TABLE "workflow_step_executions"
  DROP CONSTRAINT "workflow_step_executions_terminal_check";
ALTER TABLE "workflow_step_executions"
  ADD CONSTRAINT "workflow_step_executions_terminal_check"
  CHECK (
    ("status" IN ('pending', 'ready', 'running', 'waiting') AND "finished_at" IS NULL)
    OR ("status" IN ('succeeded', 'skipped', 'failed', 'blocked', 'cancelled', 'uncertain')
        AND "finished_at" IS NOT NULL)
  );

-- ── 3. Durable effect receipts ────────────────────────────────────────────────
CREATE TYPE "workflow_effect_status" AS ENUM ('running', 'confirmed', 'uncertain', 'incompatible');

CREATE TABLE "workflow_step_effects" (
  "id"                 UUID NOT NULL,
  "tenant_id"          UUID NOT NULL,
  "execution_id"       UUID NOT NULL,
  "step_execution_id"  UUID NOT NULL,
  "step_id"            VARCHAR(64) NOT NULL,
  "operation"          VARCHAR(64) NOT NULL,
  "invocation_ordinal" INTEGER NOT NULL DEFAULT 1,
  "resource_identity"  VARCHAR(255) NOT NULL,
  "request_hash"       CHAR(64) NOT NULL,
  "status"             "workflow_effect_status" NOT NULL DEFAULT 'running',
  "attempt_token"      UUID,
  "result"             JSONB,
  "result_hash"        CHAR(64),
  "error_code"         VARCHAR(64),
  "created_at"         TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"         TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at"        TIMESTAMPTZ(6),
  CONSTRAINT "workflow_step_effects_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_workflow_step_effects_identity"
  ON "workflow_step_effects" ("execution_id", "step_id", "operation", "invocation_ordinal");
CREATE INDEX "idx_workflow_step_effects_tenant_status"
  ON "workflow_step_effects" ("tenant_id", "status");
CREATE INDEX "idx_workflow_step_effects_step"
  ON "workflow_step_effects" ("step_execution_id");

ALTER TABLE "workflow_step_effects"
  ADD CONSTRAINT "workflow_step_effects_tenant_id_execution_id_fkey"
  FOREIGN KEY ("tenant_id", "execution_id")
  REFERENCES "workflow_executions"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "workflow_step_effects"
  ADD CONSTRAINT "workflow_step_effects_tenant_id_step_id_fkey"
  FOREIGN KEY ("tenant_id", "step_execution_id")
  REFERENCES "workflow_step_executions"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE OR REPLACE FUNCTION "guard_workflow_step_effect"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'running' OR NEW."attempt_token" IS NULL
      OR NEW."finished_at" IS NOT NULL OR NEW."result" IS NOT NULL THEN
      RAISE EXCEPTION 'Effect receipt starts running with an attempt token'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
    OR NEW."execution_id" IS DISTINCT FROM OLD."execution_id"
    OR NEW."step_execution_id" IS DISTINCT FROM OLD."step_execution_id"
    OR NEW."step_id" IS DISTINCT FROM OLD."step_id"
    OR NEW."operation" IS DISTINCT FROM OLD."operation"
    OR NEW."invocation_ordinal" IS DISTINCT FROM OLD."invocation_ordinal"
    OR NEW."resource_identity" IS DISTINCT FROM OLD."resource_identity"
    OR NEW."request_hash" IS DISTINCT FROM OLD."request_hash"
    OR NEW."attempt_token" IS DISTINCT FROM OLD."attempt_token"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'Effect identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" <> 'running' AND NEW."status" IS DISTINCT FROM OLD."status" THEN
    RAISE EXCEPTION 'Effect receipt is already settled' USING ERRCODE = '23514';
  END IF;

  IF NEW."status" = 'confirmed' THEN
    IF NEW."result" IS NULL OR NEW."result_hash" IS NULL
      OR NEW."attempt_token" IS NULL OR NEW."finished_at" IS NULL THEN
      RAISE EXCEPTION 'Confirmed effect requires result, hash, token and timestamp'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."status" IN ('uncertain', 'incompatible') THEN
    IF NEW."finished_at" IS NULL OR NEW."error_code" IS NULL THEN
      RAISE EXCEPTION 'Unsettled effect outcome requires evidence' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER "workflow_step_effects_guard"
  BEFORE INSERT OR UPDATE ON "workflow_step_effects"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_step_effect"();
