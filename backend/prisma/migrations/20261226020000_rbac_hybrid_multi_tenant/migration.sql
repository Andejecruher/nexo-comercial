-- RBAC hibrido multi-tenant: permisos con scope, roles por tenant + plataforma,
-- tabla platform_user_roles. Forward-only.

-- 1. Enum de scope de permisos
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'permission_scope') THEN
    CREATE TYPE "permission_scope" AS ENUM ('PLATFORM', 'TENANT', 'BOTH');
  END IF;
END $$;

-- 2. permissions.scope
ALTER TABLE "permissions"
  ADD COLUMN IF NOT EXISTS "scope" "permission_scope" NOT NULL DEFAULT 'TENANT';

CREATE INDEX IF NOT EXISTS "permissions_scope_idx" ON "permissions" ("scope");

-- 2b. Sincronizar scope con seeds (view/manage BOTH; create/update/delete/deactivate PLATFORM)
UPDATE "permissions"
  SET "scope" = 'BOTH'
  WHERE "slug" IN ('permissions.view', 'permissions.manage');
UPDATE "permissions"
  SET "scope" = 'PLATFORM'
  WHERE "slug" IN ('permissions.create', 'permissions.update', 'permissions.delete', 'permissions.deactivate');
-- roles.* -> BOTH
UPDATE "permissions"
  SET "scope" = 'BOTH'
  WHERE "module" = 'roles';

-- 3. roles: tenant_id, is_system
ALTER TABLE "roles"
  ADD COLUMN IF NOT EXISTS "tenant_id" UUID,
  ADD COLUMN IF NOT EXISTS "is_system" BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'roles_tenant_id_fkey'
  ) THEN
    ALTER TABLE "roles"
      ADD CONSTRAINT "roles_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "roles_tenant_id_idx" ON "roles" ("tenant_id");

-- 4. Eliminar unicidad global previa y crear indices parciales
DROP INDEX IF EXISTS "roles_name_key";
DROP INDEX IF EXISTS "roles_slug_key";

CREATE UNIQUE INDEX IF NOT EXISTS "uq_roles_platform_slug"
  ON "roles" ("slug") WHERE "tenant_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "uq_roles_platform_name"
  ON "roles" ("name") WHERE "tenant_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "uq_roles_tenant_slug"
  ON "roles" ("tenant_id", "slug") WHERE "tenant_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "uq_roles_tenant_name"
  ON "roles" ("tenant_id", "name") WHERE "tenant_id" IS NOT NULL;

-- 5. platform_user_roles
CREATE TABLE IF NOT EXISTS "platform_user_roles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "role_id" UUID NOT NULL,
  "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_user_roles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_user_roles_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "platform_user_roles_role_id_fkey"
    FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_platform_user_roles_user_role"
  ON "platform_user_roles" ("user_id", "role_id");
CREATE INDEX IF NOT EXISTS "platform_user_roles_user_id_idx"
  ON "platform_user_roles" ("user_id");
CREATE INDEX IF NOT EXISTS "platform_user_roles_role_id_idx"
  ON "platform_user_roles" ("role_id");

-- 6. Backfill: rol global super-admin
UPDATE "roles"
  SET "tenant_id" = NULL, "is_system" = true
  WHERE "slug" = 'super-admin';

-- 7. Backfill: roles base por tenant + migracion de asignaciones
DO $$
DECLARE
  t RECORD;
  grole RECORD;
  rec RECORD;
  tenant_admin_role_id UUID;
  super_admin_role_id UUID;
BEGIN
  SELECT id INTO super_admin_role_id FROM "roles"
    WHERE "slug" = 'super-admin' AND "tenant_id" IS NULL LIMIT 1;

  FOR t IN SELECT id FROM "tenants" LOOP
    -- rol tenant-admin
    INSERT INTO "roles" ("name", "slug", "description", "tenant_id", "is_system", "updated_at")
    VALUES ('TENANT_ADMIN', 'tenant-admin', 'Administrador del tenant.', t.id, true, CURRENT_TIMESTAMP)
    ON CONFLICT DO NOTHING;
    SELECT id INTO tenant_admin_role_id FROM "roles"
      WHERE "tenant_id" = t.id AND "slug" = 'tenant-admin' LIMIT 1;

    -- clonar roles globales (excepto super-admin) a tenant
    FOR rec IN
      SELECT id, name, slug, description FROM "roles"
      WHERE "tenant_id" IS NULL AND "slug" <> 'super-admin'
    LOOP
      INSERT INTO "roles" ("name", "slug", "description", "tenant_id", "is_system", "updated_at")
      VALUES (rec.name, rec.slug, rec.description, t.id, true, CURRENT_TIMESTAMP)
      ON CONFLICT DO NOTHING;
    END LOOP;

    -- copiar permisos a roles clonados (por slug) - todos los permisos vigentes
    INSERT INTO "role_permissions" ("role_id", "permission_id")
    SELECT tr.id, rp.permission_id
    FROM "roles" src
    JOIN "roles" tr ON tr."tenant_id" = t.id AND tr."slug" = src."slug"
    JOIN "role_permissions" rp ON rp."role_id" = src.id
    WHERE src."tenant_id" IS NULL
    ON CONFLICT DO NOTHING;

    -- tenant-admin recibe todos los permisos TENANT/BOTH (en migracion: todos vigentes)
    IF tenant_admin_role_id IS NOT NULL THEN
      INSERT INTO "role_permissions" ("role_id", "permission_id")
      SELECT tenant_admin_role_id, id FROM "permissions"
      ON CONFLICT DO NOTHING;
    END IF;

    -- migrar user_roles: rol global -> rol tenant equivalente por slug
    UPDATE "user_roles" ur
    SET "role_id" = tr.id
    FROM "roles" src
    JOIN "roles" tr ON tr."tenant_id" = t.id AND tr."slug" = src."slug"
    WHERE ur."role_id" = src.id
      AND src."tenant_id" IS NULL
      AND ur."tenant_id" = t.id;

    -- super-admin dentro de tenant -> tenant-admin
    IF tenant_admin_role_id IS NOT NULL THEN
      UPDATE "user_roles" ur
      SET "role_id" = tenant_admin_role_id
      FROM "roles" src
      WHERE ur."role_id" = src.id
        AND src."slug" = 'super-admin'
        AND src."tenant_id" IS NULL
        AND ur."tenant_id" = t.id;
    END IF;

    -- tenant_memberships.role_id
    UPDATE "tenant_memberships" tm
    SET "role_id" = tr.id
    FROM "roles" src
    JOIN "roles" tr ON tr."tenant_id" = t.id AND tr."slug" = src."slug"
    WHERE tm."role_id" = src.id
      AND src."tenant_id" IS NULL
      AND tm."tenant_id" = t.id;

    IF tenant_admin_role_id IS NOT NULL THEN
      UPDATE "tenant_memberships" tm
      SET "role_id" = tenant_admin_role_id
      FROM "roles" src
      WHERE tm."role_id" = src.id
        AND src."slug" = 'super-admin'
        AND src."tenant_id" IS NULL
        AND tm."tenant_id" = t.id;
    END IF;
  END LOOP;

  -- 8. Backfill platform_user_roles para owners de plataforma (is_superuser = true)
  IF super_admin_role_id IS NOT NULL THEN
    INSERT INTO "platform_user_roles" ("user_id", "role_id")
    SELECT u.id, super_admin_role_id
    FROM "users" u
    WHERE u."is_superuser" = true
    ON CONFLICT DO NOTHING;
  END IF;
END $$;