BEGIN;

INSERT INTO saas.modules (slug, name, technically_available)
VALUES ('whatsapp.foundation', 'WhatsApp Administration', true)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO saas.permissions (slug, module_slug, description) VALUES
  ('whatsapp.read', 'whatsapp.foundation', 'Read WhatsApp configuration'),
  ('whatsapp.manage', 'whatsapp.foundation', 'Manage WhatsApp configuration'),
  ('whatsapp.credentials.rotate', 'whatsapp.foundation', 'Rotate WhatsApp credentials')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO saas.plan_modules (plan_id, module_slug, enabled)
SELECT plan_id, 'whatsapp.foundation', enabled
FROM saas.plan_modules WHERE module_slug = 'whatsapp'
ON CONFLICT (plan_id, module_slug) DO NOTHING;

-- Match the owner/admin grants that Phase 01 provisioning applies to new tenants.
INSERT INTO saas.role_permissions (tenant_id, role_id, permission_slug)
SELECT r.tenant_id, r.id, p.slug FROM saas.roles r CROSS JOIN saas.permissions p
WHERE r.system_role AND r.slug IN ('owner', 'admin') AND p.module_slug = 'whatsapp.foundation'
ON CONFLICT (tenant_id, role_id, permission_slug) DO NOTHING;

-- Trusted inventory only. Runtime can neither list nor claim arbitrary provider IDs.
CREATE TABLE saas.whatsapp_asset_claims (
  kind text NOT NULL,
  external_id varchar(32) NOT NULL CHECK (external_id ~ '^[1-9][0-9]{0,31}$'),
  tenant_id uuid NOT NULL REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  parent_kind text,
  parent_external_id varchar(32),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, external_id),
  UNIQUE (kind, external_id, tenant_id),
  CONSTRAINT whatsapp_claim_exact_key UNIQUE (kind, external_id, tenant_id, parent_kind, parent_external_id),
  CONSTRAINT whatsapp_claim_parent_fkey FOREIGN KEY (parent_kind, parent_external_id, tenant_id)
    REFERENCES saas.whatsapp_asset_claims(kind, external_id, tenant_id) ON DELETE RESTRICT,
  CHECK (
    (kind = 'app' AND parent_kind IS NULL AND parent_external_id IS NULL)
    OR (kind = 'waba' AND parent_kind IS NOT DISTINCT FROM 'app' AND parent_external_id IS NOT NULL)
    OR (kind = 'phone' AND parent_kind IS NOT DISTINCT FROM 'waba' AND parent_external_id IS NOT NULL)
  )
);
CREATE INDEX whatsapp_claim_parent_idx ON saas.whatsapp_asset_claims (parent_kind, parent_external_id, tenant_id);
CREATE INDEX whatsapp_claim_tenant_idx ON saas.whatsapp_asset_claims (tenant_id);

CREATE TABLE saas.whatsapp_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  meta_app_id varchar(32) NOT NULL UNIQUE,
  claim_kind text NOT NULL DEFAULT 'app' CHECK (claim_kind = 'app'),
  name varchar(120) NOT NULL CHECK (length(btrim(name)) > 0),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, meta_app_id),
  CONSTRAINT whatsapp_integration_claim_fkey FOREIGN KEY (claim_kind, meta_app_id, tenant_id)
    REFERENCES saas.whatsapp_asset_claims(kind, external_id, tenant_id) ON DELETE RESTRICT
);

CREATE TABLE saas.whatsapp_business_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  meta_app_id varchar(32) NOT NULL,
  waba_id varchar(32) NOT NULL UNIQUE,
  claim_kind text NOT NULL DEFAULT 'waba' CHECK (claim_kind = 'waba'),
  parent_claim_kind text NOT NULL DEFAULT 'app' CHECK (parent_claim_kind = 'app'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id, waba_id),
  CONSTRAINT whatsapp_account_integration_fkey FOREIGN KEY (tenant_id, integration_id, meta_app_id)
    REFERENCES saas.whatsapp_integrations(tenant_id, id, meta_app_id) ON DELETE RESTRICT,
  CONSTRAINT whatsapp_account_claim_fkey FOREIGN KEY (claim_kind, waba_id, tenant_id, parent_claim_kind, meta_app_id)
    REFERENCES saas.whatsapp_asset_claims(kind, external_id, tenant_id, parent_kind, parent_external_id) ON DELETE RESTRICT
);
CREATE INDEX whatsapp_account_integration_idx ON saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id);

CREATE TABLE saas.whatsapp_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  waba_id varchar(32) NOT NULL,
  phone_number_id varchar(32) NOT NULL UNIQUE,
  claim_kind text NOT NULL DEFAULT 'phone' CHECK (claim_kind = 'phone'),
  parent_claim_kind text NOT NULL DEFAULT 'waba' CHECK (parent_claim_kind = 'waba'),
  channel text NOT NULL DEFAULT 'whatsapp' CHECK (channel = 'whatsapp'),
  provider text NOT NULL DEFAULT 'meta' CHECK (provider = 'meta'),
  name varchar(120) NOT NULL CHECK (length(btrim(name)) > 0),
  display_phone varchar(32) CHECK (display_phone ~ '^[+0-9 ().-]*[0-9][+0-9 ().-]*$'),
  enabled boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false CHECK (NOT is_default OR enabled),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT whatsapp_line_account_fkey FOREIGN KEY (tenant_id, account_id, waba_id)
    REFERENCES saas.whatsapp_business_accounts(tenant_id, id, waba_id) ON DELETE RESTRICT,
  CONSTRAINT whatsapp_line_claim_fkey FOREIGN KEY (claim_kind, phone_number_id, tenant_id, parent_claim_kind, waba_id)
    REFERENCES saas.whatsapp_asset_claims(kind, external_id, tenant_id, parent_kind, parent_external_id) ON DELETE RESTRICT
);
CREATE INDEX whatsapp_line_account_idx ON saas.whatsapp_lines (tenant_id, account_id, waba_id);
CREATE INDEX whatsapp_line_active_idx ON saas.whatsapp_lines (tenant_id) WHERE enabled;
CREATE UNIQUE INDEX whatsapp_line_default_idx ON saas.whatsapp_lines (tenant_id, channel)
  WHERE enabled AND is_default;

CREATE TABLE saas.whatsapp_credentials (
  tenant_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('app_secret', 'access_token', 'verify_token')),
  -- Version prefix, 12-byte nonce, 16-byte tag and authenticated ciphertext.
  encrypted bytea NOT NULL CHECK (
    CASE WHEN octet_length(encrypted) BETWEEN 30 AND 4125 THEN get_byte(encrypted, 0) = 1 ELSE false END
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, integration_id, kind),
  CONSTRAINT whatsapp_credential_integration_fkey FOREIGN KEY (tenant_id, integration_id)
    REFERENCES saas.whatsapp_integrations(tenant_id, id) ON DELETE RESTRICT
);

DO $rls$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'whatsapp_asset_claims', 'whatsapp_integrations', 'whatsapp_business_accounts',
    'whatsapp_lines', 'whatsapp_credentials'
  ] LOOP
    EXECUTE format('ALTER TABLE saas.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE saas.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY migrator ON saas.%I TO nexo_migrator USING (true) WITH CHECK (true)', relation);
  END LOOP;
END;
$rls$;

-- Administrative catalog availability must not outlive the underlying contracted module.
CREATE FUNCTION saas.whatsapp_authorized(p_tenant uuid, p_permission text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT p_permission IN ('whatsapp.read', 'whatsapp.manage', 'whatsapp.credentials.rotate')
    AND saas.authorized(p_tenant, p_permission)
    AND EXISTS (
      SELECT FROM saas.entitlements(p_tenant) e WHERE e.slug = 'whatsapp' AND e.contracted
    );
$$;
GRANT EXECUTE ON FUNCTION saas.whatsapp_authorized(uuid,text) TO nexo_runtime;

CREATE FUNCTION saas.record_whatsapp_event(
  p_tenant uuid, p_permission text, p_action text, p_target uuid
) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  -- A write may have waited behind a row, quota or uniqueness lock. Recheck before committing its effects.
  IF NOT saas.whatsapp_authorized(p_tenant, p_permission) THEN RAISE insufficient_privilege; END IF;
  PERFORM saas.record_tenant_event(p_tenant, p_action, p_target);
END;
$$;

-- Tenant-scoped line reads have no provider secrets. All writes go through the audited functions below.
GRANT SELECT ON saas.whatsapp_lines TO nexo_runtime;
CREATE POLICY runtime_read ON saas.whatsapp_lines FOR SELECT TO nexo_runtime
  USING (saas.whatsapp_authorized(tenant_id, 'whatsapp.read'));

CREATE FUNCTION saas.whatsapp_configuration(p_tenant uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  IF NOT saas.whatsapp_authorized(p_tenant, 'whatsapp.read') THEN RAISE insufficient_privilege; END IF;
  RETURN jsonb_build_object(
    'operational', false,
    'quota', jsonb_build_object(
      'limit', COALESCE((
        SELECT l.value FROM saas.subscriptions s JOIN saas.plan_limits l ON l.plan_id = s.plan_id
        WHERE s.tenant_id = p_tenant AND s.status IN ('active', 'trialing')
          AND l.limit_key = 'whatsapp_lines' AND s.starts_at <= statement_timestamp()
          AND (s.ends_at IS NULL OR s.ends_at > statement_timestamp())
      ), 0)::text,
      'active', (SELECT count(*)::text FROM saas.whatsapp_lines
        WHERE tenant_id = p_tenant AND enabled)
    ),
    'integrations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', i.id, 'metaAppId', i.meta_app_id, 'name', i.name, 'enabled', i.enabled,
        'credentialsConfigured', (
          SELECT count(*) = 3 FROM saas.whatsapp_credentials c
          WHERE (c.tenant_id, c.integration_id) = (i.tenant_id, i.id)
        ),
        'providerValidation', 'not_verified'
      ) ORDER BY i.created_at, i.id)
      FROM saas.whatsapp_integrations i WHERE i.tenant_id = p_tenant
    ), '[]'::jsonb),
    'accounts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', a.id, 'integrationId', a.integration_id,
        'wabaId', a.waba_id) ORDER BY a.created_at, a.id)
      FROM saas.whatsapp_business_accounts a WHERE a.tenant_id = p_tenant
    ), '[]'::jsonb),
    'lines', COALESCE((
      SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', l.id, 'accountId', l.account_id, 'phoneNumberId', l.phone_number_id, 'name', l.name,
        'displayPhone', l.display_phone, 'channel', l.channel, 'provider', l.provider,
        'enabled', l.enabled, 'isDefault', l.is_default
      )) ORDER BY l.created_at, l.id)
      FROM saas.whatsapp_lines l WHERE l.tenant_id = p_tenant
    ), '[]'::jsonb)
  );
END;
$$;

CREATE FUNCTION saas.create_whatsapp_integration(p_tenant uuid, p_app text, p_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE created uuid;
BEGIN
  IF NOT saas.whatsapp_authorized(p_tenant, 'whatsapp.manage') THEN RAISE insufficient_privilege; END IF;
  INSERT INTO saas.whatsapp_integrations (tenant_id, meta_app_id, name)
    SELECT c.tenant_id, c.external_id, p_name FROM saas.whatsapp_asset_claims c
    WHERE (c.kind, c.external_id, c.tenant_id) = ('app', p_app, p_tenant)
    RETURNING id INTO STRICT created;
  PERFORM saas.record_whatsapp_event(p_tenant, 'whatsapp.manage', 'whatsapp.integration.create', created);
  RETURN created;
END;
$$;

CREATE FUNCTION saas.update_whatsapp_integration(
  p_tenant uuid, p_id uuid, p_name text, p_enabled boolean
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  IF NOT saas.whatsapp_authorized(p_tenant, 'whatsapp.manage') THEN RAISE insufficient_privilege; END IF;
  UPDATE saas.whatsapp_integrations SET name = COALESCE(p_name, name),
    enabled = COALESCE(p_enabled, enabled), updated_at = now()
    WHERE (tenant_id, id) = (p_tenant, p_id);
  IF NOT FOUND THEN RAISE no_data_found; END IF;
  PERFORM saas.record_whatsapp_event(p_tenant, 'whatsapp.manage', 'whatsapp.integration.update', p_id);
END;
$$;

CREATE FUNCTION saas.create_whatsapp_account(p_tenant uuid, p_integration uuid, p_waba text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE created uuid;
BEGIN
  IF NOT saas.whatsapp_authorized(p_tenant, 'whatsapp.manage') THEN RAISE insufficient_privilege; END IF;
  INSERT INTO saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id, waba_id)
    SELECT i.tenant_id, i.id, i.meta_app_id, c.external_id
    FROM saas.whatsapp_integrations i JOIN saas.whatsapp_asset_claims c
      ON (c.tenant_id, c.parent_kind, c.parent_external_id) = (i.tenant_id, 'app', i.meta_app_id)
    WHERE (i.tenant_id, i.id, c.kind, c.external_id) = (p_tenant, p_integration, 'waba', p_waba)
    RETURNING id INTO STRICT created;
  PERFORM saas.record_whatsapp_event(p_tenant, 'whatsapp.manage', 'whatsapp.account.create', created);
  RETURN created;
END;
$$;

CREATE FUNCTION saas.create_whatsapp_line(
  p_tenant uuid, p_account uuid, p_phone text, p_name text, p_display text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  account_waba varchar(32);
  created uuid;
  quota bigint;
BEGIN
  IF NOT saas.whatsapp_authorized(p_tenant, 'whatsapp.manage') THEN RAISE insufficient_privilege; END IF;
  SELECT a.waba_id INTO STRICT account_waba
    FROM saas.whatsapp_business_accounts a JOIN saas.whatsapp_asset_claims c
      ON (c.tenant_id, c.parent_kind, c.parent_external_id) = (a.tenant_id, 'waba', a.waba_id)
    WHERE (a.tenant_id, a.id, c.kind, c.external_id) = (p_tenant, p_account, 'phone', p_phone);

  quota := saas.lock_quota(p_tenant, 'whatsapp_lines');
  IF (SELECT count(*) FROM saas.whatsapp_lines WHERE tenant_id = p_tenant AND enabled) >= quota THEN
    RAISE check_violation USING MESSAGE = 'WhatsApp line quota reached';
  END IF;
  INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name, display_phone)
    VALUES (p_tenant, p_account, account_waba, p_phone, p_name, p_display) RETURNING id INTO STRICT created;
  PERFORM saas.record_whatsapp_event(p_tenant, 'whatsapp.manage', 'whatsapp.line.create', created);
  RETURN created;
END;
$$;

CREATE FUNCTION saas.update_whatsapp_line(
  p_tenant uuid, p_id uuid, p_name text, p_set_display boolean, p_display text,
  p_enabled boolean, p_default boolean
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  line saas.whatsapp_lines%ROWTYPE;
  quota bigint;
  next_enabled boolean;
  next_default boolean;
BEGIN
  IF NOT saas.whatsapp_authorized(p_tenant, 'whatsapp.manage') THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM saas.whatsapp_lines WHERE (tenant_id, id) = (p_tenant, p_id);
  IF NOT FOUND THEN RAISE no_data_found; END IF;

  quota := saas.lock_quota(p_tenant, 'whatsapp_lines');
  SELECT * INTO STRICT line FROM saas.whatsapp_lines WHERE (tenant_id, id) = (p_tenant, p_id);
  next_enabled := COALESCE(p_enabled, line.enabled);
  IF p_default IS TRUE AND NOT next_enabled THEN
    RAISE check_violation USING MESSAGE = 'A default WhatsApp line must be enabled';
  END IF;
  IF next_enabled AND NOT line.enabled
    AND (SELECT count(*) FROM saas.whatsapp_lines WHERE tenant_id = p_tenant AND enabled) >= quota THEN
    RAISE check_violation USING MESSAGE = 'WhatsApp line quota reached';
  END IF;

  next_default := next_enabled AND COALESCE(p_default, line.is_default);
  IF p_default IS TRUE THEN
    UPDATE saas.whatsapp_lines SET is_default = false, updated_at = now()
      WHERE tenant_id = p_tenant AND channel = line.channel AND id <> p_id AND enabled AND is_default;
  END IF;
  UPDATE saas.whatsapp_lines SET name = COALESCE(p_name, name),
    display_phone = CASE WHEN p_set_display THEN p_display ELSE display_phone END,
    enabled = next_enabled, is_default = next_default, updated_at = now()
    WHERE (tenant_id, id) = (p_tenant, p_id);
  PERFORM saas.record_whatsapp_event(p_tenant, 'whatsapp.manage', 'whatsapp.line.update', p_id);
END;
$$;

CREATE FUNCTION saas.rotate_whatsapp_credentials(
  p_tenant uuid, p_id uuid, p_app_secret bytea, p_access_token bytea, p_verify_token bytea
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
BEGIN
  IF NOT saas.whatsapp_authorized(p_tenant, 'whatsapp.credentials.rotate') THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM saas.whatsapp_integrations WHERE (tenant_id, id) = (p_tenant, p_id) FOR UPDATE;
  IF NOT FOUND THEN RAISE no_data_found; END IF;
  INSERT INTO saas.whatsapp_credentials (tenant_id, integration_id, kind, encrypted)
    SELECT p_tenant, p_id, c.kind, c.encrypted
    FROM (VALUES ('app_secret', p_app_secret), ('access_token', p_access_token), ('verify_token', p_verify_token))
      AS c(kind, encrypted)
    WHERE c.encrypted IS NOT NULL
    ON CONFLICT (tenant_id, integration_id, kind)
      DO UPDATE SET encrypted = EXCLUDED.encrypted, updated_at = now();
  IF NOT FOUND THEN RAISE check_violation USING MESSAGE = 'No credentials supplied'; END IF;
  PERFORM saas.record_whatsapp_event(p_tenant, 'whatsapp.credentials.rotate', 'whatsapp.credentials.rotate', p_id);
END;
$$;

GRANT EXECUTE ON FUNCTION saas.whatsapp_configuration(uuid),
  saas.create_whatsapp_integration(uuid,text,text), saas.update_whatsapp_integration(uuid,uuid,text,boolean),
  saas.create_whatsapp_account(uuid,uuid,text), saas.create_whatsapp_line(uuid,uuid,text,text,text),
  saas.update_whatsapp_line(uuid,uuid,text,boolean,text,boolean,boolean),
  saas.rotate_whatsapp_credentials(uuid,uuid,bytea,bytea,bytea) TO nexo_runtime;

COMMIT;
