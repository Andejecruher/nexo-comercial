-- Phase 2.5D: tickets tenant capability and tenant ticket permissions.
--
-- Additive only:
--  * `tickets` joins the closed capability enum. No capability row is created,
--    so every tenant keeps tickets disabled (absence means disabled).
--  * The two tenant ticket permissions are catalogue rows, NOT grants. They are
--    never attached to the Owner role or to a platform role automatically.
--
-- ALTER TYPE ... ADD VALUE is executed alone in this statement block. The new
-- value is not used by any row in this migration, so it is safe on PostgreSQL
-- 12+ even inside Prisma's migration transaction.
ALTER TYPE "tenant_capability_key" ADD VALUE IF NOT EXISTS 'tickets';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" IN ('tenant.tickets.read', 'tenant.tickets.manage')
      AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'tenant ticket permissions exist with incompatible scope; inspect before migration';
  END IF;

  INSERT INTO "permissions"
    ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
  VALUES
    (gen_random_uuid(), 'Read tenant tickets', 'tenant.tickets.read', 'tenant',
     'Read tickets and their messages inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Manage tenant tickets', 'tenant.tickets.manage', 'tenant',
     'Create, update the status of and close tickets inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP)
  ON CONFLICT ("slug") DO NOTHING;
END
$$;
