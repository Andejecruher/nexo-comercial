-- Expand only. Historical owner memberships are backfilled explicitly, not guessed here.
CREATE TYPE "tenant_membership_status" AS ENUM ('pending', 'active', 'inactive', 'suspended');

CREATE TABLE "tenant_memberships" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "tenant_membership_status" NOT NULL DEFAULT 'pending',
    "joined_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "tenant_memberships_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tenant_memberships_tenant_id_fkey"
        FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "tenant_memberships_user_id_fkey"
        FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "uq_tenant_memberships_tenant_user" ON "tenant_memberships"("tenant_id", "user_id");
CREATE UNIQUE INDEX "uq_tenant_memberships_tenant_id" ON "tenant_memberships"("tenant_id", "id");
CREATE INDEX "idx_tenant_memberships_user_status" ON "tenant_memberships"("user_id", "status");
CREATE INDEX "idx_tenant_memberships_tenant_status" ON "tenant_memberships"("tenant_id", "status");
