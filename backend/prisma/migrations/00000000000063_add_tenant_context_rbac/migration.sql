CREATE TABLE "tenant_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "description" VARCHAR(255),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "tenant_roles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tenant_roles_tenant_id_fkey"
        FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "uq_tenant_roles_tenant_slug" ON "tenant_roles"("tenant_id", "slug");
CREATE UNIQUE INDEX "uq_tenant_roles_tenant_id" ON "tenant_roles"("tenant_id", "id");
CREATE INDEX "idx_tenant_roles_tenant_name" ON "tenant_roles"("tenant_id", "name");

CREATE TABLE "tenant_membership_roles" (
    "tenant_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "tenant_role_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tenant_membership_roles_pkey"
        PRIMARY KEY ("tenant_id", "membership_id", "tenant_role_id"),
    CONSTRAINT "tenant_membership_roles_membership_fkey"
        FOREIGN KEY ("tenant_id", "membership_id")
        REFERENCES "tenant_memberships"("tenant_id", "id")
        ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "tenant_membership_roles_role_fkey"
        FOREIGN KEY ("tenant_id", "tenant_role_id")
        REFERENCES "tenant_roles"("tenant_id", "id")
        ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE INDEX "idx_tenant_membership_roles_tenant_role"
    ON "tenant_membership_roles"("tenant_id", "tenant_role_id");

CREATE TABLE "tenant_role_permissions" (
    "tenant_id" UUID NOT NULL,
    "tenant_role_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tenant_role_permissions_pkey"
        PRIMARY KEY ("tenant_id", "tenant_role_id", "permission_id"),
    CONSTRAINT "tenant_role_permissions_role_fkey"
        FOREIGN KEY ("tenant_id", "tenant_role_id")
        REFERENCES "tenant_roles"("tenant_id", "id")
        ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "tenant_role_permissions_permission_fkey"
        FOREIGN KEY ("permission_id") REFERENCES "permissions"("id")
        ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX "idx_tenant_role_permissions_permission"
    ON "tenant_role_permissions"("permission_id");

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "permissions"
        WHERE "slug" = 'tenant.workspace.read'
          AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
    ) THEN
        RAISE EXCEPTION 'tenant.workspace.read exists with incompatible scope; inspect before migration';
    END IF;

    INSERT INTO "permissions"
        ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
    VALUES
        (gen_random_uuid(), 'Read tenant workspace context', 'tenant.workspace.read', 'tenant',
         'Read the authenticated member workspace context; this does not enable operational modules.',
         TRUE, TRUE, CURRENT_TIMESTAMP)
    ON CONFLICT ("slug") DO NOTHING;
END
$$;
