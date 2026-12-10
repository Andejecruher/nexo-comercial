-- Phase 2.3.2: tenant CRM permission catalogue rows.
--
-- These are platform permission catalogue rows, NOT grants. They are never
-- attached to the Owner role automatically: a tenant administrator must grant
-- them explicitly through a tenant role. This mirrors the messaging permission
-- migration so a freshly migrated database has the CRM permissions even when
-- the seed is not executed.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" IN ('tenant.crm.read', 'tenant.crm.write')
      AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'tenant CRM permissions exist with incompatible scope; inspect before migration';
  END IF;

  INSERT INTO "permissions"
    ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
  VALUES
    (gen_random_uuid(), 'Read tenant CRM data', 'tenant.crm.read', 'tenant',
     'Read CRM records inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Write tenant CRM data', 'tenant.crm.write', 'tenant',
     'Create and update CRM records inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP)
  ON CONFLICT ("slug") DO NOTHING;
END
$$;
