-- Phase 2.6E: campaign and template tenant capabilities and permissions.
--
-- Additive only:
--  * `campaigns` and `templates` join the closed capability enum. No capability
--    row is created, so every tenant keeps both modules disabled (absence of a
--    row means disabled).
--  * The campaign/template tenant permissions are catalogue rows, NOT grants.
--    They are never attached to the Owner role or to a platform role.
--
-- No tenant is enabled, no campaign is executed and no provider is called by
-- this migration.
ALTER TYPE "tenant_capability_key" ADD VALUE IF NOT EXISTS 'campaigns';
ALTER TYPE "tenant_capability_key" ADD VALUE IF NOT EXISTS 'templates';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" IN (
      'tenant.campaigns.read',
      'tenant.campaigns.manage',
      'tenant.campaigns.execute',
      'tenant.templates.read',
      'tenant.templates.manage'
    )
      AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'tenant campaign/template permissions exist with incompatible scope; inspect before migration';
  END IF;

  INSERT INTO "permissions"
    ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
  VALUES
    (gen_random_uuid(), 'Read tenant campaigns', 'tenant.campaigns.read', 'tenant',
     'Read campaigns and their private media inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Manage tenant campaigns', 'tenant.campaigns.manage', 'tenant',
     'Create campaigns and upload their private media inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Execute tenant campaigns', 'tenant.campaigns.execute', 'tenant',
     'Reserved for the future commercial execution of a campaign. It enables no send in Phase 2.6E.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Read tenant templates', 'tenant.templates.read', 'tenant',
     'Read the template catalogue and template media inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Manage tenant templates', 'tenant.templates.manage', 'tenant',
     'Create, edit, delete and upload samples for templates inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP)
  ON CONFLICT ("slug") DO NOTHING;
END
$$;

-- ── WABA ownership for lines that predate the ownership row ─────────────────
-- Migration 80 protects a WABA through the upserted ownership row. A line that
-- predates the row (no backfill was authorized) could still be claimed by
-- another tenant: the upsert would insert the claimant as owner before any
-- check. This redefinition keeps the 80 behavior and adds a check against
-- every existing line of the WABA, so a pre-existing private or historical
-- line always wins over a new claim. It raises, so the inserted ownership row
-- is rolled back with the line.
CREATE OR REPLACE FUNCTION "enforce_communication_line_waba_ownership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  owner uuid;
BEGIN
  IF NEW.whatsapp_business_account_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Upsert, never a plain SELECT: under concurrency the conflict resolution
  -- waits for the winning transaction and returns its committed tenant.
  INSERT INTO waba_ownerships (waba_id, tenant_id)
  VALUES (NEW.whatsapp_business_account_id, NEW.communication_line_tenant_id)
  ON CONFLICT (waba_id) DO UPDATE SET updated_at = now()
  RETURNING tenant_id INTO owner;

  IF NEW.communication_line_tenant_id IS NULL THEN
    IF owner IS NOT NULL THEN
      RAISE EXCEPTION
        'historical line cannot use a privately owned WABA (waba=%, owner=%)',
        NEW.whatsapp_business_account_id, owner
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF owner IS NULL THEN
    RAISE EXCEPTION
      'WABA % is used by historical lines and cannot be claimed privately',
      NEW.whatsapp_business_account_id
      USING ERRCODE = '23514';
  END IF;
  IF owner IS DISTINCT FROM NEW.communication_line_tenant_id THEN
    RAISE EXCEPTION
      'WABA % is already owned by another tenant', NEW.whatsapp_business_account_id
      USING ERRCODE = '23514';
  END IF;

  -- Defense in depth for rows that predate the ownership table: any existing
  -- line of another tenant (or a historical line) blocks the claim, even when
  -- no ownership row existed when this statement started.
  IF EXISTS (
    SELECT 1 FROM communication_lines
     WHERE whatsapp_business_account_id = NEW.whatsapp_business_account_id
       AND id IS DISTINCT FROM NEW.id
       AND communication_line_tenant_id IS DISTINCT FROM NEW.communication_line_tenant_id
  ) THEN
    RAISE EXCEPTION
      'WABA % is shared with another tenant or a historical line',
      NEW.whatsapp_business_account_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
