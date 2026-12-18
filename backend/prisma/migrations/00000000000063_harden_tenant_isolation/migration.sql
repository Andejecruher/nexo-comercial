-- Phase 1 Step 3: harden tenant isolation in PostgreSQL.
--
-- Assumes Step 1 (migration 62) and Step 2 (backfill + verification, 0 NULLs)
-- have already been applied to the target database.
--
-- Scope:
--   * Set tenant_id NOT NULL on every operational table that the backfill
--     populated and verified with zero NULLs.
--   * Keep ai_tools.tenant_id nullable: NULL represents a global system tool.
--   * Keep audit_logs.tenant_id nullable: NULL represents platform-global
--     actions (tenant lifecycle/provisioning, platform admin operations) that
--     have no tenant scope. Its FK uses ON DELETE SET NULL to preserve the
--     audit trail if a tenant is removed.
--   * Replace global business uniques with tenant-composite uniques.
--   * communication_lines keeps uq_communication_lines_channel_external
--     GLOBAL on purpose: Meta external identifiers are globally unique and
--     inbound webhooks must resolve tenant_id before a tenant context exists.
--   * Move BatchWindow / BatchWindowClaim primary keys to include tenant_id.
--   * Re-scope conversation uniqueness partial indexes by tenant_id and extend
--     the conversation_meta trigger to reject cross-tenant links.
--
-- Does not touch frontend or application logic.

-- ── 1. Drop global unique indexes that block multi-tenancy ────────────────────
DROP INDEX IF EXISTS "citizens_phone_key";
DROP INDEX IF EXISTS "uq_citizens_voter_key_fingerprint";
DROP INDEX IF EXISTS "uq_citizens_curp_fingerprint";
DROP INDEX IF EXISTS "tags_name_key";
DROP INDEX IF EXISTS "uq_tags_name_lower";
DROP INDEX IF EXISTS "departments_slug_key";
DROP INDEX IF EXISTS "events_slug_key";
DROP INDEX IF EXISTS "newsletter_subscribers_email_key";
DROP INDEX IF EXISTS "uq_tickets_folio";
DROP INDEX IF EXISTS "messages_idempotency_key_key";
DROP INDEX IF EXISTS "outbox_events_idempotency_key_key";
DROP INDEX IF EXISTS "ai_agents_slug_key";
DROP INDEX IF EXISTS "ai_topics_slug_key";
DROP INDEX IF EXISTS "uq_ai_prompts_topic_version";
DROP INDEX IF EXISTS "ai_tools_name_key";
DROP INDEX IF EXISTS "uq_user_roles_user_role";
DROP INDEX IF EXISTS "campaigns_created_by_idempotency_key_key";
DROP INDEX IF EXISTS "uq_conversations_active_per_citizen_channel_line";
DROP INDEX IF EXISTS "uq_conversations_canonical_per_citizen_line";

-- ── 2. Refuse to continue if any table still has NULL tenant_id ────────────────
DO $$
DECLARE
  v_table text;
  v_nulls bigint;
  v_tables text[] := ARRAY[
    'communication_lines',
    'departments',
    'tags',
    'citizens',
    'conversations',
    'messages',
    'attachments',
    'tickets',
    'events',
    'newsletter_subscribers',
    'campaigns',
    'campaign_attachments',
    'ai_agents',
    'ai_topics',
    'ai_prompts',
    'ai_runs',
    'export_jobs',
    'inbox_events',
    'outbox_events',
    'conversation_bulk_jobs',
    'notifications',
    'user_roles',
    'user_invitations',
    'webhook_event_logs',
    'realtime_outbox_events',
    'template_status_events',
    'managed_templates',
    'batch_windows',
    'batch_window_claims',
    'conversation_meta',
    'conversation_reads',
    'message_statuses',
    'assignments',
    'ticket_messages',
    'citizen_tags',
    'event_registrations',
    'event_checkins',
    'campaign_recipients',
    'ai_topic_tools',
    'ai_agent_topics',
    'ai_tool_calls',
    'conversation_bulk_items'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE tenant_id IS NULL', v_table) INTO v_nulls;
    IF v_nulls > 0 THEN
      RAISE EXCEPTION 'Cannot set tenant_id NOT NULL: table % still has % rows with tenant_id IS NULL',
        v_table, v_nulls;
    END IF;
  END LOOP;
END $$;

-- ── 3. tenant_id NOT NULL on operational / high-volume tables ──────────────────
ALTER TABLE "communication_lines"      ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "departments"              ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "tags"                     ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "citizens"                 ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "conversations"            ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "messages"                 ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "attachments"              ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "tickets"                  ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "events"                   ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "newsletter_subscribers"   ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "campaigns"                ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "campaign_attachments"     ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "ai_agents"                ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "ai_topics"                ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "ai_prompts"               ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "ai_runs"                  ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "export_jobs"              ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "inbox_events"             ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "outbox_events"            ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "conversation_bulk_jobs"   ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "notifications"            ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "user_roles"               ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "user_invitations"         ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "webhook_event_logs"       ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "realtime_outbox_events"   ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "template_status_events"   ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "managed_templates"        ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "batch_windows"            ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "batch_window_claims"      ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "conversation_meta"        ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "conversation_reads"       ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "message_statuses"         ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "assignments"              ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "ticket_messages"          ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "citizen_tags"             ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "event_registrations"      ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "event_checkins"           ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "campaign_recipients"      ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "ai_topic_tools"           ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "ai_agent_topics"          ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "ai_tool_calls"            ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "conversation_bulk_items"  ALTER COLUMN "tenant_id" SET NOT NULL;

-- ── 4. Tenant foreign keys ─────────────────────────────────────────────────────
-- Replace the Step 1 ON DELETE SET NULL FKs on columns that are now NOT NULL.
ALTER TABLE "export_jobs"              DROP CONSTRAINT IF EXISTS "export_jobs_tenant_id_fkey";
ALTER TABLE "citizens"                 DROP CONSTRAINT IF EXISTS "citizens_tenant_id_fkey";
ALTER TABLE "conversations"            DROP CONSTRAINT IF EXISTS "conversations_tenant_id_fkey";
ALTER TABLE "messages"                 DROP CONSTRAINT IF EXISTS "messages_tenant_id_fkey";
ALTER TABLE "attachments"              DROP CONSTRAINT IF EXISTS "attachments_tenant_id_fkey";
ALTER TABLE "tags"                     DROP CONSTRAINT IF EXISTS "tags_tenant_id_fkey";
ALTER TABLE "inbox_events"             DROP CONSTRAINT IF EXISTS "inbox_events_tenant_id_fkey";
ALTER TABLE "outbox_events"            DROP CONSTRAINT IF EXISTS "outbox_events_tenant_id_fkey";
ALTER TABLE "departments"              DROP CONSTRAINT IF EXISTS "departments_tenant_id_fkey";
ALTER TABLE "events"                   DROP CONSTRAINT IF EXISTS "events_tenant_id_fkey";
ALTER TABLE "communication_lines"      DROP CONSTRAINT IF EXISTS "communication_lines_tenant_id_fkey";
ALTER TABLE "ai_agents"                DROP CONSTRAINT IF EXISTS "ai_agents_tenant_id_fkey";
ALTER TABLE "ai_topics"                DROP CONSTRAINT IF EXISTS "ai_topics_tenant_id_fkey";
ALTER TABLE "ai_prompts"               DROP CONSTRAINT IF EXISTS "ai_prompts_tenant_id_fkey";
ALTER TABLE "ai_runs"                  DROP CONSTRAINT IF EXISTS "ai_runs_tenant_id_fkey";
ALTER TABLE "newsletter_subscribers"   DROP CONSTRAINT IF EXISTS "newsletter_subscribers_tenant_id_fkey";
ALTER TABLE "tickets"                  DROP CONSTRAINT IF EXISTS "tickets_tenant_id_fkey";
ALTER TABLE "campaigns"                DROP CONSTRAINT IF EXISTS "campaigns_tenant_id_fkey";
ALTER TABLE "campaign_attachments"     DROP CONSTRAINT IF EXISTS "campaign_attachments_tenant_id_fkey";
ALTER TABLE "conversation_bulk_jobs"   DROP CONSTRAINT IF EXISTS "conversation_bulk_jobs_tenant_id_fkey";

ALTER TABLE "export_jobs"              ADD CONSTRAINT "export_jobs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "citizens"                 ADD CONSTRAINT "citizens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "conversations"            ADD CONSTRAINT "conversations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "messages"                 ADD CONSTRAINT "messages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attachments"              ADD CONSTRAINT "attachments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "tags"                     ADD CONSTRAINT "tags_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "inbox_events"             ADD CONSTRAINT "inbox_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "outbox_events"            ADD CONSTRAINT "outbox_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "departments"              ADD CONSTRAINT "departments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "events"                   ADD CONSTRAINT "events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "communication_lines"      ADD CONSTRAINT "communication_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_agents"                ADD CONSTRAINT "ai_agents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_topics"                ADD CONSTRAINT "ai_topics_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_prompts"               ADD CONSTRAINT "ai_prompts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_runs"                  ADD CONSTRAINT "ai_runs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "newsletter_subscribers"   ADD CONSTRAINT "newsletter_subscribers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "tickets"                  ADD CONSTRAINT "tickets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "campaigns"                ADD CONSTRAINT "campaigns_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "campaign_attachments"     ADD CONSTRAINT "campaign_attachments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "conversation_bulk_jobs"   ADD CONSTRAINT "conversation_bulk_jobs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Add the tenant FKs that Step 1 left as column + index only.
ALTER TABLE "ai_agent_topics"          ADD CONSTRAINT "ai_agent_topics_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_tool_calls"            ADD CONSTRAINT "ai_tool_calls_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ai_tools.tenant_id remains nullable: NULL = global system tool.
ALTER TABLE "ai_tools"                 ADD CONSTRAINT "ai_tools_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_topic_tools"           ADD CONSTRAINT "ai_topic_tools_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "assignments"              ADD CONSTRAINT "assignments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- audit_logs.tenant_id remains nullable: NULL = platform-global action.
-- SET NULL keeps immutable audit rows when a tenant is deleted.
ALTER TABLE "audit_logs"               ADD CONSTRAINT "audit_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "batch_window_claims"      ADD CONSTRAINT "batch_window_claims_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "batch_windows"            ADD CONSTRAINT "batch_windows_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "campaign_recipients"      ADD CONSTRAINT "campaign_recipients_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "citizen_tags"             ADD CONSTRAINT "citizen_tags_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "conversation_bulk_items"  ADD CONSTRAINT "conversation_bulk_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "conversation_meta"        ADD CONSTRAINT "conversation_meta_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "conversation_reads"       ADD CONSTRAINT "conversation_reads_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "event_checkins"           ADD CONSTRAINT "event_checkins_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "event_registrations"      ADD CONSTRAINT "event_registrations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "managed_templates"        ADD CONSTRAINT "managed_templates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "message_statuses"         ADD CONSTRAINT "message_statuses_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notifications"            ADD CONSTRAINT "notifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "realtime_outbox_events"   ADD CONSTRAINT "realtime_outbox_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "template_status_events"   ADD CONSTRAINT "template_status_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ticket_messages"          ADD CONSTRAINT "ticket_messages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_invitations"         ADD CONSTRAINT "user_invitations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_roles"               ADD CONSTRAINT "user_roles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "webhook_event_logs"       ADD CONSTRAINT "webhook_event_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── 5. Queue primary keys include tenant_id ────────────────────────────────────
ALTER TABLE "batch_windows" DROP CONSTRAINT "batch_windows_pkey";
ALTER TABLE "batch_windows" ADD CONSTRAINT "batch_windows_pkey" PRIMARY KEY ("tenant_id", "phone");

ALTER TABLE "batch_window_claims" DROP CONSTRAINT "batch_window_claims_pkey";
ALTER TABLE "batch_window_claims" ADD CONSTRAINT "batch_window_claims_pkey" PRIMARY KEY ("tenant_id", "phone", "batch_generation");

-- ── 6. Tenant-composite unique indexes ─────────────────────────────────────────
CREATE UNIQUE INDEX "uq_citizens_tenant_phone"
  ON "citizens" ("tenant_id", "phone");
CREATE UNIQUE INDEX "uq_citizens_tenant_voter_key_fingerprint"
  ON "citizens" ("tenant_id", "voter_key_fingerprint");
CREATE UNIQUE INDEX "uq_citizens_tenant_curp_fingerprint"
  ON "citizens" ("tenant_id", "curp_fingerprint");

CREATE UNIQUE INDEX "uq_tags_tenant_name"
  ON "tags" ("tenant_id", "name");
CREATE UNIQUE INDEX "uq_tags_name_lower"
  ON "tags" ("tenant_id", lower("name"));

CREATE UNIQUE INDEX "uq_departments_tenant_slug"
  ON "departments" ("tenant_id", "slug");
CREATE UNIQUE INDEX "uq_events_tenant_slug"
  ON "events" ("tenant_id", "slug");
CREATE UNIQUE INDEX "uq_newsletter_subscribers_tenant_email"
  ON "newsletter_subscribers" ("tenant_id", "email");
CREATE UNIQUE INDEX "uq_tickets_tenant_folio"
  ON "tickets" ("tenant_id", "folio");
CREATE UNIQUE INDEX "uq_messages_tenant_idempotency_key"
  ON "messages" ("tenant_id", "idempotency_key");
CREATE UNIQUE INDEX "uq_outbox_events_tenant_idempotency_key"
  ON "outbox_events" ("tenant_id", "idempotency_key");
CREATE UNIQUE INDEX "uq_ai_agents_tenant_slug"
  ON "ai_agents" ("tenant_id", "slug");
CREATE UNIQUE INDEX "uq_ai_topics_tenant_slug"
  ON "ai_topics" ("tenant_id", "slug");
CREATE UNIQUE INDEX "uq_ai_prompts_tenant_topic_version"
  ON "ai_prompts" ("tenant_id", "topic_id", "version");
CREATE UNIQUE INDEX "uq_user_roles_tenant_user_role"
  ON "user_roles" ("tenant_id", "user_id", "role_id");
CREATE UNIQUE INDEX "uq_campaigns_tenant_created_by_idempotency_key"
  ON "campaigns" ("tenant_id", "created_by", "idempotency_key");

-- ── 7. ai_tools: global vs tenant-scoped partial uniques ───────────────────────
-- tenant_id IS NULL  -> at most one global tool per name.
-- tenant_id IS NOT NULL -> at most one tool with that name per tenant; two tenants
-- may reuse the same name and a tenant tool may reuse a global tool's name.
CREATE UNIQUE INDEX "uq_ai_tools_global_name"
  ON "ai_tools" ("name")
  WHERE "tenant_id" IS NULL;
CREATE UNIQUE INDEX "uq_ai_tools_tenant_name"
  ON "ai_tools" ("tenant_id", "name")
  WHERE "tenant_id" IS NOT NULL;

-- ── 8. Re-scope conversation partial uniques by tenant_id ──────────────────────
CREATE UNIQUE INDEX "uq_conversations_active_per_citizen_channel_line"
  ON "conversations" (
    "tenant_id",
    "citizen_id",
    "channel",
    COALESCE("communication_line_id", '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE "status" IN ('open'::"conversation_status", 'in_progress'::"conversation_status");

CREATE UNIQUE INDEX "uq_conversations_canonical_per_citizen_line"
  ON "conversations" (
    "tenant_id",
    "citizen_id",
    "channel",
    COALESCE("communication_line_id", '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE "is_canonical";

-- ── 9. Enforce tenant coherence in conversation_meta trigger ───────────────────
CREATE OR REPLACE FUNCTION public.sync_conversation_line_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  bound_line uuid;
  bound_tenant uuid;
  line_tenant uuid;
BEGIN
  SELECT c.communication_line_id, c.tenant_id
  INTO bound_line, bound_tenant
  FROM conversations c
  WHERE c.id = NEW.conversation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversation % not found', NEW.conversation_id
      USING ERRCODE = '23503';
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM bound_tenant THEN
    RAISE EXCEPTION 'conversation_meta tenant % does not match conversation tenant %',
      NEW.tenant_id, bound_tenant
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' AND NEW.communication_line_id IS NULL THEN
    NEW.communication_line_id := bound_line;
  END IF;

  IF NEW.communication_line_id IS NOT NULL THEN
    SELECT l.tenant_id INTO line_tenant
    FROM communication_lines l
    WHERE l.id = NEW.communication_line_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Communication line % not found', NEW.communication_line_id
        USING ERRCODE = '23503';
    END IF;

    IF line_tenant IS DISTINCT FROM bound_tenant THEN
      RAISE EXCEPTION 'Communication line tenant % does not match conversation tenant %',
        line_tenant, bound_tenant
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF bound_line IS NOT NULL AND bound_line IS DISTINCT FROM NEW.communication_line_id THEN
    RAISE EXCEPTION 'Conversation line cannot be reassigned' USING ERRCODE = '23514';
  END IF;

  UPDATE conversations
  SET communication_line_id = NEW.communication_line_id
  WHERE id = NEW.conversation_id
    AND communication_line_id IS DISTINCT FROM NEW.communication_line_id;

  RETURN NEW;
END;
$$;
