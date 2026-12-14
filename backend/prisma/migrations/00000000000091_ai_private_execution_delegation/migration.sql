-- Phase 2.8C.1 — private execution delegation persistence.
--
-- The historical execution contract from migration 90 remains intact. This
-- migration adds only the physical guarantees the private boundary needs:
--   1. a closed capability key for module availability (`ai_execution`),
--   2. an explicit, never-granted execution permission catalogue row,
--   3. the initiating human actor on the execution row,
--   4. an admitted principal value (`human_initiated`) whose source, tenant and
--      configuration owners must agree physically,
--   5. immutability of the new identity column.
--
-- Autonomous principals (`automation`, `inbound_provider`) remain physically
-- rejected: an approved persisted policy producer does not exist.

ALTER TYPE "tenant_capability_key" ADD VALUE IF NOT EXISTS 'ai_execution';

-- Catalogue only. No role, membership or Owner receives this permission.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" = 'tenant.ai.execution'
      AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'AI execution permission exists with incompatible scope; inspect before migration';
  END IF;

  INSERT INTO "permissions"
    ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
  VALUES
    (gen_random_uuid(), 'Execute AI runs',
     'tenant.ai.execution', 'tenant',
     'Authorize a human-initiated AI run inside an active tenant. Never granted automatically and never a configuration permission.',
     TRUE, TRUE, CURRENT_TIMESTAMP)
  ON CONFLICT ("slug") DO NOTHING;
END
$$;

ALTER TABLE "ai_runs"
  ADD COLUMN "actor_user_id" uuid;

ALTER TABLE "ai_runs"
  ADD CONSTRAINT "ai_runs_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id")
  ON UPDATE RESTRICT ON DELETE RESTRICT;

CREATE INDEX "ai_runs_actor_user_id_created_at_idx"
  ON "ai_runs"("actor_user_id", "created_at");

-- Replace the historical-only coherence rule. The null branch preserves every
-- unclassified legacy row. Both admitted principals require a source message,
-- a configuration digest, a versioned policy, an attempt token and a deadline.
ALTER TABLE "ai_runs" DROP CONSTRAINT "ai_runs_execution_coherent";
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_execution_coherent" CHECK (
  (principal_kind IS NULL AND source_message_id IS NULL AND configuration_digest IS NULL
    AND policy_identity IS NULL AND deadline IS NULL AND lease_until IS NULL
    AND attempt_token IS NULL AND stop_reason IS NULL AND max_tool_calls IS NULL
    AND actor_user_id IS NULL)
  OR (principal_kind = 'historical_compat' AND actor_user_id IS NULL
    AND source_message_id IS NOT NULL AND configuration_digest IS NOT NULL
    AND configuration_digest ~ '^[0-9a-f]{64}$' AND policy_identity IS NOT NULL
    AND deadline IS NOT NULL AND lease_until IS NOT NULL AND lease_until <= deadline
    AND deadline > created_at AND attempt_token IS NOT NULL AND max_tool_calls IS NOT NULL
    AND max_tool_calls >= 0 AND tool_calls_count BETWEEN 0 AND max_tool_calls
    AND steps BETWEEN 0 AND max_steps)
  OR (principal_kind = 'human_initiated' AND actor_user_id IS NOT NULL
    AND source_message_id IS NOT NULL AND configuration_digest IS NOT NULL
    AND configuration_digest ~ '^[0-9a-f]{64}$' AND policy_identity IS NOT NULL
    AND deadline IS NOT NULL AND lease_until IS NOT NULL AND lease_until <= deadline
    AND deadline > created_at AND attempt_token IS NOT NULL AND max_tool_calls IS NOT NULL
    AND max_tool_calls >= 0 AND tool_calls_count BETWEEN 0 AND max_tool_calls
    AND steps BETWEEN 0 AND max_steps)
);

CREATE OR REPLACE FUNCTION "check_ai_execution_binding"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(NEW.principal_kind, NEW.source_message_id, NEW.conversation_id,
      NEW.citizen_id, NEW.communication_line_id, NEW.agent_id, NEW.topic_id, NEW.prompt_id,
      NEW.provider, NEW.model, NEW.configuration_digest, NEW.policy_identity, NEW.deadline,
      NEW.max_steps, NEW.max_tool_calls, NEW.correlation_id, NEW.created_at, NEW.actor_user_id)
    IS DISTINCT FROM ROW(OLD.principal_kind, OLD.source_message_id, OLD.conversation_id,
      OLD.citizen_id, OLD.communication_line_id, OLD.agent_id, OLD.topic_id, OLD.prompt_id,
      OLD.provider, OLD.model, OLD.configuration_digest, OLD.policy_identity, OLD.deadline,
      OLD.max_steps, OLD.max_tool_calls, OLD.correlation_id, OLD.created_at, OLD.actor_user_id)
    AND (OLD.principal_kind IS NOT NULL OR NEW.principal_kind IS NOT NULL) THEN
    RAISE EXCEPTION 'AI execution identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' AND NEW.principal_kind = 'historical_compat' AND NOT EXISTS (
    SELECT 1 FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    JOIN communication_lines l ON l.id = c.communication_line_id
    JOIN ai_agents a ON a.id = COALESCE(l.agent_id, l.ai_agent_id)
    JOIN ai_agent_topics at ON at.agent_id = a.id AND at.topic_id = NEW.topic_id
    JOIN ai_topics t ON t.id = at.topic_id
    JOIN ai_prompts p ON p.id = NEW.prompt_id
    WHERE m.id = NEW.source_message_id AND m.direction = 'inbound' AND m.tenant_id IS NULL
      AND c.id = NEW.conversation_id AND c.citizen_id = NEW.citizen_id
      AND c.conversation_tenant_id IS NULL AND l.id = NEW.communication_line_id
      AND l.communication_line_tenant_id IS NULL AND a.id = NEW.agent_id AND a.owner_scope = 'platform_historical'
      AND (at.prompt_id = p.id OR t.system_prompt_id = p.id)
    FOR SHARE OF m, c, l, a, at, t, p
  ) THEN
    RAISE EXCEPTION 'AI execution resource binding is invalid' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' AND NEW.principal_kind = 'human_initiated' AND NOT EXISTS (
    SELECT 1 FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    JOIN communication_lines l ON l.id = c.communication_line_id
    JOIN ai_agents a ON a.id = NEW.agent_id
    JOIN ai_agent_topics at ON at.agent_id = a.id AND at.topic_id = NEW.topic_id
    JOIN ai_topics t ON t.id = at.topic_id
    JOIN ai_prompts p ON p.id = NEW.prompt_id
    WHERE m.id = NEW.source_message_id AND m.direction = 'inbound'
      AND m.tenant_id IS NOT DISTINCT FROM c.conversation_tenant_id
      AND c.id = NEW.conversation_id AND c.citizen_id = NEW.citizen_id
      AND c.conversation_tenant_id IS NOT NULL
      AND l.id = NEW.communication_line_id
      AND l.communication_line_tenant_id IS NOT DISTINCT FROM c.conversation_tenant_id
      AND a.id = NEW.agent_id AND a.owner_scope = 'tenant'
      AND a.tenant_id IS NOT DISTINCT FROM c.conversation_tenant_id
      AND t.owner_scope = 'tenant'
      AND t.tenant_id IS NOT DISTINCT FROM c.conversation_tenant_id
      AND p.owner_scope = 'tenant'
      AND p.tenant_id IS NOT DISTINCT FROM c.conversation_tenant_id
      AND (at.prompt_id = p.id OR t.system_prompt_id = p.id)
    FOR SHARE OF m, c, l, a, at, t, p
  ) THEN
    RAISE EXCEPTION 'AI private execution resource binding is invalid' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END $$;

-- Recovery must be able to terminalize an abandoned receipt after its lease
-- expired. The live-execution check stays mandatory on INSERT (no receipt can
-- be created for a dead run); on UPDATE the identity columns remain immutable,
-- so an existing receipt can only advance its outcome, never be repointed to a
-- different run/tool/attempt. Without this, a run could never transition its
-- `running` tool calls to `failed`, leaving effects and receipts inconsistent.
CREATE OR REPLACE FUNCTION "check_ai_tool_invocation_binding"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.invocation_ordinal IS NOT NULL OR NEW.invocation_ordinal IS NOT NULL)
    AND ROW(OLD.run_id, OLD.tool_id, OLD.tool_name, OLD.invocation_ordinal,
      OLD.attempt_token, OLD.request_hash)
    IS DISTINCT FROM ROW(NEW.run_id, NEW.tool_id, NEW.tool_name, NEW.invocation_ordinal,
      NEW.attempt_token, NEW.request_hash) THEN
    RAISE EXCEPTION 'AI invocation identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' AND NEW.invocation_ordinal IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM ai_runs r
    JOIN ai_topic_tools b ON b.topic_id = r.topic_id AND b.tool_id = NEW.tool_id
    JOIN ai_tools t ON t.id = b.tool_id
    WHERE r.id = NEW.run_id AND r.principal_kind IS NOT NULL
      AND r.attempt_token = NEW.attempt_token
      AND NEW.invocation_ordinal <= r.max_tool_calls
      AND r.lease_until > clock_timestamp() AND r.deadline > clock_timestamp()
      AND r.stop_reason IS NULL AND r.status = 'running'
      AND b.is_active AND t.is_active AND t.name = NEW.tool_name
  ) THEN
    RAISE EXCEPTION 'AI tool invocation is not bound to a live execution' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END $$;
