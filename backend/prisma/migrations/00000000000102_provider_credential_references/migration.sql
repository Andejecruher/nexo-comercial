-- Phase 2.8F.1 - provider credential references, versioning and lifecycle.
--
-- Additive only: no previous migration is rewritten, no row is backfilled, no
-- secret is moved, no tenant/capability/permission grant is created and no
-- provider is enabled.
--
-- These tables store METADATA ONLY. The secret value lives in a SecretStore
-- backend (fake in tests; GCP Secret Manager is the recommended productive
-- backend but its adapter is unavailable in this phase). No API key, token,
-- password or webhook secret is persisted here.
--
-- Physical ownership:
--   provider_credentials.(tenant_id)          -> tenants.(id)
--   provider_credentials.(tenant_id, line_id) -> communication_lines.(tenant_id, id)
--   provider_credential_versions.(credential_id) -> provider_credentials.(id)
--   credential_lifecycle_events.(credential_id)  -> provider_credentials.(id)
--   credential_lifecycle_events.(credential_id, version_id)
--                                             -> provider_credential_versions.(credential_id, id)
--
-- Triggers additionally prove that:
--   * the owner scope is coherent (platform => no owner, tenant => tenant only,
--     line => tenant AND line);
--   * a credential identity never changes owner/provider/purpose;
--   * a version identity (backend, external reference, rotation origin) is
--     immutable;
--   * state transitions follow the closed lifecycle and a revoked version can
--     never become active again;
--   * at most one active version exists per credential;
--   * lifecycle evidence is append-only.

CREATE TYPE "credential_owner_scope" AS ENUM ('platform', 'tenant', 'line');
CREATE TYPE "credential_purpose" AS ENUM ('llm', 'ocr', 'storage', 'messaging', 'webhook_verification', 'external_tool', 'quotation', 'browser');
CREATE TYPE "secret_backend" AS ENUM ('fake', 'gcp_secret_manager', 'legacy_encrypted');
CREATE TYPE "credential_version_state" AS ENUM ('registered', 'verified', 'active', 'suspended', 'revoked', 'retired');
CREATE TYPE "credential_principal_kind" AS ENUM ('user', 'service', 'ai', 'system');
CREATE TYPE "credential_lifecycle_event_type" AS ENUM ('registered', 'verified', 'activated', 'rotated', 'suspended', 'resumed', 'revoked', 'retired');

CREATE TABLE "provider_credentials" (
    "id" UUID NOT NULL,
    "owner_scope" "credential_owner_scope" NOT NULL,
    "tenant_id" UUID,
    "line_id" UUID,
    "provider_id" VARCHAR(64) NOT NULL,
    "purpose" "credential_purpose" NOT NULL,
    "credential_kind" VARCHAR(32) NOT NULL,
    "created_by_principal_kind" "credential_principal_kind" NOT NULL,
    "created_by" VARCHAR(128) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "provider_credentials_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "provider_credentials_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    -- Composite ownership proof: a line-scoped credential can only name a line
    -- that belongs to the same tenant. MATCH SIMPLE skips the check when either
    -- column is NULL, which the owner-scope CHECK forbids for line scope.
    CONSTRAINT "provider_credentials_tenant_line_fkey"
      FOREIGN KEY ("tenant_id", "line_id")
      REFERENCES "communication_lines"("communication_line_tenant_id", "id")
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT "provider_credentials_owner_scope_check" CHECK (
      ("owner_scope" = 'platform' AND "tenant_id" IS NULL AND "line_id" IS NULL)
      OR ("owner_scope" = 'tenant' AND "tenant_id" IS NOT NULL AND "line_id" IS NULL)
      OR ("owner_scope" = 'line' AND "tenant_id" IS NOT NULL AND "line_id" IS NOT NULL)
    ),
    CONSTRAINT "provider_credentials_provider_check" CHECK (
      "provider_id" IN (
        'meta_whatsapp', 'openai', 'anthropic', 'nvidia', 'google_document_ai',
        'google_cloud_storage', 'google_drive', 'smtp', 'gcp_pubsub',
        'gcp_cloud_tasks', 'multicotizador', 'browser_session'
      )
    ),
    CONSTRAINT "provider_credentials_kind_check" CHECK (
      "credential_kind" IN ('api_key', 'access_token', 'app_secret', 'refresh_token', 'webhook_secret', 'client_secret', 'service_account', 'session_cookie')
    ),
    CONSTRAINT "provider_credentials_actor_check" CHECK (
      length("created_by") BETWEEN 1 AND 128
      AND "created_by" ~ '^[A-Za-z0-9._:@-]+$'
    ),
    CONSTRAINT "provider_credentials_revision_check" CHECK ("revision" >= 1)
);

-- Identity uniqueness including NULL owner columns. Without NULLS NOT DISTINCT
-- two platform credentials could coexist because NULL <> NULL.
CREATE UNIQUE INDEX "uq_provider_credentials_identity"
  ON "provider_credentials" ("owner_scope", "tenant_id", "line_id", "provider_id", "purpose")
  NULLS NOT DISTINCT;

CREATE INDEX "idx_provider_credentials_owner"
  ON "provider_credentials" ("tenant_id", "line_id");
CREATE INDEX "idx_provider_credentials_scope"
  ON "provider_credentials" ("owner_scope", "provider_id", "purpose");

CREATE TABLE "provider_credential_versions" (
    "id" UUID NOT NULL,
    "credential_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "secret_backend" "secret_backend" NOT NULL,
    "external_reference" VARCHAR(512) NOT NULL,
    "external_version" INTEGER NOT NULL DEFAULT 1,
    "state" "credential_version_state" NOT NULL DEFAULT 'registered',
    "policy_digest" CHAR(64),
    "correlation_id" UUID NOT NULL,
    "created_by_principal_kind" "credential_principal_kind" NOT NULL,
    "created_by" VARCHAR(128) NOT NULL,
    "rotation_from_version_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activated_at" TIMESTAMPTZ(6),
    "suspended_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "retired_at" TIMESTAMPTZ(6),
    "state_reason" VARCHAR(100),

    CONSTRAINT "provider_credential_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "provider_credential_versions_credential_id_fkey"
      FOREIGN KEY ("credential_id") REFERENCES "provider_credentials"("id")
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT "provider_credential_versions_rotation_from_fkey"
      FOREIGN KEY ("rotation_from_version_id") REFERENCES "provider_credential_versions"("id")
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT "provider_credential_versions_version_check" CHECK ("version" >= 1),
    CONSTRAINT "provider_credential_versions_external_version_check" CHECK ("external_version" >= 1),
    -- The reference is a logical resource name, never a value: no whitespace,
    -- no '=' (query/secret material), no '@', bounded length.
    CONSTRAINT "provider_credential_versions_reference_check" CHECK (
      length("external_reference") BETWEEN 3 AND 512
      AND "external_reference" ~ '^[a-z0-9][a-z0-9._:/-]*$'
    ),
    CONSTRAINT "provider_credential_versions_policy_digest_check" CHECK (
      "policy_digest" IS NULL OR "policy_digest" ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT "provider_credential_versions_actor_check" CHECK (
      length("created_by") BETWEEN 1 AND 128
      AND "created_by" ~ '^[A-Za-z0-9._:@-]+$'
    ),
    CONSTRAINT "provider_credential_versions_rotation_self_check" CHECK (
      "rotation_from_version_id" IS NULL OR "rotation_from_version_id" <> "id"
    )
);

CREATE UNIQUE INDEX "uq_provider_credential_versions_credential_version"
  ON "provider_credential_versions" ("credential_id", "version");
-- Needed by the composite lifecycle FK below.
CREATE UNIQUE INDEX "uq_provider_credential_versions_credential_id_id"
  ON "provider_credential_versions" ("credential_id", "id");
-- At most one active version per credential.
CREATE UNIQUE INDEX "uq_provider_credential_versions_one_active"
  ON "provider_credential_versions" ("credential_id") WHERE "state" = 'active';
CREATE INDEX "idx_provider_credential_versions_state"
  ON "provider_credential_versions" ("credential_id", "state");

CREATE TABLE "credential_lifecycle_events" (
    "id" UUID NOT NULL,
    "credential_id" UUID NOT NULL,
    "version_id" UUID,
    "event_type" "credential_lifecycle_event_type" NOT NULL,
    "from_state" "credential_version_state",
    "to_state" "credential_version_state",
    "actor_principal_kind" "credential_principal_kind" NOT NULL,
    "actor" VARCHAR(128) NOT NULL,
    "correlation_id" UUID NOT NULL,
    "reason" VARCHAR(100),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credential_lifecycle_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "credential_lifecycle_events_credential_id_fkey"
      FOREIGN KEY ("credential_id") REFERENCES "provider_credentials"("id")
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    -- A cited version must belong to the cited credential.
    CONSTRAINT "credential_lifecycle_events_credential_version_fkey"
      FOREIGN KEY ("credential_id", "version_id")
      REFERENCES "provider_credential_versions"("credential_id", "id")
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT "credential_lifecycle_events_actor_check" CHECK (
      length("actor") BETWEEN 1 AND 128
      AND "actor" ~ '^[A-Za-z0-9._:@-]+$'
    )
);

CREATE INDEX "idx_credential_lifecycle_events_credential"
  ON "credential_lifecycle_events" ("credential_id", "created_at");

-- ── Immutability of the credential identity ─────────────────────────────────
CREATE FUNCTION "prevent_provider_credential_identity_mutation"() RETURNS trigger AS $$
BEGIN
  IF NEW."owner_scope" <> OLD."owner_scope"
     OR NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
     OR NEW."line_id" IS DISTINCT FROM OLD."line_id"
     OR NEW."provider_id" <> OLD."provider_id"
     OR NEW."purpose" <> OLD."purpose"
     OR NEW."credential_kind" <> OLD."credential_kind"
     OR NEW."created_by" <> OLD."created_by"
     OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'provider credential identity is immutable';
  END IF;
  IF NEW."revision" < OLD."revision" THEN
    RAISE EXCEPTION 'provider credential revision cannot decrease';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_provider_credentials_identity_immutable"
BEFORE UPDATE ON "provider_credentials"
FOR EACH ROW EXECUTE FUNCTION "prevent_provider_credential_identity_mutation"();

-- ── Immutability of the version identity ────────────────────────────────────
CREATE FUNCTION "prevent_provider_credential_version_identity_mutation"() RETURNS trigger AS $$
BEGIN
  IF NEW."credential_id" <> OLD."credential_id"
     OR NEW."version" <> OLD."version"
     OR NEW."secret_backend" <> OLD."secret_backend"
     OR NEW."external_reference" <> OLD."external_reference"
     OR NEW."external_version" <> OLD."external_version"
     OR NEW."rotation_from_version_id" IS DISTINCT FROM OLD."rotation_from_version_id"
     OR NEW."created_by" <> OLD."created_by"
     OR NEW."created_by_principal_kind" <> OLD."created_by_principal_kind"
     OR NEW."correlation_id" <> OLD."correlation_id"
     OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'provider credential version identity is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_provider_credential_versions_identity_immutable"
BEFORE UPDATE ON "provider_credential_versions"
FOR EACH ROW EXECUTE FUNCTION "prevent_provider_credential_version_identity_mutation"();

-- ── Closed lifecycle transitions ────────────────────────────────────────────
CREATE FUNCTION "enforce_provider_credential_version_transition"() RETURNS trigger AS $$
BEGIN
  IF NEW."state" = OLD."state" THEN
    RETURN NEW;
  END IF;

  IF NOT (
    (OLD."state" = 'registered' AND NEW."state" IN ('verified', 'revoked'))
    OR (OLD."state" = 'verified' AND NEW."state" IN ('active', 'revoked'))
    OR (OLD."state" = 'active' AND NEW."state" IN ('suspended', 'revoked', 'retired'))
    OR (OLD."state" = 'suspended' AND NEW."state" IN ('active', 'revoked', 'retired'))
    OR (OLD."state" = 'revoked' AND NEW."state" = 'retired')
  ) THEN
    RAISE EXCEPTION 'invalid credential version transition % -> %', OLD."state", NEW."state";
  END IF;

  -- A revoked version can never be reactivated: revoked is terminal evidence.
  IF OLD."revoked_at" IS NOT NULL AND NEW."state" = 'active' THEN
    RAISE EXCEPTION 'a revoked credential version cannot be reactivated';
  END IF;

  IF NEW."state" = 'active' AND NEW."activated_at" IS NULL THEN
    RAISE EXCEPTION 'activating a version requires activated_at';
  END IF;
  IF NEW."state" = 'revoked' AND NEW."revoked_at" IS NULL THEN
    RAISE EXCEPTION 'revoking a version requires revoked_at';
  END IF;
  IF NEW."state" = 'retired' AND NEW."retired_at" IS NULL THEN
    RAISE EXCEPTION 'retiring a version requires retired_at';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_provider_credential_versions_transition"
BEFORE UPDATE ON "provider_credential_versions"
FOR EACH ROW EXECUTE FUNCTION "enforce_provider_credential_version_transition"();

-- ── Append-only lifecycle evidence ──────────────────────────────────────────
CREATE FUNCTION "prevent_credential_lifecycle_event_mutation"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'credential lifecycle events are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_credential_lifecycle_events_append_only"
BEFORE UPDATE OR DELETE ON "credential_lifecycle_events"
FOR EACH ROW EXECUTE FUNCTION "prevent_credential_lifecycle_event_mutation"();

-- ── Permission catalogue (rows only, never a grant) ─────────────────────────
DO $$
DECLARE
  entry RECORD;
BEGIN
  FOR entry IN
    SELECT * FROM (VALUES
      ('tenant.providers.credentials.read', 'Read provider credential metadata',
       'Read credential references, versions and lifecycle metadata of the authorized tenant. It never returns a secret value.'),
      ('tenant.providers.credentials.manage', 'Manage provider credential metadata',
       'Register, verify, activate, suspend and retire credential metadata references. It never exposes or accepts a secret value.'),
      ('tenant.providers.credentials.rotate', 'Rotate provider credentials',
       'Register and activate a new credential version for the authorized tenant. It never grants the underlying provider authority.'),
      ('tenant.providers.credentials.revoke', 'Revoke provider credentials',
       'Revoke a credential version. Revocation is authoritative for future resolutions and cannot undo an effect already delivered.')
    ) AS v(slug, name, description)
  LOOP
    IF EXISTS (
      SELECT 1 FROM "permissions"
      WHERE "slug" = entry.slug
        AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
    ) THEN
      RAISE EXCEPTION 'credential permission % exists with incompatible scope; inspect before migration', entry.slug;
    END IF;

    INSERT INTO "permissions"
      ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
    VALUES
      (gen_random_uuid(), entry.name, entry.slug, 'tenant', entry.description,
       TRUE, TRUE, CURRENT_TIMESTAMP)
    ON CONFLICT ("slug") DO NOTHING;
  END LOOP;
END
$$;
