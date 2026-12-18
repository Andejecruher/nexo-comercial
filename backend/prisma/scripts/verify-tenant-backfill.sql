-- Step 2: read-only audit for the tenant_id backfill.
--
-- Usage:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/prisma/scripts/verify-tenant-backfill.sql
--
-- Reports:
--   1. For every migrated table: total rows, rows with tenant_id IS NULL and
--      status. ai_tools is listed as global-exempt because system tools are
--      intentionally kept with tenant_id IS NULL.
--   2. Parent-child coherence: rows where child.tenant_id differs from
--      parent.tenant_id (IS DISTINCT FROM, so one-sided NULLs also fail),
--      covering the 13 child tables plus messages, tickets, event_registrations,
--      ticket_messages and campaign_recipients parent relations.
--   3. Summary of unexpected NULL tenant_id rows and cross-tenant mismatches.

\set ON_ERROR_STOP on

BEGIN;

CREATE TEMP TABLE _verify_null_counts (
  table_group text NOT NULL,
  table_name text NOT NULL,
  total_rows bigint NOT NULL,
  null_tenant_id bigint NOT NULL,
  status text NOT NULL
) ON COMMIT DROP;

CREATE TEMP TABLE _verify_coherence (
  relation_name text NOT NULL,
  child_table text NOT NULL,
  fk_column text NOT NULL,
  parent_table text NOT NULL,
  mismatched_rows bigint NOT NULL,
  status text NOT NULL
) ON COMMIT DROP;

-- 1. NULL tenant_id counts for all tables covered by the backfill.
DO $$
DECLARE
  v_table text;
  v_total bigint;
  v_nulls bigint;
  v_root text[] := ARRAY[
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
    'audit_logs',
    'notifications',
    'user_roles',
    'user_invitations',
    'webhook_event_logs',
    'realtime_outbox_events',
    'template_status_events',
    'managed_templates',
    'batch_windows',
    'batch_window_claims'
  ];
  v_child text[] := ARRAY[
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
  FOREACH v_table IN ARRAY v_root LOOP
    EXECUTE format(
      'SELECT count(*), count(*) FILTER (WHERE tenant_id IS NULL) FROM %I',
      v_table
    ) INTO v_total, v_nulls;

    INSERT INTO _verify_null_counts
    VALUES ('root', v_table, v_total, v_nulls, CASE WHEN v_nulls = 0 THEN 'OK' ELSE 'FAIL' END);
  END LOOP;

  FOREACH v_table IN ARRAY v_child LOOP
    EXECUTE format(
      'SELECT count(*), count(*) FILTER (WHERE tenant_id IS NULL) FROM %I',
      v_table
    ) INTO v_total, v_nulls;

    INSERT INTO _verify_null_counts
    VALUES ('child', v_table, v_total, v_nulls, CASE WHEN v_nulls = 0 THEN 'OK' ELSE 'FAIL' END);
  END LOOP;

  -- Global system tools: NULL tenant_id is the expected state.
  SELECT count(*), count(*) FILTER (WHERE tenant_id IS NULL)
  INTO v_total, v_nulls
  FROM ai_tools;
  INSERT INTO _verify_null_counts
  VALUES ('global-exempt', 'ai_tools', v_total, v_nulls, 'OK (global-exempt)');
END $$;

-- 2. Parent-child tenant coherence (child.tenant_id IS DISTINCT FROM parent.tenant_id).
DO $$
DECLARE
  v_rel record;
  v_count bigint;
BEGIN
  FOR v_rel IN
    SELECT * FROM (VALUES
      ('conversation_meta -> conversations', 'conversation_meta', 'conversation_id', 'conversations'),
      ('conversation_reads -> conversations', 'conversation_reads', 'conversation_id', 'conversations'),
      ('message_statuses -> messages', 'message_statuses', 'message_id', 'messages'),
      ('assignments -> conversations', 'assignments', 'conversation_id', 'conversations'),
      ('ticket_messages -> tickets', 'ticket_messages', 'ticket_id', 'tickets'),
      ('citizen_tags -> citizens', 'citizen_tags', 'citizen_id', 'citizens'),
      ('event_registrations -> events', 'event_registrations', 'event_id', 'events'),
      ('event_checkins -> events', 'event_checkins', 'event_id', 'events'),
      ('campaign_recipients -> campaigns', 'campaign_recipients', 'campaign_id', 'campaigns'),
      ('ai_topic_tools -> ai_topics', 'ai_topic_tools', 'topic_id', 'ai_topics'),
      ('ai_agent_topics -> ai_agents', 'ai_agent_topics', 'agent_id', 'ai_agents'),
      ('ai_tool_calls -> ai_runs', 'ai_tool_calls', 'run_id', 'ai_runs'),
      ('conversation_bulk_items -> conversation_bulk_jobs', 'conversation_bulk_items', 'jobId', 'conversation_bulk_jobs'),
      ('messages -> conversations', 'messages', 'conversation_id', 'conversations'),
      ('tickets -> conversations', 'tickets', 'conversation_id', 'conversations'),
      ('event_registrations -> citizens', 'event_registrations', 'citizen_id', 'citizens'),
      ('ticket_messages -> messages', 'ticket_messages', 'message_id', 'messages'),
      ('campaign_recipients -> citizens', 'campaign_recipients', 'citizen_id', 'citizens')
    ) AS rel(relation_name, child_table, fk_column, parent_table)
  LOOP
    EXECUTE format(
      'SELECT count(*) '
      'FROM %I c JOIN %I p ON c.%I = p.id '
      'WHERE c.tenant_id IS DISTINCT FROM p.tenant_id',
      v_rel.child_table,
      v_rel.parent_table,
      v_rel.fk_column
    ) INTO v_count;

    INSERT INTO _verify_coherence
    VALUES (
      v_rel.relation_name,
      v_rel.child_table,
      v_rel.fk_column,
      v_rel.parent_table,
      v_count,
      CASE WHEN v_count = 0 THEN 'OK' ELSE 'FAIL' END
    );
  END LOOP;
END $$;

\echo ''
\echo '1) NULL tenant_id audit (ai_tools expected NULL = global system tools):'
SELECT table_group, table_name, total_rows, null_tenant_id, status
FROM _verify_null_counts
ORDER BY
  CASE table_group WHEN 'root' THEN 1 WHEN 'child' THEN 2 ELSE 3 END,
  table_name;

\echo ''
\echo '2) Parent-child tenant coherence:'
SELECT relation_name, mismatched_rows, status
FROM _verify_coherence
ORDER BY relation_name;

\echo ''
\echo '3) Summary:'
SELECT
  (SELECT count(*) FROM _verify_null_counts
   WHERE table_group <> 'global-exempt' AND null_tenant_id > 0) AS tables_with_unexpected_nulls,
  COALESCE((SELECT sum(null_tenant_id) FROM _verify_null_counts
   WHERE table_group <> 'global-exempt'), 0) AS unexpected_null_rows,
  (SELECT null_tenant_id FROM _verify_null_counts WHERE table_name = 'ai_tools') AS ai_tools_global_nulls,
  (SELECT count(*) FROM _verify_coherence
   WHERE mismatched_rows > 0) AS relations_with_mismatches,
  COALESCE((SELECT sum(mismatched_rows) FROM _verify_coherence), 0) AS mismatched_rows_total;

COMMIT;
