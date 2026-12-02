BEGIN;

ALTER TABLE saas.tenant_branding
  ADD COLUMN secondary_color varchar(7) NOT NULL DEFAULT '#374151' CHECK (secondary_color ~ '^#[0-9A-Fa-f]{6}$'),
  ADD COLUMN support_label varchar(80),
  ADD COLUMN support_url varchar(512) CHECK (support_url ~ '^https://[^@[:space:]]+$'),
  ADD COLUMN support_public boolean NOT NULL DEFAULT false,
  ADD COLUMN updated_by_member_id uuid,
  ADD FOREIGN KEY (tenant_id, updated_by_member_id) REFERENCES saas.tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  DROP CONSTRAINT tenant_branding_font_family_check,
  ADD CHECK (font_family IN ('montserrat','system','sans','serif')),
  ALTER COLUMN font_family SET DEFAULT 'montserrat',
  ALTER COLUMN primary_color SET DEFAULT '#711b2c',
  ALTER COLUMN accent_color SET DEFAULT '#b8973a',
  ALTER COLUMN default_theme SET DEFAULT 'light';

CREATE TABLE saas.tenant_branding_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES saas.tenant_branding(tenant_id) ON DELETE RESTRICT,
  kind varchar(20) NOT NULL CHECK (kind IN ('logo-light','logo-dark','favicon','auth-background')),
  mime varchar(16) NOT NULL DEFAULT 'image/png' CHECK (mime = 'image/png'),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 32 AND 524288),
  digest varchar(64) NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, kind)
);
ALTER TABLE saas.tenant_branding_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas.tenant_branding_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY migrator ON saas.tenant_branding_assets TO nexo_migrator USING (true) WITH CHECK (true);

CREATE FUNCTION saas.contracted(p_tenant uuid, p_module text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM saas.subscriptions s
    JOIN saas.plan_modules pm ON pm.plan_id = s.plan_id
    JOIN saas.modules m ON m.slug = pm.module_slug
    WHERE s.tenant_id = p_tenant AND s.status IN ('active','trialing')
      AND s.starts_at <= statement_timestamp() AND (s.ends_at IS NULL OR s.ends_at > statement_timestamp())
      AND m.slug = p_module AND m.status = 'active' AND m.technically_available AND pm.enabled
  );
$$;

CREATE FUNCTION saas.branding_projection(p_tenant uuid, p_public boolean)
RETURNS TABLE (
  app_name text, short_name text, primary_color text, secondary_color text, accent_color text,
  font_family text, default_theme text, support_label text, support_email text, support_url text,
  hide_nexo_brand boolean, version text, asset_kinds text[]
)
LANGUAGE sql STABLE SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT b.app_name::text, b.short_name::text, b.primary_color::text, b.secondary_color::text, b.accent_color::text,
    b.font_family::text, b.default_theme::text,
    CASE WHEN NOT p_public OR b.support_public THEN b.support_label::text END,
    CASE WHEN NOT p_public OR b.support_public THEN b.support_email::text END,
    CASE WHEN NOT p_public OR b.support_public THEN b.support_url::text END,
    b.hide_nexo_brand AND saas.contracted(b.tenant_id, 'branding.hide_nexo'),
    b.version::text,
    ARRAY(SELECT a.kind::text FROM saas.tenant_branding_assets a WHERE a.tenant_id = b.tenant_id
      AND (a.kind IN ('logo-light','favicon') OR saas.contracted(b.tenant_id,'branding.advanced')) ORDER BY a.kind)
  FROM saas.tenant_branding b JOIN saas.tenants t ON t.id = b.tenant_id
  WHERE t.id = p_tenant AND t.status = 'active' AND saas.contracted(t.id, 'branding.basic')
    AND (NOT p_public OR b.public_enabled);
$$;

CREATE FUNCTION saas.public_branding(p_slug text) RETURNS TABLE (
  app_name text, short_name text, primary_color text, secondary_color text, accent_color text,
  font_family text, default_theme text, support_label text, support_email text, support_url text,
  hide_nexo_brand boolean, version text, asset_kinds text[]
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT b.* FROM saas.tenants t CROSS JOIN LATERAL saas.branding_projection(t.id, true) b WHERE t.slug = p_slug;
$$;

CREATE FUNCTION saas.tenant_branding_view(p_tenant uuid) RETURNS TABLE (
  app_name text, short_name text, primary_color text, secondary_color text, accent_color text,
  font_family text, default_theme text, support_label text, support_email text, support_url text,
  hide_nexo_brand boolean, version text, asset_kinds text[]
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT * FROM saas.branding_projection(p_tenant, false) WHERE saas.authorized(p_tenant,'branding.read');
$$;

CREATE FUNCTION saas.update_branding(
  p_tenant uuid, p_version bigint, p_name text, p_short_name text, p_primary text, p_secondary text,
  p_accent text, p_font text, p_theme text, p_label text, p_email text, p_url text,
  p_hide boolean, p_support_public boolean, p_public boolean
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  updated_version bigint;
BEGIN
  IF NOT saas.authorized(p_tenant, 'branding.write')
     OR (p_hide AND NOT saas.contracted(p_tenant, 'branding.hide_nexo')) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Branding change not permitted';
  END IF;
  UPDATE saas.tenant_branding SET app_name = p_name, short_name = p_short_name, primary_color = p_primary,
    secondary_color = p_secondary, accent_color = p_accent, font_family = p_font, default_theme = p_theme,
    support_label = p_label, support_email = p_email, support_url = p_url, hide_nexo_brand = p_hide,
    support_public = p_support_public, public_enabled = p_public, version = version + 1, updated_at = now(),
    updated_by_member_id = (SELECT membership_id FROM saas.current_actor())
    WHERE tenant_id = p_tenant AND version = p_version RETURNING version INTO updated_version;
  IF FOUND THEN PERFORM saas.record_tenant_event(p_tenant, 'branding.update', p_tenant); END IF;
  RETURN updated_version;
END;
$$;

CREATE FUNCTION saas.store_branding_asset(p_tenant uuid, p_version bigint, p_kind text, p_content bytea)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
DECLARE
  updated_version bigint;
BEGIN
  IF NOT saas.authorized(p_tenant, 'branding.write')
     OR (p_kind IN ('logo-dark','auth-background') AND NOT saas.contracted(p_tenant,'branding.advanced')) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Branding asset not permitted';
  END IF;
  IF substring(p_content FROM 1 FOR 8) <> decode('89504e470d0a1a0a','hex') THEN
    RAISE check_violation USING MESSAGE = 'Invalid normalized PNG';
  END IF;
  UPDATE saas.tenant_branding SET version = version + 1, updated_at = now(),
    updated_by_member_id = (SELECT membership_id FROM saas.current_actor())
    WHERE tenant_id = p_tenant AND version = p_version RETURNING version INTO updated_version;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO saas.tenant_branding_assets (tenant_id, kind, content, digest)
    VALUES (p_tenant, p_kind, p_content, encode(saas.digest(p_content,'sha256'),'hex'))
    ON CONFLICT (tenant_id, kind) DO UPDATE SET content = EXCLUDED.content, digest = EXCLUDED.digest, updated_at = now();
  PERFORM saas.record_tenant_event(p_tenant, 'branding.asset', p_tenant);
  RETURN updated_version;
END;
$$;

CREATE FUNCTION saas.public_branding_asset(p_slug text, p_kind text)
RETURNS TABLE (content bytea, digest text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT a.content, a.digest::text FROM saas.tenant_branding_assets a JOIN saas.tenants t ON t.id = a.tenant_id
    WHERE t.slug = p_slug AND a.kind = p_kind
      AND EXISTS (SELECT FROM saas.branding_projection(t.id, true) b WHERE p_kind = ANY(b.asset_kinds));
$$;

CREATE FUNCTION saas.private_branding_asset(p_tenant uuid, p_kind text)
RETURNS TABLE (content bytea, digest text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, saas, pg_temp AS $$
  SELECT a.content, a.digest::text FROM saas.tenant_branding_assets a
    WHERE a.tenant_id = p_tenant AND a.kind = p_kind AND saas.authorized(p_tenant,'branding.read')
      AND EXISTS (SELECT FROM saas.branding_projection(p_tenant, false) b WHERE p_kind = ANY(b.asset_kinds));
$$;

GRANT EXECUTE ON FUNCTION saas.public_branding(text), saas.tenant_branding_view(uuid),
  saas.public_branding_asset(text,text), saas.private_branding_asset(uuid,text),
  saas.update_branding(uuid,bigint,text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean),
  saas.store_branding_asset(uuid,bigint,text,bytea) TO nexo_runtime;

UPDATE saas.modules SET technically_available = true WHERE slug IN ('branding.basic','branding.advanced','branding.hide_nexo');

COMMIT;
