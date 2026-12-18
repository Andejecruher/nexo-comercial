-- Phase 1 Step 1: additive multi-tenant scoping.
-- Adds TenantMembership, optional tenant_id columns, tenant_id indexes and
-- Tenant foreign keys on directly isolated operational tables. No existing
-- global unique constraints are changed and no column is made NOT NULL.
-- Generated with Prisma migrate diff from the baseline database and filtered
-- to exclude unrelated baseline default drift.

ALTER TABLE "ai_agent_topics" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "ai_agents" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "ai_prompts" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "ai_runs" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "ai_tool_calls" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "ai_tools" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "ai_topic_tools" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "ai_topics" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "assignments" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "attachments" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "audit_logs" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "batch_window_claims" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "batch_windows" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "campaign_attachments" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "campaign_recipients" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "campaigns" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "citizen_tags" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "citizens" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "communication_lines" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "conversation_bulk_items" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "conversation_bulk_jobs" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "conversation_meta" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "conversation_reads" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "conversations" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "departments" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "event_checkins" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "event_registrations" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "events" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "export_jobs" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "inbox_events" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "managed_templates" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "message_statuses" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "messages" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "newsletter_subscribers" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "notifications" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "outbox_events" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "realtime_outbox_events" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "tags" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "template_status_events" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "ticket_messages" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "tickets" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "user_invitations" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "user_roles" ADD COLUMN     "tenant_id" UUID;

ALTER TABLE "webhook_event_logs" ADD COLUMN     "tenant_id" UUID;

CREATE TABLE "tenant_memberships" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role_id" UUID,
    "is_owner" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenant_memberships_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "tenant_memberships_user_id_idx" ON "tenant_memberships"("user_id");

CREATE INDEX "tenant_memberships_tenant_id_idx" ON "tenant_memberships"("tenant_id");

CREATE INDEX "tenant_memberships_role_id_idx" ON "tenant_memberships"("role_id");

CREATE UNIQUE INDEX "uq_tenant_memberships_tenant_user" ON "tenant_memberships"("tenant_id", "user_id");

CREATE INDEX "ai_agent_topics_tenant_id_idx" ON "ai_agent_topics"("tenant_id");

CREATE INDEX "ai_agents_tenant_id_idx" ON "ai_agents"("tenant_id");

CREATE INDEX "ai_prompts_tenant_id_idx" ON "ai_prompts"("tenant_id");

CREATE INDEX "ai_runs_tenant_id_idx" ON "ai_runs"("tenant_id");

CREATE INDEX "ai_tool_calls_tenant_id_idx" ON "ai_tool_calls"("tenant_id");

CREATE INDEX "ai_tools_tenant_id_idx" ON "ai_tools"("tenant_id");

CREATE INDEX "ai_topic_tools_tenant_id_idx" ON "ai_topic_tools"("tenant_id");

CREATE INDEX "ai_topics_tenant_id_idx" ON "ai_topics"("tenant_id");

CREATE INDEX "assignments_tenant_id_idx" ON "assignments"("tenant_id");

CREATE INDEX "attachments_tenant_id_idx" ON "attachments"("tenant_id");

CREATE INDEX "audit_logs_tenant_id_idx" ON "audit_logs"("tenant_id");

CREATE INDEX "batch_window_claims_tenant_id_idx" ON "batch_window_claims"("tenant_id");

CREATE INDEX "batch_windows_tenant_id_idx" ON "batch_windows"("tenant_id");

CREATE INDEX "campaign_attachments_tenant_id_idx" ON "campaign_attachments"("tenant_id");

CREATE INDEX "campaign_recipients_tenant_id_idx" ON "campaign_recipients"("tenant_id");

CREATE INDEX "campaigns_tenant_id_idx" ON "campaigns"("tenant_id");

CREATE INDEX "citizen_tags_tenant_id_idx" ON "citizen_tags"("tenant_id");

CREATE INDEX "citizens_tenant_id_idx" ON "citizens"("tenant_id");

CREATE INDEX "communication_lines_tenant_id_idx" ON "communication_lines"("tenant_id");

CREATE INDEX "conversation_bulk_items_tenant_id_idx" ON "conversation_bulk_items"("tenant_id");

CREATE INDEX "conversation_bulk_jobs_tenant_id_idx" ON "conversation_bulk_jobs"("tenant_id");

CREATE INDEX "conversation_meta_tenant_id_idx" ON "conversation_meta"("tenant_id");

CREATE INDEX "conversation_reads_tenant_id_idx" ON "conversation_reads"("tenant_id");

CREATE INDEX "conversations_tenant_id_idx" ON "conversations"("tenant_id");

CREATE INDEX "departments_tenant_id_idx" ON "departments"("tenant_id");

CREATE INDEX "event_checkins_tenant_id_idx" ON "event_checkins"("tenant_id");

CREATE INDEX "event_registrations_tenant_id_idx" ON "event_registrations"("tenant_id");

CREATE INDEX "events_tenant_id_idx" ON "events"("tenant_id");

CREATE INDEX "export_jobs_tenant_id_idx" ON "export_jobs"("tenant_id");

CREATE INDEX "inbox_events_tenant_id_idx" ON "inbox_events"("tenant_id");

CREATE INDEX "managed_templates_tenant_id_idx" ON "managed_templates"("tenant_id");

CREATE INDEX "message_statuses_tenant_id_idx" ON "message_statuses"("tenant_id");

CREATE INDEX "messages_tenant_id_idx" ON "messages"("tenant_id");

CREATE INDEX "newsletter_subscribers_tenant_id_idx" ON "newsletter_subscribers"("tenant_id");

CREATE INDEX "notifications_tenant_id_idx" ON "notifications"("tenant_id");

CREATE INDEX "outbox_events_tenant_id_idx" ON "outbox_events"("tenant_id");

CREATE INDEX "realtime_outbox_events_tenant_id_idx" ON "realtime_outbox_events"("tenant_id");

CREATE INDEX "tags_tenant_id_idx" ON "tags"("tenant_id");

CREATE INDEX "template_status_events_tenant_id_idx" ON "template_status_events"("tenant_id");

CREATE INDEX "ticket_messages_tenant_id_idx" ON "ticket_messages"("tenant_id");

CREATE INDEX "tickets_tenant_id_idx" ON "tickets"("tenant_id");

CREATE INDEX "user_invitations_tenant_id_idx" ON "user_invitations"("tenant_id");

CREATE INDEX "user_roles_tenant_id_idx" ON "user_roles"("tenant_id");

CREATE INDEX "webhook_event_logs_tenant_id_idx" ON "webhook_event_logs"("tenant_id");

ALTER TABLE "export_jobs" ADD CONSTRAINT "export_jobs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "citizens" ADD CONSTRAINT "citizens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "conversations" ADD CONSTRAINT "conversations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "messages" ADD CONSTRAINT "messages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "attachments" ADD CONSTRAINT "attachments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "tags" ADD CONSTRAINT "tags_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "inbox_events" ADD CONSTRAINT "inbox_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "departments" ADD CONSTRAINT "departments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "events" ADD CONSTRAINT "events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "communication_lines" ADD CONSTRAINT "communication_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ai_agents" ADD CONSTRAINT "ai_agents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ai_topics" ADD CONSTRAINT "ai_topics_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ai_prompts" ADD CONSTRAINT "ai_prompts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "newsletter_subscribers" ADD CONSTRAINT "newsletter_subscribers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "tickets" ADD CONSTRAINT "tickets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "campaign_attachments" ADD CONSTRAINT "campaign_attachments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "conversation_bulk_jobs" ADD CONSTRAINT "conversation_bulk_jobs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
