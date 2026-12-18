-- Step 2: idempotent backfill of tenant_id for existing data.
--
-- Usage:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/prisma/scripts/backfill-tenant-id.sql
--   BACKFILL_TENANT_SLUG=my-tenant psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -f backend/prisma/scripts/backfill-tenant-id.sql
--
-- Tenant selection:
--   * BACKFILL_TENANT_SLUG (or -v backfill_tenant_slug=...) selects an existing
--     tenant by slug. If no tenants exist, a new active tenant is created with
--     that slug. If tenants exist but the requested slug is missing, the script
--     aborts instead of guessing.
--   * Without a slug, the oldest tenant (created_at ASC, id ASC) is reused. If
--     the tenants table is empty, an active tenant with slug 'default' is
--     created using safe placeholder values and owner_id = NULL.
--
-- Scope / idempotency:
--   * Root tables are updated only where tenant_id IS NULL.
--   * Child tables inherit tenant_id from their parent only where the child
--     tenant_id IS NULL and the parent tenant_id is already populated.
--   * Existing non-NULL tenant_id values are never overwritten.
--   * ai_tools is intentionally NOT backfilled: system tools stay global with
--     tenant_id IS NULL. Tenant-scoped tools may be assigned explicitly later.
--   * tenant_memberships is upserted per (tenant_id, user_id); repeated runs do
--     not duplicate rows or rewrite unchanged ownership/role state.
--
-- This script does not alter constraints, uniques or nullability (Step 3 owns
-- those changes).

\set ON_ERROR_STOP on

\if :{?backfill_tenant_slug}
\else
\getenv backfill_tenant_slug BACKFILL_TENANT_SLUG
\endif

\if :{?backfill_tenant_slug}
\set backfill_slug_explicit true
\else
\set backfill_tenant_slug default
\set backfill_slug_explicit false
\endif

SELECT
  COALESCE(NULLIF(btrim(:'backfill_tenant_slug'), ''), 'default') AS backfill_tenant_slug,
  CASE
    WHEN NULLIF(btrim(:'backfill_tenant_slug'), '') IS NULL THEN 'false'
    ELSE :'backfill_slug_explicit'
  END AS backfill_slug_explicit
\gset

BEGIN;

CREATE TEMP TABLE _backfill_config (
  slug text NOT NULL,
  slug_explicit boolean NOT NULL
) ON COMMIT DROP;

INSERT INTO _backfill_config (slug, slug_explicit)
VALUES (:'backfill_tenant_slug', :'backfill_slug_explicit'::boolean);

CREATE TEMP TABLE _backfill_context (
  tenant_id uuid NOT NULL,
  tenant_slug text NOT NULL
) ON COMMIT DROP;

CREATE TEMP TABLE _backfill_report (
  id bigserial PRIMARY KEY,
  phase text NOT NULL,
  object_name text NOT NULL,
  rows_affected bigint NOT NULL
) ON COMMIT DROP;

-- 1. Bootstrap / resolve the target tenant and report whether it was created.
DO $$
DECLARE
  v_slug text;
  v_explicit boolean;
  v_tenant_id uuid;
  v_tenant_count bigint;
BEGIN
  SELECT slug, slug_explicit INTO v_slug, v_explicit FROM _backfill_config;
  SELECT count(*) INTO v_tenant_count FROM tenants;

  IF v_explicit THEN
    SELECT id INTO v_tenant_id FROM tenants WHERE slug = v_slug;
    IF v_tenant_id IS NULL AND v_tenant_count > 0 THEN
      RAISE EXCEPTION 'Tenant with slug "%" not found (BACKFILL_TENANT_SLUG); refusing to guess', v_slug;
    END IF;
  ELSIF v_tenant_count > 0 THEN
    SELECT id INTO v_tenant_id
    FROM tenants
    ORDER BY created_at ASC, id ASC
    LIMIT 1;
  END IF;

  IF v_tenant_id IS NULL THEN
    INSERT INTO tenants (
      id, name, slug, contact_email, contact_phone, timezone, currency,
      owner_id, status, created_at, updated_at
    )
    VALUES (
      gen_random_uuid(),
      'Default Workspace',
      v_slug,
      'backfill@example.invalid',
      NULL,
      'America/Mexico_City',
      'MXN',
      NULL,
      'active'::tenant_status,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    )
    RETURNING id INTO v_tenant_id;

    INSERT INTO _backfill_report (phase, object_name, rows_affected)
    VALUES ('bootstrap', 'tenants', 1);
  ELSE
    INSERT INTO _backfill_report (phase, object_name, rows_affected)
    VALUES ('bootstrap', 'tenants', 0);
  END IF;

  INSERT INTO _backfill_context (tenant_id, tenant_slug)
  SELECT t.id, t.slug FROM tenants t WHERE t.id = v_tenant_id;
END $$;

-- 2. Backfill root tables (tenant_id IS NULL -> target tenant).
DO $$
DECLARE
  v_tenant_id uuid;
  v_table text;
  v_rows bigint;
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
BEGIN
  SELECT tenant_id INTO v_tenant_id FROM _backfill_context LIMIT 1;

  FOREACH v_table IN ARRAY v_tables LOOP
    EXECUTE format(
      'UPDATE %I SET tenant_id = $1 WHERE tenant_id IS NULL',
      v_table
    ) USING v_tenant_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;

    INSERT INTO _backfill_report (phase, object_name, rows_affected)
    VALUES ('root', v_table, v_rows);
  END LOOP;

  -- ai_tools is intentionally omitted: system tools remain global
  -- (tenant_id IS NULL) unless explicitly assigned to a tenant.
  INSERT INTO _backfill_report (phase, object_name, rows_affected)
  VALUES ('exempt', 'ai_tools (global, intentionally left NULL)', 0);
END $$;

-- 3. Backfill child tables by inheriting tenant_id from their parent.
DO $$
DECLARE
  v_tenant_id uuid;
  v_rel record;
  v_rows bigint;
BEGIN
  SELECT tenant_id INTO v_tenant_id FROM _backfill_context LIMIT 1;

  FOR v_rel IN
    SELECT * FROM (VALUES
      ('conversation_meta', 'conversation_id', 'conversations'),
      ('conversation_reads', 'conversation_id', 'conversations'),
      ('message_statuses', 'message_id', 'messages'),
      ('assignments', 'conversation_id', 'conversations'),
      ('ticket_messages', 'ticket_id', 'tickets'),
      ('citizen_tags', 'citizen_id', 'citizens'),
      ('event_registrations', 'event_id', 'events'),
      ('event_checkins', 'event_id', 'events'),
      ('campaign_recipients', 'campaign_id', 'campaigns'),
      ('ai_topic_tools', 'topic_id', 'ai_topics'),
      ('ai_agent_topics', 'agent_id', 'ai_agents'),
      ('ai_tool_calls', 'run_id', 'ai_runs'),
      ('conversation_bulk_items', 'jobId', 'conversation_bulk_jobs')
    ) AS rel(child_table, fk_column, parent_table)
  LOOP
    EXECUTE format(
      'UPDATE %I c SET tenant_id = p.tenant_id '
      'FROM %I p '
      'WHERE c.%I = p.id '
      '  AND c.tenant_id IS NULL '
      '  AND p.tenant_id IS NOT NULL',
      v_rel.child_table,
      v_rel.parent_table,
      v_rel.fk_column
    );
    GET DIAGNOSTICS v_rows = ROW_COUNT;

    INSERT INTO _backfill_report (phase, object_name, rows_affected)
    VALUES ('child', v_rel.child_table, v_rows);
  END LOOP;
END $$;

-- 4. Populate tenant_memberships for every existing user.
--    isOwner is true only when the user owns the selected tenant.
--    roleId is the user's primary role from user_roles: a role scoped to the
--    selected tenant is preferred, then earliest assigned_at, then id.
DO $$
DECLARE
  v_tenant_id uuid;
  v_rows bigint;
BEGIN
  SELECT tenant_id INTO v_tenant_id FROM _backfill_context LIMIT 1;

  INSERT INTO tenant_memberships (
    tenant_id, user_id, role_id, is_owner, status, created_at, updated_at
  )
  SELECT
    v_tenant_id,
    u.id,
    (
      SELECT ur.role_id
      FROM user_roles ur
      WHERE ur.user_id = u.id
      ORDER BY (ur.tenant_id = v_tenant_id) DESC, ur.assigned_at ASC, ur.id ASC
      LIMIT 1
    ),
    EXISTS (
      SELECT 1
      FROM tenants t
      WHERE t.id = v_tenant_id AND t.owner_id = u.id
    ),
    'active',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  FROM users u
  ON CONFLICT (tenant_id, user_id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        is_owner = EXCLUDED.is_owner,
        updated_at = CURRENT_TIMESTAMP
  WHERE tenant_memberships.role_id IS DISTINCT FROM EXCLUDED.role_id
     OR tenant_memberships.is_owner IS DISTINCT FROM EXCLUDED.is_owner;

  GET DIAGNOSTICS v_rows = ROW_COUNT;

  INSERT INTO _backfill_report (phase, object_name, rows_affected)
  VALUES ('memberships', 'tenant_memberships (upserted)', v_rows);
END $$;

\echo ''
\echo 'Target tenant:'
SELECT tenant_slug, tenant_id FROM _backfill_context;

\echo ''
\echo 'Backfill report (idempotent; rerun should report 0 rows affected):'
SELECT id, phase, object_name, rows_affected
FROM _backfill_report
ORDER BY id;

COMMIT;
