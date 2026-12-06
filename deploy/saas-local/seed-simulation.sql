-- After the 21 SaaS migrations, catalog and local base fixtures. Simulation profile only.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = '';

DO $seed$
DECLARE
  fixture record;
  tenant uuid;
  tenant_active boolean;
  integration uuid;
  integration_enabled boolean;
  new_integration boolean;
  account uuid;
  line uuid;
  phone text;
  quota bigint;
BEGIN
  IF current_database() <> 'nexo_phase01_saas_dev'
    OR current_setting('cluster_name') <> 'nexo-saas-local'
    OR current_setting('server_version_num')::integer NOT BETWEEN 160000 AND 169999
    OR current_user <> 'nexo_migrator' OR session_user <> 'nexo_migrator'
    OR NOT EXISTS (
      SELECT FROM pg_catalog.pg_roles r
      JOIN pg_catalog.pg_namespace n ON n.nspowner = r.oid
      WHERE r.rolname = current_user AND n.nspname = 'saas' AND r.rolcanlogin
        AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members am WHERE am.member = r.oid)
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_database d
          WHERE d.datname = current_database() AND d.datdba = r.oid)
    ) THEN
    RAISE EXCEPTION 'Simulation fixtures require the local SaaS PostgreSQL 16 database and migrator';
  END IF;

  FOR fixture IN
    SELECT * FROM (VALUES
      ('company-a', 'starter', '10000000-0000-4000-8000-000000000002'::uuid,
        '99000101', '99000102', ARRAY['99000103']),
      ('company-b', 'pro', '10000000-0000-4000-8000-000000000003'::uuid,
        '99000201', '99000202', ARRAY['99000203', '99000204'])
    ) AS f(slug, plan_code, owner_id, app_id, waba_id, phones) ORDER BY f.slug
  LOOP
    SELECT t.id, t.status = 'active' INTO STRICT tenant, tenant_active
    FROM saas.tenants t
    JOIN saas.tenant_memberships om ON (om.tenant_id, om.user_id) = (t.id, fixture.owner_id)
    JOIN saas.tenant_member_roles mr ON (mr.tenant_id, mr.membership_id) = (om.tenant_id, om.id)
    JOIN saas.roles r ON (r.tenant_id, r.id) = (mr.tenant_id, mr.role_id)
    WHERE t.slug = fixture.slug AND r.slug = 'owner' AND r.system_role
    FOR NO KEY UPDATE OF t;

    IF NOT EXISTS (
      SELECT FROM saas.subscriptions s
      JOIN saas.plans p ON p.id = s.plan_id
      JOIN saas.plan_modules pm ON (pm.plan_id, pm.module_slug) = (s.plan_id, 'whatsapp')
      JOIN saas.modules m ON m.slug = pm.module_slug
      WHERE s.tenant_id = tenant AND (p.code, p.version) = (fixture.plan_code, 1)
        AND s.status IN ('active', 'trialing') AND s.starts_at <= statement_timestamp()
        AND (s.ends_at IS NULL OR s.ends_at > statement_timestamp()) AND pm.enabled AND m.status = 'active'
    ) OR EXISTS (SELECT FROM saas.whatsapp_pilot_controls p WHERE p.tenant_id = tenant) THEN
      RAISE EXCEPTION 'Unexpected simulation fixture plan or pilot scope: %', fixture.slug;
    END IF;

    -- Trusted bootstrap path: the same claim chain and scoped inserts as the
    -- PostgreSQL simulation tests, without impersonating a signed-in actor.
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id)
    VALUES ('app', fixture.app_id, tenant) ON CONFLICT (kind, external_id) DO NOTHING;
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
    VALUES ('waba', fixture.waba_id, tenant, 'app', fixture.app_id)
    ON CONFLICT (kind, external_id) DO NOTHING;

    INSERT INTO saas.whatsapp_integrations (tenant_id, meta_app_id, name)
    VALUES (tenant, fixture.app_id, fixture.slug || ' simulation')
    ON CONFLICT (meta_app_id) DO NOTHING;
    new_integration := FOUND;
    SELECT i.id, i.enabled INTO STRICT integration, integration_enabled
    FROM saas.whatsapp_integrations i WHERE (i.tenant_id, i.meta_app_id) = (tenant, fixture.app_id)
    FOR UPDATE;

    INSERT INTO saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id, waba_id)
    VALUES (tenant, integration, fixture.app_id, fixture.waba_id)
    ON CONFLICT (waba_id) DO NOTHING;
    SELECT a.id INTO STRICT account FROM saas.whatsapp_business_accounts a
    WHERE (a.tenant_id, a.integration_id, a.meta_app_id, a.waba_id) =
      (tenant, integration, fixture.app_id, fixture.waba_id)
    FOR UPDATE;

    -- The gates are integration-wide: do not opt in a mixed or credentialed scope.
    IF EXISTS (SELECT FROM saas.whatsapp_credentials c
        WHERE (c.tenant_id, c.integration_id) = (tenant, integration))
      OR EXISTS (SELECT FROM saas.whatsapp_business_accounts a
        WHERE (a.tenant_id, a.integration_id) = (tenant, integration) AND a.id <> account)
      OR EXISTS (SELECT FROM saas.whatsapp_lines l
        WHERE (l.tenant_id, l.account_id) = (tenant, account) AND NOT (l.phone_number_id = ANY (fixture.phones))) THEN
      RAISE EXCEPTION 'Unexpected assets in simulation fixture integration: %', fixture.slug;
    END IF;

    quota := NULL;
    FOREACH phone IN ARRAY fixture.phones LOOP
      INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
      VALUES ('phone', phone, tenant, 'waba', fixture.waba_id)
      ON CONFLICT (kind, external_id) DO NOTHING;

      IF EXISTS (SELECT FROM saas.whatsapp_lines l WHERE l.phone_number_id = phone) THEN
        PERFORM FROM saas.whatsapp_lines l
        WHERE (l.tenant_id, l.account_id, l.waba_id, l.phone_number_id) = (tenant, account, fixture.waba_id, phone);
        IF NOT FOUND THEN RAISE EXCEPTION 'Unexpected simulation fixture line scope: %', phone; END IF;
        CONTINUE;
      END IF;

      IF quota IS NULL THEN quota := saas.lock_quota(tenant, 'whatsapp_lines'); END IF;
      IF (SELECT count(*) FROM saas.whatsapp_lines l WHERE l.tenant_id = tenant AND l.enabled) >= quota THEN
        RAISE check_violation USING MESSAGE = 'WhatsApp line quota reached';
      END IF;
      INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
      VALUES (tenant, account, fixture.waba_id, phone, fixture.slug || ' simulation ' || phone)
      RETURNING id INTO STRICT line;

      -- The owner can see every fixture line; the existing shared admin can
      -- see only each tenant's first line. The restricted member has no grant.
      -- Never recreate a removed grant or reset revoked_at on an existing line.
      INSERT INTO saas.communication_line_memberships (tenant_id, line_id, membership_id)
      SELECT m.tenant_id, line, m.id FROM saas.tenant_memberships m
      JOIN saas.tenant_member_roles mr ON (mr.tenant_id, mr.membership_id) = (m.tenant_id, m.id)
      JOIN saas.roles r ON (r.tenant_id, r.id) = (mr.tenant_id, mr.role_id)
      JOIN saas.users u ON u.id = m.user_id
      WHERE m.tenant_id = tenant AND m.status = 'active' AND u.status = 'active' AND r.system_role
        AND ((m.user_id = fixture.owner_id AND r.slug = 'owner')
          OR (m.user_id = '10000000-0000-4000-8000-000000000004'::uuid AND r.slug = 'admin'
            AND phone = fixture.phones[1]));
    END LOOP;

    -- Both plans contract the same checkpoint WhatsApp module. Only the
    -- simulation gates are set; the catalog and receive-only pilot stay intact.
    -- An existing integration's missing or disabled gate is left untouched.
    IF new_integration AND tenant_active AND integration_enabled THEN
      INSERT INTO saas.whatsapp_simulation_gates
        (tenant_id, integration_id, receive, batches, send, media, realtime, assignments)
      VALUES (tenant, integration, true, true, true, true, true, true);
    END IF;
  END LOOP;
END;
$seed$;

CREATE OR REPLACE FUNCTION saas.local_simulation_directory()
RETURNS TABLE (tenant_slug text, tenant_id uuid, integration_id uuid, account_id uuid,
  line_id uuid, meta_app_id text, meta_waba_id text, phone_number_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $directory$
  SELECT t.slug::text, t.id, i.id, a.id, l.id, i.meta_app_id::text, a.waba_id::text, l.phone_number_id::text
  FROM (VALUES
    ('company-a', '99000101', '99000102', '99000103'),
    ('company-b', '99000201', '99000202', '99000203'),
    ('company-b', '99000201', '99000202', '99000204')
  ) AS f(slug, app_id, waba_id, phone_id)
  JOIN saas.tenants t ON t.slug = f.slug
  JOIN saas.whatsapp_integrations i ON (i.tenant_id, i.meta_app_id) = (t.id, f.app_id)
  JOIN saas.whatsapp_business_accounts a ON (a.tenant_id, a.integration_id, a.meta_app_id, a.waba_id) =
    (t.id, i.id, i.meta_app_id, f.waba_id)
  JOIN saas.whatsapp_lines l ON (l.tenant_id, l.account_id, l.waba_id, l.phone_number_id) =
    (t.id, a.id, a.waba_id, f.phone_id)
  JOIN saas.whatsapp_simulation_gates g ON (g.tenant_id, g.integration_id) = (t.id, i.id)
  WHERE t.status = 'active' AND i.enabled AND l.enabled AND g.receive AND g.batches
    AND NOT EXISTS (SELECT FROM saas.whatsapp_pilot_controls p WHERE p.tenant_id = t.id)
    AND NOT EXISTS (SELECT FROM saas.whatsapp_credentials c
      WHERE (c.tenant_id, c.integration_id) = (t.id, i.id))
    AND EXISTS (
      SELECT FROM saas.subscriptions s
      JOIN saas.plan_modules pm ON (pm.plan_id, pm.module_slug) = (s.plan_id, 'whatsapp')
      JOIN saas.modules m ON m.slug = pm.module_slug
      WHERE s.tenant_id = t.id AND s.status IN ('active', 'trialing') AND s.starts_at <= statement_timestamp()
        AND (s.ends_at IS NULL OR s.ends_at > statement_timestamp()) AND pm.enabled AND m.status = 'active'
    )
  ORDER BY t.slug, l.phone_number_id;
$directory$;
REVOKE ALL ON FUNCTION saas.local_simulation_directory()
  FROM PUBLIC, nexo_runtime, nexo_worker, nexo_platform, nexo_receive;
GRANT EXECUTE ON FUNCTION saas.local_simulation_directory() TO nexo_runtime;

COMMIT;
