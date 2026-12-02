BEGIN;

DO $preflight$
BEGIN
  IF current_user <> 'nexo_migrator'
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname = 'saas' AND nspowner = current_user::regrole)
    OR EXISTS (
      SELECT FROM pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
        AND (schemaname, tablename) <> ('saas', '_prisma_migrations')
    ) THEN
    RAISE EXCEPTION 'SaaS baseline requires nexo_migrator and a dedicated empty SaaS database';
  END IF;
END;
$preflight$;

REVOKE ALL ON SCHEMA saas FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
CREATE EXTENSION pgcrypto WITH SCHEMA saas;

CREATE TABLE saas.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email varchar(320) NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND length(email) > 0),
  password_hash text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  authz_version integer NOT NULL DEFAULT 1 CHECK (authz_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE saas.refresh_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES saas.users(id) ON DELETE RESTRICT,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  authz_version integer NOT NULL CHECK (authz_version > 0),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON saas.refresh_sessions (user_id, expires_at);
CREATE TABLE saas.password_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES saas.users(id) ON DELETE RESTRICT,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON saas.password_resets (user_id, expires_at);
CREATE TABLE saas.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES saas.users(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE saas.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug varchar(63) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
    AND slug NOT IN ('admin', 'api', 'auth', 'app', 'www', 'assets', 'platform', 'login')),
  legal_name varchar(255) NOT NULL CHECK (length(btrim(legal_name)) > 0),
  status varchar(16) NOT NULL DEFAULT 'provisioning' CHECK (status IN ('provisioning','active','suspended','archived')),
  ownership_revision bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON saas.tenants (status, id);
CREATE TABLE saas.tenant_settings (
  tenant_id uuid PRIMARY KEY REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  timezone varchar(64) NOT NULL DEFAULT 'America/Mexico_City',
  locale varchar(16) NOT NULL DEFAULT 'es-MX',
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE saas.tenant_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES saas.users(id) ON DELETE RESTRICT,
  status varchar(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  authz_version bigint NOT NULL DEFAULT 1 CHECK (authz_version > 0),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id)
);
CREATE INDEX ON saas.tenant_memberships (user_id, status, tenant_id);
CREATE TABLE saas.tenant_branding (
  tenant_id uuid PRIMARY KEY REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  app_name varchar(80) NOT NULL DEFAULT 'Nexo Comercial',
  short_name varchar(32) NOT NULL DEFAULT 'Nexo',
  primary_color varchar(7) NOT NULL DEFAULT '#1d4ed8' CHECK (primary_color ~ '^#[0-9A-Fa-f]{6}$'),
  accent_color varchar(7) NOT NULL DEFAULT '#0f766e' CHECK (accent_color ~ '^#[0-9A-Fa-f]{6}$'),
  font_family varchar(20) NOT NULL DEFAULT 'system' CHECK (font_family IN ('system', 'sans', 'serif')),
  default_theme varchar(8) NOT NULL DEFAULT 'system' CHECK (default_theme IN ('system', 'light', 'dark')),
  support_email varchar(320),
  hide_nexo_brand boolean NOT NULL DEFAULT false,
  public_enabled boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE saas.modules (
  slug varchar(80) PRIMARY KEY,
  name varchar(120) NOT NULL,
  technically_available boolean NOT NULL DEFAULT false,
  status varchar(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE saas.permissions (
  slug varchar(100) PRIMARY KEY,
  module_slug varchar(80) REFERENCES saas.modules(slug) ON DELETE RESTRICT,
  description text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE saas.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  slug varchar(80) NOT NULL,
  name varchar(120) NOT NULL,
  system_role boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, slug)
);
CREATE TABLE saas.role_permissions (
  tenant_id uuid NOT NULL,
  role_id uuid NOT NULL,
  permission_slug varchar(100) NOT NULL REFERENCES saas.permissions(slug) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, role_id, permission_slug),
  FOREIGN KEY (tenant_id, role_id) REFERENCES saas.roles(tenant_id, id) ON DELETE RESTRICT
);
CREATE TABLE saas.tenant_member_roles (
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  role_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, membership_id, role_id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES saas.tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, role_id) REFERENCES saas.roles(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX ON saas.tenant_member_roles (tenant_id, role_id, membership_id);
CREATE TABLE saas.tenant_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  email_normalized varchar(320) NOT NULL CHECK (email_normalized = lower(btrim(email_normalized))),
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  invited_by_member_id uuid NOT NULL,
  role_id uuid NOT NULL,
  accepted_by_user_id uuid REFERENCES saas.users(id) ON DELETE RESTRICT,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, invited_by_member_id) REFERENCES saas.tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, role_id) REFERENCES saas.roles(tenant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX ON saas.tenant_invitations (tenant_id, email_normalized) WHERE status = 'pending';
CREATE INDEX ON saas.tenant_invitations (tenant_id, status, expires_at);

CREATE TABLE saas.plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(80) NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  name varchar(120) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version)
);
CREATE INDEX ON saas.plans (status, code);
CREATE TABLE saas.plan_modules (
  plan_id uuid NOT NULL REFERENCES saas.plans(id) ON DELETE RESTRICT,
  module_slug varchar(80) NOT NULL REFERENCES saas.modules(slug) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_id, module_slug)
);
CREATE TABLE saas.plan_limits (
  plan_id uuid NOT NULL REFERENCES saas.plans(id) ON DELETE RESTRICT,
  limit_key varchar(80) NOT NULL,
  value bigint NOT NULL CHECK (value >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_id, limit_key)
);
CREATE TABLE saas.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  plan_id uuid NOT NULL REFERENCES saas.plans(id) ON DELETE RESTRICT,
  status varchar(16) NOT NULL CHECK (status IN ('trialing','active','past_due','canceled','expired')),
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz CHECK (ends_at > starts_at),
  canceled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX ON saas.subscriptions (tenant_id) WHERE status IN ('trialing', 'active', 'past_due');
CREATE INDEX ON saas.subscriptions (tenant_id, starts_at DESC, id);
CREATE TABLE saas.platform_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL REFERENCES saas.users(id) ON DELETE RESTRICT,
  tenant_id uuid REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  action varchar(100) NOT NULL,
  target_id uuid,
  correlation_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON saas.platform_audit_events (tenant_id, occurred_at, id);
CREATE TABLE saas.tenant_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES saas.tenants(id) ON DELETE RESTRICT,
  actor_member_id uuid,
  actor_user_id uuid NOT NULL REFERENCES saas.users(id) ON DELETE RESTRICT,
  action varchar(100) NOT NULL,
  target_id uuid,
  correlation_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, actor_member_id) REFERENCES saas.tenant_memberships(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX ON saas.tenant_audit_events (tenant_id, occurred_at, id);

-- All tenant tables start fail-closed: no runtime grants or policy until installed.
DO $rls$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'tenants', 'tenant_settings', 'tenant_memberships', 'tenant_branding',
    'roles', 'role_permissions', 'tenant_member_roles', 'tenant_invitations',
    'subscriptions', 'tenant_audit_events'
  ] LOOP
    EXECUTE format('ALTER TABLE saas.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE saas.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY migrator ON saas.%I TO nexo_migrator USING (true) WITH CHECK (true)', relation);
  END LOOP;
END;
$rls$;

CREATE FUNCTION saas.assert_active_owner(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  tenant_status text;
BEGIN
  -- Update instead of only locking: stale higher-isolation transactions must abort.
  UPDATE saas.tenants SET ownership_revision = ownership_revision + 1
    WHERE id = p_tenant RETURNING status INTO tenant_status;
  IF tenant_status IN ('active', 'suspended') AND NOT EXISTS (
    SELECT FROM saas.tenant_member_roles assignment
    JOIN saas.roles r ON (r.tenant_id, r.id) = (assignment.tenant_id, assignment.role_id)
    JOIN saas.tenant_memberships m ON (m.tenant_id, m.id) = (assignment.tenant_id, assignment.membership_id)
    JOIN saas.users u ON u.id = m.user_id
    WHERE assignment.tenant_id = p_tenant AND r.slug = 'owner' AND m.status = 'active' AND u.status = 'active'
  ) THEN
    RAISE check_violation USING MESSAGE = 'Tenant must retain an active owner';
  END IF;
END;
$$;
CREATE FUNCTION saas.guard_owner_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  company uuid;
BEGIN
  IF TG_TABLE_NAME = 'tenants' THEN
    PERFORM saas.assert_active_owner(NEW.id);
  ELSIF TG_TABLE_NAME = 'users' THEN
    FOR company IN SELECT tenant_id FROM saas.tenant_memberships
      WHERE user_id = OLD.id ORDER BY tenant_id
    LOOP
      PERFORM saas.assert_active_owner(company);
    END LOOP;
  ELSE
    PERFORM saas.assert_active_owner(OLD.tenant_id);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER protect_tenant_activation AFTER INSERT OR UPDATE OF status ON saas.tenants
  FOR EACH ROW WHEN (NEW.status IN ('active','suspended')) EXECUTE FUNCTION saas.guard_owner_change();
CREATE TRIGGER protect_owner_membership AFTER DELETE OR UPDATE OF status, tenant_id, user_id ON saas.tenant_memberships
  FOR EACH ROW EXECUTE FUNCTION saas.guard_owner_change();
CREATE TRIGGER protect_owner_assignment AFTER DELETE OR UPDATE ON saas.tenant_member_roles
  FOR EACH ROW EXECUTE FUNCTION saas.guard_owner_change();
CREATE TRIGGER protect_owner_role AFTER DELETE OR UPDATE OF slug, tenant_id ON saas.roles
  FOR EACH ROW EXECUTE FUNCTION saas.guard_owner_change();
CREATE TRIGGER protect_global_owner AFTER UPDATE OF status ON saas.users
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION saas.guard_owner_change();

CREATE FUNCTION saas.provision_tenant(
  p_actor uuid, p_slug text, p_name text, p_owner uuid, p_plan text, p_request uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  company uuid;
  membership uuid;
  selected_plan uuid;
BEGIN
  IF NOT EXISTS (
    SELECT FROM saas.platform_admins a JOIN saas.users u ON u.id = a.user_id
    WHERE a.user_id = p_actor AND a.active AND u.status = 'active'
  ) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Platform administrator required';
  END IF;
  PERFORM 1 FROM saas.users WHERE id = p_owner AND status = 'active' FOR SHARE;
  IF NOT FOUND THEN
    RAISE no_data_found USING MESSAGE = 'Active owner identity required';
  END IF;
  SELECT id INTO STRICT selected_plan FROM saas.plans
    WHERE code = p_plan AND status = 'active' ORDER BY version DESC LIMIT 1;

  INSERT INTO saas.tenants (slug, legal_name) VALUES (p_slug, p_name) RETURNING id INTO company;
  INSERT INTO saas.tenant_settings (tenant_id) VALUES (company);
  INSERT INTO saas.tenant_branding (tenant_id) VALUES (company);
  INSERT INTO saas.tenant_memberships (tenant_id, user_id) VALUES (company, p_owner) RETURNING id INTO membership;
  INSERT INTO saas.roles (tenant_id, slug, name, system_role)
    VALUES (company, 'owner', 'Owner', true), (company, 'admin', 'Administrator', true),
           (company, 'member', 'Member', true);
  INSERT INTO saas.role_permissions (tenant_id, role_id, permission_slug)
    SELECT company, r.id, p.slug FROM saas.roles r CROSS JOIN saas.permissions p
    WHERE r.tenant_id = company AND (
      r.slug = 'owner' OR (r.slug = 'admin' AND p.slug <> 'members.manage_owners')
      OR (r.slug = 'member' AND p.slug IN ('contacts.read','tags.read','branding.read'))
    );
  INSERT INTO saas.tenant_member_roles (tenant_id, membership_id, role_id)
    SELECT company, membership, id FROM saas.roles WHERE tenant_id = company AND slug = 'owner';
  INSERT INTO saas.subscriptions (tenant_id, plan_id, status) VALUES (company, selected_plan, 'active');
  INSERT INTO saas.platform_audit_events (actor_user_id, tenant_id, action, target_id, correlation_id)
    VALUES (p_actor, company, 'tenant.provision', company, p_request);
  INSERT INTO saas.tenant_audit_events (actor_user_id, tenant_id, action, target_id, correlation_id)
    VALUES (p_actor, company, 'tenant.provision', company, p_request);
  UPDATE saas.tenants SET status = 'active' WHERE id = company;
  RETURN company;
END;
$$;

GRANT USAGE ON SCHEMA saas TO nexo_platform;
GRANT EXECUTE ON FUNCTION saas.provision_tenant(uuid, text, text, uuid, text, uuid) TO nexo_platform;
COMMIT;
