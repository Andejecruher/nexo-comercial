-- Phase 2.8D.4A/B -- durable workflow waits, durable event inbox and
-- authorized resume.
--
-- Additive only. It never rewrites a previous migration, never backfills rows
-- and never enables a tenant, capability, trigger or grant.
--
--   workflow_event_catalog  closed catalogue of admissible business events
--   workflow_event_inbox    durable event record (transport, never authority)
--   workflow_waits          one external wait of one logical step
--
-- Physical guarantees (never delegated to TypeScript alone):
--   1. explicit tenant ownership on every wait and event;
--   2. a wait can only reference a step of its own execution and tenant
--      (composite FKs) and that step must be a `wait_for_event` step;
--   3. at most one active wait per logical step (partial unique index);
--   4. event type and resource kind must exist in the enabled catalogue;
--   5. a wait can never outlive its execution deadline;
--   6. wait identity and a consumed event are immutable; terminal waits never
--      return to `waiting` (guard trigger);
--   7. an event is consumed by at most one wait and can never be un-consumed;
--   8. a consumed wait and its succeeded step checkpoint commit together
--      (deferred constraint triggers).
--
-- Operational controls stay default-off: `tenant.workflows.execution.resume`
-- is catalogue-only (no role, membership or Owner receives it here) and no
-- autonomous trigger is created.

-- ── Closed vocabularies ──────────────────────────────────────────────────────
CREATE TYPE "workflow_wait_status" AS ENUM (
  'waiting', 'consumed', 'expired', 'cancelled', 'revoked'
);
CREATE TYPE "workflow_event_status" AS ENUM ('pending', 'consumed', 'rejected');

-- ── Closed event catalogue ───────────────────────────────────────────────────
-- A definition may only name an event that exists here. `blocked` entries are
-- recognised but have no authorized producer yet: recognising an event is not
-- enabling it.
CREATE TABLE "workflow_event_catalog" (
  "event_type"      VARCHAR(100) NOT NULL,
  "resource_kind"   VARCHAR(32)  NOT NULL,
  "producer"        VARCHAR(64)  NOT NULL,
  "status"          VARCHAR(16)  NOT NULL,
  "manual_resume"   BOOLEAN      NOT NULL DEFAULT FALSE,
  "payload_schema"  JSONB        NOT NULL,
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "workflow_event_catalog_pkey" PRIMARY KEY ("event_type"),
  CONSTRAINT "workflow_event_catalog_status_check"
    CHECK ("status" IN ('enabled', 'blocked')),
  CONSTRAINT "workflow_event_catalog_resource_kind_check"
    CHECK ("resource_kind" IN ('conversation')),
  CONSTRAINT "workflow_event_catalog_manual_check"
    CHECK (NOT "manual_resume" OR "status" = 'enabled')
);

INSERT INTO "workflow_event_catalog"
  ("event_type", "resource_kind", "producer", "status", "manual_resume", "payload_schema")
VALUES
  ('customer.information_provided', 'conversation', 'manual_resume', 'enabled', TRUE,
   '{"type":"object","properties":{"text":{"type":"string","maxLength":4000}},"required":["text"],"additionalProperties":false}'::jsonb),
  ('conversation.message_received', 'conversation', 'inbound_provider', 'blocked', FALSE,
   '{"type":"object","properties":{"messageId":{"type":"string","maxLength":64},"text":{"type":"string","maxLength":4000}},"required":["messageId"],"additionalProperties":false}'::jsonb)
ON CONFLICT ("event_type") DO NOTHING;

-- ── Durable event record ────────────────────────────────────────────────────
-- An event is durable transport evidence. Owning it never grants a workflow
-- authority: resume revalidates the tenant, the principal and the resource.
CREATE TABLE "workflow_event_inbox" (
  "id"                UUID NOT NULL,
  "tenant_id"         UUID NOT NULL,
  "event_type"        VARCHAR(100) NOT NULL,
  "resource_kind"     VARCHAR(32)  NOT NULL,
  "resource_id"       UUID NOT NULL,
  "producer"          VARCHAR(64)  NOT NULL,
  "occurred_at"       TIMESTAMPTZ(6) NOT NULL,
  "recorded_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
  "external_event_id" VARCHAR(255),
  "correlation_id"    UUID,
  "payload"           JSONB NOT NULL,
  "payload_hash"      CHAR(64) NOT NULL,
  "status"            "workflow_event_status" NOT NULL DEFAULT 'pending',
  "consumed_by_wait_id" UUID,
  "consumed_at"       TIMESTAMPTZ(6),
  "rejected_at"       TIMESTAMPTZ(6),
  "rejection_reason"  VARCHAR(100),
  CONSTRAINT "workflow_event_inbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "workflow_event_inbox_payload_hash_check"
    CHECK ("payload_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "workflow_event_inbox_resource_kind_check"
    CHECK ("resource_kind" IN ('conversation')),
  CONSTRAINT "workflow_event_inbox_consistency_check" CHECK (
    ("status" = 'pending' AND "consumed_by_wait_id" IS NULL AND "consumed_at" IS NULL
      AND "rejected_at" IS NULL AND "rejection_reason" IS NULL)
    OR ("status" = 'consumed' AND "consumed_by_wait_id" IS NOT NULL AND "consumed_at" IS NOT NULL
      AND "rejected_at" IS NULL AND "rejection_reason" IS NULL)
    OR ("status" = 'rejected' AND "consumed_by_wait_id" IS NULL AND "consumed_at" IS NULL
      AND "rejected_at" IS NOT NULL AND "rejection_reason" IS NOT NULL)
  )
);

CREATE UNIQUE INDEX "uq_workflow_event_inbox_tenant_id_id"
  ON "workflow_event_inbox" ("tenant_id", "id");
CREATE UNIQUE INDEX "uq_workflow_event_inbox_external"
  ON "workflow_event_inbox" ("tenant_id", "producer", "external_event_id")
  WHERE "external_event_id" IS NOT NULL;
CREATE UNIQUE INDEX "uq_workflow_event_inbox_consumed_wait"
  ON "workflow_event_inbox" ("consumed_by_wait_id")
  WHERE "consumed_by_wait_id" IS NOT NULL;
CREATE INDEX "idx_workflow_event_inbox_match"
  ON "workflow_event_inbox" ("tenant_id", "event_type", "resource_kind", "resource_id", "occurred_at", "id")
  WHERE "status" = 'pending';
CREATE INDEX "idx_workflow_event_inbox_retention"
  ON "workflow_event_inbox" ("recorded_at", "id");

ALTER TABLE "workflow_event_inbox"
  ADD CONSTRAINT "workflow_event_inbox_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "workflow_event_inbox"
  ADD CONSTRAINT "workflow_event_inbox_event_type_fkey"
  FOREIGN KEY ("event_type") REFERENCES "workflow_event_catalog"("event_type")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

-- An event resource is tenant-owned: a payload cannot name another tenant's
-- conversation and have it stored as this tenant's event.
CREATE OR REPLACE FUNCTION "guard_workflow_event_insert"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."resource_kind" = 'conversation' AND NOT EXISTS (
    SELECT 1 FROM "conversations" c
    WHERE c."id" = NEW."resource_id" AND c."conversation_tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'Workflow event resource is not tenant-owned' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "workflow_event_inbox_insert_guard"
  BEFORE INSERT ON "workflow_event_inbox"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_event_insert"();

-- ── Durable wait ────────────────────────────────────────────────────────────
CREATE TABLE "workflow_waits" (
  "id"                  UUID NOT NULL,
  "tenant_id"           UUID NOT NULL,
  "execution_id"        UUID NOT NULL,
  "step_execution_id"   UUID NOT NULL,
  "step_id"             VARCHAR(64) NOT NULL,
  "event_type"          VARCHAR(100) NOT NULL,
  "resource_kind"       VARCHAR(32)  NOT NULL,
  "resource_id"         UUID NOT NULL,
  "correlation_key"     CHAR(64) NOT NULL,
  "expected_schema"     JSONB NOT NULL,
  "not_before_at"       TIMESTAMPTZ(6) NOT NULL,
  "status"              "workflow_wait_status" NOT NULL DEFAULT 'waiting',
  "consumed_event_id"   UUID,
  "payload"             JSONB,
  "payload_hash"        CHAR(64),
  "stop_reason"         VARCHAR(100),
  "resumed_by_user_id"  UUID,
  "created_at"          TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
  "expires_at"          TIMESTAMPTZ(6) NOT NULL,
  "consumed_at"         TIMESTAMPTZ(6),
  "updated_at"          TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "workflow_waits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "workflow_waits_correlation_check" CHECK ("correlation_key" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "workflow_waits_payload_hash_check"
    CHECK ("payload_hash" IS NULL OR "payload_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "workflow_waits_window_check"
    CHECK ("expires_at" > "created_at" AND "not_before_at" <= "expires_at"),
  CONSTRAINT "workflow_waits_resource_kind_check"
    CHECK ("resource_kind" IN ('conversation')),
  CONSTRAINT "workflow_waits_state_check" CHECK (
    ("status" = 'waiting' AND "consumed_event_id" IS NULL AND "consumed_at" IS NULL
      AND "payload" IS NULL AND "payload_hash" IS NULL AND "stop_reason" IS NULL)
    OR ("status" = 'consumed' AND "consumed_event_id" IS NOT NULL AND "consumed_at" IS NOT NULL
      AND "payload" IS NOT NULL AND "payload_hash" IS NOT NULL AND "stop_reason" IS NULL)
    OR ("status" IN ('expired', 'cancelled', 'revoked') AND "consumed_event_id" IS NULL
      AND "consumed_at" IS NULL AND "payload" IS NULL AND "payload_hash" IS NULL
      AND "stop_reason" IS NOT NULL)
  )
);

CREATE UNIQUE INDEX "uq_workflow_waits_tenant_id_id"
  ON "workflow_waits" ("tenant_id", "id");
-- One active wait per logical step. A retry never creates a second live wait.
CREATE UNIQUE INDEX "uq_workflow_waits_active_step"
  ON "workflow_waits" ("step_execution_id")
  WHERE "status" = 'waiting';
CREATE UNIQUE INDEX "uq_workflow_waits_correlation"
  ON "workflow_waits" ("tenant_id", "correlation_key");
CREATE INDEX "idx_workflow_waits_execution"
  ON "workflow_waits" ("tenant_id", "execution_id", "status");
CREATE INDEX "idx_workflow_waits_expiry"
  ON "workflow_waits" ("expires_at", "id")
  WHERE "status" = 'waiting';
CREATE INDEX "idx_workflow_waits_match"
  ON "workflow_waits" ("tenant_id", "event_type", "resource_kind", "resource_id", "created_at")
  WHERE "status" = 'waiting';

ALTER TABLE "workflow_waits"
  ADD CONSTRAINT "workflow_waits_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "workflow_waits"
  ADD CONSTRAINT "workflow_waits_execution_fkey"
  FOREIGN KEY ("tenant_id", "execution_id")
  REFERENCES "workflow_executions"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "workflow_waits"
  ADD CONSTRAINT "workflow_waits_step_fkey"
  FOREIGN KEY ("tenant_id", "step_execution_id")
  REFERENCES "workflow_step_executions"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "workflow_waits"
  ADD CONSTRAINT "workflow_waits_event_type_fkey"
  FOREIGN KEY ("event_type") REFERENCES "workflow_event_catalog"("event_type")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflow_waits"
  ADD CONSTRAINT "workflow_waits_consumed_event_fkey"
  FOREIGN KEY ("tenant_id", "consumed_event_id")
  REFERENCES "workflow_event_inbox"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "workflow_waits"
  ADD CONSTRAINT "workflow_waits_resumed_by_fkey"
  FOREIGN KEY ("resumed_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflow_event_inbox"
  ADD CONSTRAINT "workflow_event_inbox_consumed_wait_fkey"
  FOREIGN KEY ("tenant_id", "consumed_by_wait_id")
  REFERENCES "workflow_waits"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ── Guard: wait creation ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION "guard_workflow_wait_insert"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  step RECORD;
  execution RECORD;
  catalog RECORD;
BEGIN
  SELECT s."execution_id", s."tenant_id", s."step_type"
    INTO step
    FROM "workflow_step_executions" s
    WHERE s."id" = NEW."step_execution_id";
  IF step IS NULL
    OR step."execution_id" <> NEW."execution_id"
    OR step."tenant_id" <> NEW."tenant_id" THEN
    RAISE EXCEPTION 'Workflow wait step is outside its execution' USING ERRCODE = '23514';
  END IF;
  IF step."step_type" <> 'wait_for_event' THEN
    RAISE EXCEPTION 'Workflow wait requires a wait_for_event step' USING ERRCODE = '23514';
  END IF;

  SELECT e."status", e."deadline_at" INTO execution
    FROM "workflow_executions" e WHERE e."id" = NEW."execution_id";
  IF execution IS NULL OR execution."status"::text NOT IN ('pending', 'running') THEN
    RAISE EXCEPTION 'Workflow wait requires a live execution' USING ERRCODE = '23514';
  END IF;
  -- A wait never outlives the execution deadline and never extends it.
  IF execution."deadline_at" IS NOT NULL AND NEW."expires_at" > execution."deadline_at" THEN
    RAISE EXCEPTION 'Workflow wait exceeds the execution deadline' USING ERRCODE = '23514';
  END IF;

  SELECT c."resource_kind", c."status" INTO catalog
    FROM "workflow_event_catalog" c WHERE c."event_type" = NEW."event_type";
  IF catalog IS NULL
    OR catalog."status" <> 'enabled'
    OR catalog."resource_kind" <> NEW."resource_kind" THEN
    RAISE EXCEPTION 'Workflow wait event is not admissible' USING ERRCODE = '23514';
  END IF;

  -- The waited resource must be the conversation bound to this execution by
  -- its source message. A UUID in a payload is never a resource grant.
  IF NOT EXISTS (
    SELECT 1
    FROM "workflow_executions" e
    JOIN "messages" m
      ON m."tenant_id" = e."tenant_id"
     AND m."id" = COALESCE(
           CASE WHEN (e."input"->>'sourceMessageId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN (e."input"->>'sourceMessageId')::uuid END,
           CASE WHEN (e."input"->>'messageId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN (e."input"->>'messageId')::uuid END)
    JOIN "conversations" c ON c."id" = m."conversation_id"
    WHERE e."id" = NEW."execution_id"
      AND c."id" = NEW."resource_id"
      AND c."conversation_tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'Workflow wait resource is outside the execution binding'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "workflow_waits_insert_guard"
  BEFORE INSERT ON "workflow_waits"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_wait_insert"();

-- ── Guard: wait state machine is one-way ────────────────────────────────────
CREATE OR REPLACE FUNCTION "guard_workflow_wait_update"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
    OR NEW."execution_id" IS DISTINCT FROM OLD."execution_id"
    OR NEW."step_execution_id" IS DISTINCT FROM OLD."step_execution_id"
    OR NEW."step_id" IS DISTINCT FROM OLD."step_id"
    OR NEW."event_type" IS DISTINCT FROM OLD."event_type"
    OR NEW."resource_kind" IS DISTINCT FROM OLD."resource_kind"
    OR NEW."resource_id" IS DISTINCT FROM OLD."resource_id"
    OR NEW."correlation_key" IS DISTINCT FROM OLD."correlation_key"
    OR NEW."expected_schema" IS DISTINCT FROM OLD."expected_schema"
    OR NEW."not_before_at" IS DISTINCT FROM OLD."not_before_at"
    OR NEW."expires_at" IS DISTINCT FROM OLD."expires_at"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'Workflow wait identity is immutable' USING ERRCODE = '23514';
  END IF;

  -- A terminal wait is evidence: no field may change, including stop_reason.
  IF OLD."status" <> 'waiting' THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'Workflow wait % is terminal', OLD."id" USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status" = 'waiting' THEN
    IF NEW."consumed_event_id" IS NOT NULL OR NEW."consumed_at" IS NOT NULL
      OR NEW."payload" IS NOT NULL OR NEW."payload_hash" IS NOT NULL
      OR NEW."stop_reason" IS NOT NULL OR NEW."resumed_by_user_id" IS NOT NULL THEN
      RAISE EXCEPTION 'Waiting workflow wait cannot carry an outcome' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status" = 'consumed' THEN
    IF NEW."consumed_event_id" IS NULL OR NEW."consumed_at" IS NULL
      OR NEW."payload" IS NULL OR NEW."payload_hash" IS NULL THEN
      RAISE EXCEPTION 'Consumed workflow wait requires event, payload and timestamp'
        USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM "workflow_event_inbox" ev
      WHERE ev."id" = NEW."consumed_event_id"
        AND ev."tenant_id" = NEW."tenant_id"
        AND ev."event_type" = NEW."event_type"
        AND ev."resource_kind" = NEW."resource_kind"
        AND ev."resource_id" = NEW."resource_id"
        AND ev."consumed_by_wait_id" = NEW."id"
        AND ev."status" = 'consumed'
    ) THEN
      RAISE EXCEPTION 'Consumed workflow wait requires its consumed event'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."stop_reason" IS NULL THEN
    RAISE EXCEPTION 'Terminal workflow wait requires a stop reason' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "workflow_waits_update_guard"
  BEFORE UPDATE ON "workflow_waits"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_wait_update"();

CREATE OR REPLACE FUNCTION "forbid_workflow_evidence_delete"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Workflow wait and event evidence cannot be deleted' USING ERRCODE = '23514';
END $$;

CREATE TRIGGER "workflow_waits_no_delete"
  BEFORE DELETE ON "workflow_waits"
  FOR EACH ROW EXECUTE FUNCTION "forbid_workflow_evidence_delete"();
CREATE TRIGGER "workflow_event_inbox_no_delete"
  BEFORE DELETE ON "workflow_event_inbox"
  FOR EACH ROW EXECUTE FUNCTION "forbid_workflow_evidence_delete"();

-- ── Guard: event consumption is one-way ─────────────────────────────────────
CREATE OR REPLACE FUNCTION "guard_workflow_event_inbox_update"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
    OR NEW."event_type" IS DISTINCT FROM OLD."event_type"
    OR NEW."resource_kind" IS DISTINCT FROM OLD."resource_kind"
    OR NEW."resource_id" IS DISTINCT FROM OLD."resource_id"
    OR NEW."producer" IS DISTINCT FROM OLD."producer"
    OR NEW."occurred_at" IS DISTINCT FROM OLD."occurred_at"
    OR NEW."recorded_at" IS DISTINCT FROM OLD."recorded_at"
    OR NEW."external_event_id" IS DISTINCT FROM OLD."external_event_id"
    OR NEW."correlation_id" IS DISTINCT FROM OLD."correlation_id"
    OR NEW."payload" IS DISTINCT FROM OLD."payload"
    OR NEW."payload_hash" IS DISTINCT FROM OLD."payload_hash" THEN
    RAISE EXCEPTION 'Workflow event identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" <> 'pending' THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'Workflow event % is already settled', OLD."id" USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status" = 'pending' THEN
    RETURN NEW;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "workflow_event_inbox_update_guard"
  BEFORE UPDATE ON "workflow_event_inbox"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_event_inbox_update"();

-- ── Atomic consumption + checkpoint (deferred) ──────────────────────────────
CREATE OR REPLACE FUNCTION "assert_wait_consumption_checkpoint"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."status" = 'consumed' AND NOT EXISTS (
    SELECT 1 FROM "workflow_step_executions" s
    WHERE s."id" = NEW."step_execution_id" AND s."status" = 'succeeded'
  ) THEN
    RAISE EXCEPTION 'Wait % was consumed without a step checkpoint', NEW."id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "workflow_waits_consumption_checkpoint"
  AFTER INSERT OR UPDATE ON "workflow_waits"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "assert_wait_consumption_checkpoint"();

-- A wait step succeeds through a consumed wait, not through a running
-- attempt: the wait consumption IS its checkpoint. Every other step keeps the
-- original rule (a succeeded attempt is mandatory).
CREATE OR REPLACE FUNCTION "assert_step_has_succeeded_attempt"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."status" = 'succeeded' AND NEW."step_type" = 'wait_for_event' THEN
    IF EXISTS (
      SELECT 1 FROM "workflow_waits" w
      WHERE w."step_execution_id" = NEW."id" AND w."status" = 'consumed'
    ) THEN
      RETURN NULL;
    END IF;
  END IF;
  IF NEW."status" = 'succeeded' AND NOT EXISTS (
    SELECT 1 FROM "workflow_step_attempts" a
    WHERE a."step_execution_id" = NEW."id" AND a."status" = 'succeeded'
  ) THEN
    RAISE EXCEPTION 'Workflow step % succeeded without a succeeded attempt', NEW."id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

-- ── wait_for_event becomes physically representable ─────────────────────────
ALTER TABLE "workflow_step_executions"
  DROP CONSTRAINT "workflow_step_executions_step_type_check";
ALTER TABLE "workflow_step_executions"
  ADD CONSTRAINT "workflow_step_executions_step_type_check"
  CHECK ("step_type" IN (
    'validate_input', 'transform_data', 'condition', 'ai_execution', 'domain_tool',
    'wait_for_event', 'finish'
  ));

-- ── Resume permission catalogue (no grant) ──────────────────────────────────
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" = 'tenant.workflows.execution.resume'
      AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'Workflow resume permission exists with incompatible scope; inspect before migration';
  END IF;
END
$$;

INSERT INTO "permissions"
  ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
VALUES
  (gen_random_uuid(), 'Resume workflow waits',
   'tenant.workflows.execution.resume', 'tenant',
   'Deliver a validated event to a tenant-owned workflow wait. Never transfers the original principal authority to the resuming actor.',
   TRUE, TRUE, CURRENT_TIMESTAMP)
ON CONFLICT ("slug") DO NOTHING;
