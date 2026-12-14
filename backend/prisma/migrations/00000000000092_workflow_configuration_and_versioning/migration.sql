-- Phase 2.8D.1C — workflow configuration ownership and versioning.
--
-- Additive only. This migration creates the configuration aggregate that owns
-- workflow definitions and immutable published versions. It deliberately does
-- NOT create WorkflowExecution, WorkflowStepExecution, WorkflowStepAttempt or
-- WorkflowWait: no workflow can be executed by this checkpoint.
--
-- Physical guarantees:
--   1. explicit tenant ownership on the definition AND on every version;
--   2. a version can only belong to a definition of the same tenant
--      (composite foreign key);
--   3. a published version is immutable (trigger + terminal status);
--   4. the published pointer can only reference a published version of the
--      same definition and tenant;
--   5. published history can never be deleted;
--   6. the three configuration permissions are catalogue-only: no role,
--      membership or Owner receives them here.

CREATE TYPE "workflow_definition_status" AS ENUM ('active', 'inactive');
CREATE TYPE "workflow_version_status" AS ENUM ('draft', 'published');

CREATE TABLE "workflow_definitions" (
  "id"                   UUID         NOT NULL,
  "tenant_id"            UUID         NOT NULL,
  "name"                 VARCHAR(150) NOT NULL,
  "slug"                 VARCHAR(100) NOT NULL,
  "description"          TEXT,
  "status"               "workflow_definition_status" NOT NULL DEFAULT 'active',
  "created_by_user_id"   UUID         NOT NULL,
  "published_version_id" UUID,
  "created_at"           TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"           TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "workflow_definitions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "workflow_versions" (
  "id"                   UUID         NOT NULL,
  "tenant_id"            UUID         NOT NULL,
  "definition_id"        UUID         NOT NULL,
  "version"              INTEGER      NOT NULL,
  "status"               "workflow_version_status" NOT NULL DEFAULT 'draft',
  "graph"                JSONB        NOT NULL,
  "input_schema"         JSONB        NOT NULL,
  "output_schema"        JSONB        NOT NULL,
  "references"           JSONB        NOT NULL DEFAULT '{}',
  "digest"               CHAR(64)     NOT NULL,
  "created_by_user_id"   UUID         NOT NULL,
  "published_by_user_id" UUID,
  "published_at"         TIMESTAMPTZ(6),
  "created_at"           TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"           TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "workflow_versions_pkey" PRIMARY KEY ("id")
);

-- Ownership and integrity. A composite foreign key makes a cross-tenant version
-- physically impossible even if a caller writes raw SQL.
CREATE UNIQUE INDEX "uq_workflow_definitions_tenant_slug"
  ON "workflow_definitions" ("tenant_id", "slug");
CREATE UNIQUE INDEX "uq_workflow_definitions_tenant_id_id"
  ON "workflow_definitions" ("tenant_id", "id");
CREATE UNIQUE INDEX "uq_workflow_definitions_published_version"
  ON "workflow_definitions" ("published_version_id");
CREATE INDEX "idx_workflow_definitions_tenant_status"
  ON "workflow_definitions" ("tenant_id", "status", "updated_at", "id");

CREATE UNIQUE INDEX "uq_workflow_versions_definition_version"
  ON "workflow_versions" ("definition_id", "version");
CREATE UNIQUE INDEX "uq_workflow_versions_tenant_definition_id"
  ON "workflow_versions" ("tenant_id", "definition_id", "id");
CREATE INDEX "idx_workflow_versions_tenant_definition"
  ON "workflow_versions" ("tenant_id", "definition_id", "status", "version");

ALTER TABLE "workflow_definitions"
  ADD CONSTRAINT "workflow_definitions_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "workflow_definitions"
  ADD CONSTRAINT "workflow_definitions_created_by_user_id_fkey"
  FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "workflow_versions"
  ADD CONSTRAINT "workflow_versions_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- Composite FK: the definition must belong to the same tenant.
ALTER TABLE "workflow_versions"
  ADD CONSTRAINT "workflow_versions_tenant_id_definition_id_fkey"
  FOREIGN KEY ("tenant_id", "definition_id")
  REFERENCES "workflow_definitions"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "workflow_versions"
  ADD CONSTRAINT "workflow_versions_created_by_user_id_fkey"
  FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "workflow_versions"
  ADD CONSTRAINT "workflow_versions_published_by_user_id_fkey"
  FOREIGN KEY ("published_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "workflow_definitions"
  ADD CONSTRAINT "workflow_definitions_published_version_id_fkey"
  FOREIGN KEY ("published_version_id") REFERENCES "workflow_versions"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "workflow_versions"
  ADD CONSTRAINT "workflow_versions_identity_check" CHECK ("version" >= 1);

ALTER TABLE "workflow_versions"
  ADD CONSTRAINT "workflow_versions_digest_check" CHECK ("digest" ~ '^[0-9a-f]{64}$');

ALTER TABLE "workflow_versions"
  ADD CONSTRAINT "workflow_versions_publication_check" CHECK (
    ("status" = 'draft' AND "published_at" IS NULL AND "published_by_user_id" IS NULL)
    OR ("status" = 'published' AND "published_at" IS NOT NULL AND "published_by_user_id" IS NOT NULL)
  );

ALTER TABLE "workflow_versions"
  ADD CONSTRAINT "workflow_versions_document_check" CHECK (
    jsonb_typeof("graph") = 'object'
    AND jsonb_typeof("input_schema") = 'object'
    AND jsonb_typeof("output_schema") = 'object'
    AND jsonb_typeof("references") = 'object'
    AND octet_length("graph"::text) <= 65536
    AND octet_length("input_schema"::text) <= 32768
    AND octet_length("output_schema"::text) <= 32768
    AND octet_length("references"::text) <= 32768
  );

CREATE OR REPLACE FUNCTION "guard_workflow_version"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."status" = 'published' THEN
    IF ROW(
      NEW."graph", NEW."input_schema", NEW."output_schema", NEW."references",
      NEW."digest", NEW."tenant_id", NEW."definition_id", NEW."version",
      NEW."created_by_user_id", NEW."status", NEW."published_at",
      NEW."published_by_user_id"
    ) IS DISTINCT FROM ROW(
      OLD."graph", OLD."input_schema", OLD."output_schema", OLD."references",
      OLD."digest", OLD."tenant_id", OLD."definition_id", OLD."version",
      OLD."created_by_user_id", OLD."status", OLD."published_at",
      OLD."published_by_user_id"
    ) THEN
      RAISE EXCEPTION 'Workflow version % is published and immutable', OLD."id"
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
      OR NEW."definition_id" IS DISTINCT FROM OLD."definition_id"
      OR NEW."version" IS DISTINCT FROM OLD."version"
      OR NEW."created_by_user_id" IS DISTINCT FROM OLD."created_by_user_id" THEN
      RAISE EXCEPTION 'Workflow version identity is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER "workflow_versions_guard"
  BEFORE UPDATE ON "workflow_versions"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_version"();

CREATE OR REPLACE FUNCTION "guard_workflow_definition"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
      OR NEW."created_by_user_id" IS DISTINCT FROM OLD."created_by_user_id" THEN
      RAISE EXCEPTION 'Workflow definition owner is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."published_version_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "workflow_versions" v
    WHERE v."id" = NEW."published_version_id"
      AND v."definition_id" = NEW."id"
      AND v."tenant_id" = NEW."tenant_id"
      AND v."status" = 'published'
  ) THEN
    RAISE EXCEPTION 'Published workflow version pointer is invalid'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER "workflow_definitions_guard"
  BEFORE INSERT OR UPDATE ON "workflow_definitions"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_definition"();

CREATE OR REPLACE FUNCTION "guard_workflow_version_delete"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD."status" = 'published' THEN
    RAISE EXCEPTION 'Published workflow version % cannot be deleted', OLD."id"
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER "workflow_versions_delete_guard"
  BEFORE DELETE ON "workflow_versions"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_version_delete"();

CREATE OR REPLACE FUNCTION "guard_workflow_definition_delete"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "workflow_versions" v
    WHERE v."definition_id" = OLD."id" AND v."status" = 'published'
  ) THEN
    RAISE EXCEPTION 'Workflow definition % has published history and cannot be deleted', OLD."id"
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER "workflow_definitions_delete_guard"
  BEFORE DELETE ON "workflow_definitions"
  FOR EACH ROW EXECUTE FUNCTION "guard_workflow_definition_delete"();

-- Configuration permission catalogue. Publishing is a distinct authority from
-- editing: a publisher validates and freezes a version, which is a stronger
-- action than managing metadata. No grant is created here and no Owner receives
-- these permissions automatically.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" IN (
      'tenant.workflows.configuration.read',
      'tenant.workflows.configuration.manage',
      'tenant.workflows.configuration.publish'
    )
    AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'Workflow configuration permission exists with incompatible scope; inspect before migration';
  END IF;
END
$$;

INSERT INTO "permissions"
  ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
VALUES
  (gen_random_uuid(), 'Read workflow configuration',
   'tenant.workflows.configuration.read', 'tenant',
   'Read tenant-owned workflow definitions and versions. Configuration only; never authorizes execution.',
   TRUE, TRUE, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Manage workflow configuration',
   'tenant.workflows.configuration.manage', 'tenant',
   'Create and edit tenant-owned workflow definitions and draft versions. Never publishes and never executes.',
   TRUE, TRUE, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Publish workflow versions',
   'tenant.workflows.configuration.publish', 'tenant',
   'Validate and publish an immutable workflow version. Publishing configuration never authorizes execution.',
   TRUE, TRUE, CURRENT_TIMESTAMP)
ON CONFLICT ("slug") DO NOTHING;
