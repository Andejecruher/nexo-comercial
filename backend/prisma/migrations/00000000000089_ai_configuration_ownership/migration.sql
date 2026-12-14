-- Phase 2.8B: AI configuration ownership and configuration isolation (additive).
--
-- The AI configuration graph had no owner. Agents, topics, prompts and tools were
-- global rows; bindings were purely relational; the admin AI surface could reach
-- every tenant line and return credential material.
--
-- Ownership model (see AI_CONFIGURATION_DATA_OWNERSHIP.md):
--   * platform_catalog    reusable platform definition. Only an internal tool with
--                         no external URL/headers/credential reference qualifies.
--                         No row is created by this migration.
--   * platform_historical pre-ownership legacy row (tenant_id NULL). This is the
--                         historical partition, NOT a shared platform catalogue.
--   * tenant              owned by exactly one tenant (tenant_id NOT NULL).
--
-- This migration assigns no owner to existing rows beyond classifying them as
-- historical. It does not backfill, does not enable a tenant, does not create a
-- grant or capability and does not change AI execution.

-- ── 1. Ownership enum and columns ─────────────────────────────────────────────
CREATE TYPE "ai_configuration_owner_scope" AS ENUM ('platform_catalog', 'platform_historical', 'tenant');

ALTER TABLE "ai_agents"
  ADD COLUMN "owner_scope" "ai_configuration_owner_scope" NOT NULL DEFAULT 'platform_historical',
  ADD COLUMN "tenant_id" UUID;

ALTER TABLE "ai_topics"
  ADD COLUMN "owner_scope" "ai_configuration_owner_scope" NOT NULL DEFAULT 'platform_historical',
  ADD COLUMN "tenant_id" UUID;

ALTER TABLE "ai_prompts"
  ADD COLUMN "owner_scope" "ai_configuration_owner_scope" NOT NULL DEFAULT 'platform_historical',
  ADD COLUMN "tenant_id" UUID;

ALTER TABLE "ai_tools"
  ADD COLUMN "owner_scope" "ai_configuration_owner_scope" NOT NULL DEFAULT 'platform_historical',
  ADD COLUMN "tenant_id" UUID;

-- ── 2. Tenant-leading indexes ─────────────────────────────────────────────────
CREATE INDEX "ai_agents_tenant_id_is_active_idx" ON "ai_agents"("tenant_id", "is_active");
CREATE INDEX "ai_topics_tenant_id_is_active_idx" ON "ai_topics"("tenant_id", "is_active");
CREATE INDEX "ai_prompts_tenant_id_is_active_idx" ON "ai_prompts"("tenant_id", "is_active");
CREATE INDEX "ai_tools_tenant_id_kind_is_active_idx" ON "ai_tools"("tenant_id", "kind", "is_active");

-- ── 3. Owner foreign keys ─────────────────────────────────────────────────────
ALTER TABLE "ai_agents"
  ADD CONSTRAINT "ai_agents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "ai_topics"
  ADD CONSTRAINT "ai_topics_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "ai_prompts"
  ADD CONSTRAINT "ai_prompts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "ai_tools"
  ADD CONSTRAINT "ai_tools_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ── 4. Scope coherence ───────────────────────────────────────────────────────
-- A tenant owner exists if and only if the row is tenant scoped. Absence of
-- tenant_id is never interpreted as a shared resource.
ALTER TABLE "ai_agents"
  ADD CONSTRAINT "ai_agents_owner_tenant_coherence"
  CHECK (("owner_scope" = 'tenant') = ("tenant_id" IS NOT NULL));
ALTER TABLE "ai_topics"
  ADD CONSTRAINT "ai_topics_owner_tenant_coherence"
  CHECK (("owner_scope" = 'tenant') = ("tenant_id" IS NOT NULL));
ALTER TABLE "ai_prompts"
  ADD CONSTRAINT "ai_prompts_owner_tenant_coherence"
  CHECK (("owner_scope" = 'tenant') = ("tenant_id" IS NOT NULL));
ALTER TABLE "ai_tools"
  ADD CONSTRAINT "ai_tools_owner_tenant_coherence"
  CHECK (("owner_scope" = 'tenant') = ("tenant_id" IS NOT NULL));

-- Only tools may be platform catalogue rows, and never with external config.
ALTER TABLE "ai_agents"
  ADD CONSTRAINT "ai_agents_owner_not_catalog" CHECK ("owner_scope" <> 'platform_catalog');
ALTER TABLE "ai_topics"
  ADD CONSTRAINT "ai_topics_owner_not_catalog" CHECK ("owner_scope" <> 'platform_catalog');
ALTER TABLE "ai_prompts"
  ADD CONSTRAINT "ai_prompts_owner_not_catalog" CHECK ("owner_scope" <> 'platform_catalog');
ALTER TABLE "ai_tools"
  ADD CONSTRAINT "ai_tools_platform_catalog_is_internal"
  CHECK (
    "owner_scope" <> 'platform_catalog'
    OR (
      "kind" = 'internal'
      AND "external_url" IS NULL
      AND "external_headers" IS NULL
      AND "external_auth_env_key" IS NULL
      AND "external_method" IS NULL
      AND "allowlist_domains" = '{}'
    )
  );

-- Tool shape: an internal tool has no external transport; an external tool has a
-- URL and an explicit allowlist. NOT VALID keeps ambiguous legacy rows readable
-- while every new or updated row is checked.
ALTER TABLE "ai_tools"
  ADD CONSTRAINT "ai_tools_internal_has_no_external_config"
  CHECK (
    "kind" <> 'internal'
    OR (
      "external_url" IS NULL
      AND "external_headers" IS NULL
      AND "external_auth_env_key" IS NULL
      AND "external_method" IS NULL
    )
  ) NOT VALID;
ALTER TABLE "ai_tools"
  ADD CONSTRAINT "ai_tools_external_requires_allowlist"
  CHECK (
    "kind" <> 'external'
    OR ("external_url" IS NOT NULL AND cardinality("allowlist_domains") > 0)
  ) NOT VALID;

-- ── 5. Contextual uniqueness ─────────────────────────────────────────────────
-- The global unique indexes become per-owner indexes. Historical rows keep
-- their existing guarantee; each tenant gets its own namespace; catalogue tools
-- get theirs. No row is renamed or merged.
DROP INDEX "ai_agents_slug_key";
DROP INDEX "ai_topics_slug_key";
DROP INDEX "ai_tools_name_key";

CREATE UNIQUE INDEX "uq_ai_agents_tenant_slug" ON "ai_agents"("tenant_id", "slug");
CREATE UNIQUE INDEX "uq_ai_agents_slug_historical" ON "ai_agents"("slug") WHERE "tenant_id" IS NULL;

CREATE UNIQUE INDEX "uq_ai_topics_tenant_slug" ON "ai_topics"("tenant_id", "slug");
CREATE UNIQUE INDEX "uq_ai_topics_slug_historical" ON "ai_topics"("slug") WHERE "tenant_id" IS NULL;

CREATE UNIQUE INDEX "uq_ai_tools_tenant_name" ON "ai_tools"("tenant_id", "name");
CREATE UNIQUE INDEX "uq_ai_tools_name_historical" ON "ai_tools"("name") WHERE "tenant_id" IS NULL;
CREATE UNIQUE INDEX "uq_ai_tools_name_platform_catalog" ON "ai_tools"("name") WHERE "owner_scope" = 'platform_catalog';

-- ── 6. Owner key helper ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION "ai_config_owner_key"(
  p_scope "ai_configuration_owner_scope",
  p_tenant UUID
)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_scope = 'tenant' THEN 'tenant:' || p_tenant::text
    ELSE p_scope::text
  END
$$;

-- ── 7. Owner is immutable ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION "enforce_ai_config_owner_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
     OR NEW."owner_scope" IS DISTINCT FROM OLD."owner_scope" THEN
    RAISE EXCEPTION
      'AI configuration ownership is immutable (table=%, id=%)',
      TG_TABLE_NAME, OLD."id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "ai_agents_owner_immutable" BEFORE UPDATE ON "ai_agents"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_config_owner_immutable"();
CREATE TRIGGER "ai_topics_owner_immutable" BEFORE UPDATE ON "ai_topics"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_config_owner_immutable"();
CREATE TRIGGER "ai_prompts_owner_immutable" BEFORE UPDATE ON "ai_prompts"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_config_owner_immutable"();
CREATE TRIGGER "ai_tools_owner_immutable" BEFORE UPDATE ON "ai_tools"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_config_owner_immutable"();

-- ── 8. Parent-child ownership must agree ─────────────────────────────────────
CREATE OR REPLACE FUNCTION "enforce_ai_prompt_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_scope "ai_configuration_owner_scope";
  parent_tenant UUID;
BEGIN
  IF NEW."topic_id" IS NOT NULL THEN
    SELECT "owner_scope", "tenant_id" INTO parent_scope, parent_tenant
    FROM "ai_topics" WHERE "id" = NEW."topic_id";
    IF "ai_config_owner_key"(parent_scope, parent_tenant)
       <> "ai_config_owner_key"(NEW."owner_scope", NEW."tenant_id") THEN
      RAISE EXCEPTION
        'AI prompt owner does not match its topic (prompt=%, topic=%)',
        NEW."id", NEW."topic_id"
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "ai_prompts_owner_consistent"
  BEFORE INSERT OR UPDATE OF "topic_id", "owner_scope", "tenant_id" ON "ai_prompts"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_prompt_owner_consistent"();

CREATE OR REPLACE FUNCTION "enforce_ai_topic_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  prompt_scope "ai_configuration_owner_scope";
  prompt_tenant UUID;
BEGIN
  IF NEW."system_prompt_id" IS NOT NULL THEN
    SELECT "owner_scope", "tenant_id" INTO prompt_scope, prompt_tenant
    FROM "ai_prompts" WHERE "id" = NEW."system_prompt_id";
    IF "ai_config_owner_key"(prompt_scope, prompt_tenant)
       <> "ai_config_owner_key"(NEW."owner_scope", NEW."tenant_id") THEN
      RAISE EXCEPTION
        'AI topic system prompt owner mismatch (topic=%, prompt=%)',
        NEW."id", NEW."system_prompt_id"
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "ai_topics_owner_consistent"
  BEFORE INSERT OR UPDATE OF "system_prompt_id", "owner_scope", "tenant_id" ON "ai_topics"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_topic_owner_consistent"();

CREATE OR REPLACE FUNCTION "enforce_ai_agent_topic_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  agent_scope "ai_configuration_owner_scope";
  agent_tenant UUID;
  topic_scope "ai_configuration_owner_scope";
  topic_tenant UUID;
  prompt_scope "ai_configuration_owner_scope";
  prompt_tenant UUID;
  prompt_topic UUID;
BEGIN
  SELECT "owner_scope", "tenant_id" INTO agent_scope, agent_tenant
  FROM "ai_agents" WHERE "id" = NEW."agent_id";
  SELECT "owner_scope", "tenant_id" INTO topic_scope, topic_tenant
  FROM "ai_topics" WHERE "id" = NEW."topic_id";
  SELECT "owner_scope", "tenant_id", "topic_id" INTO prompt_scope, prompt_tenant, prompt_topic
  FROM "ai_prompts" WHERE "id" = NEW."prompt_id";

  IF "ai_config_owner_key"(agent_scope, agent_tenant)
     <> "ai_config_owner_key"(topic_scope, topic_tenant) THEN
    RAISE EXCEPTION 'AI agent topic crosses owners (agent=%, topic=%)', NEW."agent_id", NEW."topic_id"
      USING ERRCODE = '23514';
  END IF;
  IF "ai_config_owner_key"(agent_scope, agent_tenant)
     <> "ai_config_owner_key"(prompt_scope, prompt_tenant) THEN
    RAISE EXCEPTION 'AI agent prompt crosses owners (agent=%, prompt=%)', NEW."agent_id", NEW."prompt_id"
      USING ERRCODE = '23514';
  END IF;
  IF prompt_topic IS NOT NULL AND prompt_topic <> NEW."topic_id" THEN
    RAISE EXCEPTION 'AI prompt does not belong to the assigned topic (prompt=%, topic=%)',
      NEW."prompt_id", NEW."topic_id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "ai_agent_topics_owner_consistent"
  BEFORE INSERT OR UPDATE OF "agent_id", "topic_id", "prompt_id" ON "ai_agent_topics"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_agent_topic_owner_consistent"();

CREATE OR REPLACE FUNCTION "enforce_ai_topic_tool_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  topic_scope "ai_configuration_owner_scope";
  topic_tenant UUID;
  tool_scope "ai_configuration_owner_scope";
  tool_tenant UUID;
BEGIN
  SELECT "owner_scope", "tenant_id" INTO topic_scope, topic_tenant
  FROM "ai_topics" WHERE "id" = NEW."topic_id";
  SELECT "owner_scope", "tenant_id" INTO tool_scope, tool_tenant
  FROM "ai_tools" WHERE "id" = NEW."tool_id";

  IF tool_scope = 'platform_catalog' THEN
    -- Catalogue definitions are only usable by tenant configuration, never by
    -- the historical partition, and never as an execution grant by themselves.
    IF topic_scope <> 'tenant' THEN
      RAISE EXCEPTION 'Platform catalogue tool cannot be bound to a non-tenant topic (topic=%, tool=%)',
        NEW."topic_id", NEW."tool_id"
        USING ERRCODE = '23514';
    END IF;
  ELSIF "ai_config_owner_key"(topic_scope, topic_tenant)
        <> "ai_config_owner_key"(tool_scope, tool_tenant) THEN
    RAISE EXCEPTION 'AI topic tool crosses owners (topic=%, tool=%)', NEW."topic_id", NEW."tool_id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "ai_topic_tools_owner_consistent"
  BEFORE INSERT OR UPDATE OF "topic_id", "tool_id" ON "ai_topic_tools"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_topic_tool_owner_consistent"();

-- Bindings are relational: changing a parent would silently rewrite ownership.
CREATE OR REPLACE FUNCTION "enforce_ai_binding_parents_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'ai_agent_topics' THEN
    IF NEW."agent_id" IS DISTINCT FROM OLD."agent_id"
       OR NEW."topic_id" IS DISTINCT FROM OLD."topic_id" THEN
      RAISE EXCEPTION 'AI agent topic parents are immutable (id=%)', OLD."id"
        USING ERRCODE = '23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'ai_topic_tools' THEN
    IF NEW."topic_id" IS DISTINCT FROM OLD."topic_id"
       OR NEW."tool_id" IS DISTINCT FROM OLD."tool_id" THEN
      RAISE EXCEPTION 'AI topic tool parents are immutable (id=%)', OLD."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "ai_agent_topics_parents_immutable" BEFORE UPDATE ON "ai_agent_topics"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_binding_parents_immutable"();
CREATE TRIGGER "ai_topic_tools_parents_immutable" BEFORE UPDATE ON "ai_topic_tools"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_binding_parents_immutable"();

-- ── 9. Line ↔ agent ownership ────────────────────────────────────────────────
-- A private line may only bind an agent of the same tenant; a historical line
-- may only bind a historical agent. The reference is never inferred from a
-- phone number or external identifier.
CREATE OR REPLACE FUNCTION "enforce_communication_line_agent_owner"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  line_key TEXT;
  agent_scope "ai_configuration_owner_scope";
  agent_tenant UUID;
  legacy_scope "ai_configuration_owner_scope";
  legacy_tenant UUID;
BEGIN
  line_key := CASE
    WHEN NEW."communication_line_tenant_id" IS NULL THEN 'platform_historical'
    ELSE 'tenant:' || NEW."communication_line_tenant_id"::text
  END;

  IF NEW."agent_id" IS NOT NULL THEN
    SELECT "owner_scope", "tenant_id" INTO agent_scope, agent_tenant
    FROM "ai_agents" WHERE "id" = NEW."agent_id";
    IF "ai_config_owner_key"(agent_scope, agent_tenant) <> line_key THEN
      RAISE EXCEPTION 'Communication line agent crosses owners (line=%, agent=%)',
        NEW."id", NEW."agent_id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."ai_agent_id" IS NOT NULL THEN
    SELECT "owner_scope", "tenant_id" INTO legacy_scope, legacy_tenant
    FROM "ai_agents" WHERE "id" = NEW."ai_agent_id";
    IF "ai_config_owner_key"(legacy_scope, legacy_tenant) <> line_key THEN
      RAISE EXCEPTION 'Communication line legacy agent crosses owners (line=%, agent=%)',
        NEW."id", NEW."ai_agent_id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "communication_lines_agent_owner_consistent"
  BEFORE INSERT OR UPDATE OF "agent_id", "ai_agent_id", "communication_line_tenant_id"
  ON "communication_lines"
  FOR EACH ROW EXECUTE FUNCTION "enforce_communication_line_agent_owner"();

-- ── 10. Execution evidence ownership ────────────────────────────────────────
-- AIR-07: ai_runs could link a conversation, citizen, line, agent, topic and
-- prompt of different owners. The owner is derived from the conversation, never
-- from the model or the payload.
CREATE OR REPLACE FUNCTION "enforce_ai_run_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  expected_key TEXT;
  conversation_tenant UUID;
  expected_tenant UUID;
  ref_tenant UUID;
  ref_scope "ai_configuration_owner_scope";
BEGIN
  SELECT "conversation_tenant_id" INTO conversation_tenant
  FROM "conversations" WHERE "id" = NEW."conversation_id";
  expected_tenant := conversation_tenant;
  expected_key := CASE
    WHEN expected_tenant IS NULL THEN 'platform_historical'
    ELSE 'tenant:' || expected_tenant::text
  END;

  SELECT "citizen_tenant_id" INTO ref_tenant FROM "citizens" WHERE "id" = NEW."citizen_id";
  IF ref_tenant IS DISTINCT FROM expected_tenant THEN
    RAISE EXCEPTION 'AI run citizen owner mismatch (run=%, expected=%, actual=%)',
      NEW."id", expected_tenant, ref_tenant USING ERRCODE = '23514';
  END IF;

  SELECT "communication_line_tenant_id" INTO ref_tenant
  FROM "communication_lines" WHERE "id" = NEW."communication_line_id";
  IF ref_tenant IS DISTINCT FROM expected_tenant THEN
    RAISE EXCEPTION 'AI run line owner mismatch (run=%, expected=%, actual=%)',
      NEW."id", expected_tenant, ref_tenant USING ERRCODE = '23514';
  END IF;

  SELECT "owner_scope", "tenant_id" INTO ref_scope, ref_tenant
  FROM "ai_agents" WHERE "id" = NEW."agent_id";
  IF "ai_config_owner_key"(ref_scope, ref_tenant) <> expected_key THEN
    RAISE EXCEPTION 'AI run agent owner mismatch (run=%, expected=%)', NEW."id", expected_key
      USING ERRCODE = '23514';
  END IF;

  SELECT "owner_scope", "tenant_id" INTO ref_scope, ref_tenant
  FROM "ai_topics" WHERE "id" = NEW."topic_id";
  IF "ai_config_owner_key"(ref_scope, ref_tenant) <> expected_key THEN
    RAISE EXCEPTION 'AI run topic owner mismatch (run=%, expected=%)', NEW."id", expected_key
      USING ERRCODE = '23514';
  END IF;

  SELECT "owner_scope", "tenant_id" INTO ref_scope, ref_tenant
  FROM "ai_prompts" WHERE "id" = NEW."prompt_id";
  IF "ai_config_owner_key"(ref_scope, ref_tenant) <> expected_key THEN
    RAISE EXCEPTION 'AI run prompt owner mismatch (run=%, expected=%)', NEW."id", expected_key
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "ai_runs_owner_consistent"
  BEFORE INSERT OR UPDATE OF "conversation_id", "citizen_id", "communication_line_id",
    "agent_id", "topic_id", "prompt_id"
  ON "ai_runs"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_run_owner_consistent"();

CREATE OR REPLACE FUNCTION "enforce_ai_tool_call_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  run_key TEXT;
  run_scope "ai_configuration_owner_scope";
  run_tenant UUID;
  tool_scope "ai_configuration_owner_scope";
  tool_tenant UUID;
BEGIN
  SELECT a."owner_scope", a."tenant_id" INTO run_scope, run_tenant
  FROM "ai_runs" r JOIN "ai_agents" a ON a."id" = r."agent_id"
  WHERE r."id" = NEW."run_id";
  run_key := "ai_config_owner_key"(run_scope, run_tenant);

  SELECT "owner_scope", "tenant_id" INTO tool_scope, tool_tenant
  FROM "ai_tools" WHERE "id" = NEW."tool_id";

  IF tool_scope = 'platform_catalog' THEN
    IF run_scope <> 'tenant' THEN
      RAISE EXCEPTION 'Platform catalogue tool cannot serve a historical run (run=%, tool=%)',
        NEW."run_id", NEW."tool_id" USING ERRCODE = '23514';
    END IF;
  ELSIF "ai_config_owner_key"(tool_scope, tool_tenant) <> run_key THEN
    RAISE EXCEPTION 'AI tool call crosses owners (run=%, tool=%)', NEW."run_id", NEW."tool_id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "ai_tool_calls_owner_consistent"
  BEFORE INSERT OR UPDATE OF "run_id", "tool_id" ON "ai_tool_calls"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ai_tool_call_owner_consistent"();

-- ── 11. Configuration permissions (catalogue only, never granted) ───────────
-- Configuration administration is inert without an execution capability: no AI
-- capability is added in 2.8B and no role receives these permissions.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" IN ('tenant.ai.configuration.read', 'tenant.ai.configuration.manage')
      AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'AI configuration permission exists with incompatible scope; inspect before migration';
  END IF;

  INSERT INTO "permissions"
    ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
  VALUES
    (gen_random_uuid(), 'Read AI configuration',
     'tenant.ai.configuration.read', 'tenant',
     'Read the AI configuration of an authorized tenant member. Never granted automatically.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Manage AI configuration',
     'tenant.ai.configuration.manage', 'tenant',
     'Create and edit the AI configuration of an authorized tenant member. Never grants AI execution.',
     TRUE, TRUE, CURRENT_TIMESTAMP)
  ON CONFLICT ("slug") DO NOTHING;
END
$$;
