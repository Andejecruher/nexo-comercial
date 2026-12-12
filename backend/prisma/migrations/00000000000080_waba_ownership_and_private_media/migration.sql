-- Phase 2.6D: WABA ownership and private media support (additive).
--
-- This migration assigns no ownership to existing rows. `waba_ownerships` is
-- populated lazily by the communication-line trigger for lines created or
-- updated after this migration. A NULL tenant records a WABA seen only on a
-- historical line: it is ambiguous and never authorizes a private claim.
--
-- Why a table instead of only a trigger SELECT: two concurrent inserts of lines
-- for different tenants could both read "no owner" before either commits. The
-- upsert below serializes on the primary key, so the loser observes the winner's
-- tenant after waiting and is rejected deterministically.

CREATE TABLE "waba_ownerships" (
  "waba_id"    VARCHAR(100) NOT NULL,
  "tenant_id"  UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "waba_ownerships_pkey" PRIMARY KEY ("waba_id"),
  CONSTRAINT "waba_ownerships_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX "waba_ownerships_tenant_id_idx" ON "waba_ownerships"("tenant_id");

COMMENT ON TABLE "waba_ownerships" IS
  'Phase 2.6D WABA ownership. One row per WABA; NULL tenant means historical/ambiguous.';

-- ── 1. A line claims (or observes) its WABA atomically ──────────────────────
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

  -- Defense in depth for rows that predate this migration and therefore have
  -- no ownership row yet.
  IF EXISTS (
    SELECT 1 FROM communication_lines
     WHERE whatsapp_business_account_id = NEW.whatsapp_business_account_id
       AND communication_line_tenant_id IS NULL
       AND id IS DISTINCT FROM NEW.id
  ) THEN
    RAISE EXCEPTION
      'WABA % is shared with a historical line', NEW.whatsapp_business_account_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "communication_lines_waba_owner"
  BEFORE INSERT OR UPDATE OF whatsapp_business_account_id, communication_line_tenant_id
  ON "communication_lines"
  FOR EACH ROW EXECUTE FUNCTION "enforce_communication_line_waba_ownership"();

-- ── 2. A managed template owner agrees with the WABA ownership row ─────────
-- Redefines the 2.6B function (no applied migration is edited). The line checks
-- remain; the ownership table is the concurrency-safe authority.
CREATE OR REPLACE FUNCTION "enforce_managed_template_ownership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  owner uuid;
BEGIN
  IF NEW.tenant_id IS NOT NULL THEN
    SELECT tenant_id INTO owner FROM waba_ownerships WHERE waba_id = NEW.waba_id;
    IF NOT FOUND THEN
      -- A line may predate the ownership row (no backfill was authorized).
      IF EXISTS (
        SELECT 1 FROM communication_lines
         WHERE whatsapp_business_account_id = NEW.waba_id
           AND communication_line_tenant_id = NEW.tenant_id
      ) AND NOT EXISTS (
        SELECT 1 FROM communication_lines
         WHERE whatsapp_business_account_id = NEW.waba_id
           AND communication_line_tenant_id IS DISTINCT FROM NEW.tenant_id
      ) THEN
        INSERT INTO waba_ownerships (waba_id, tenant_id)
        VALUES (NEW.waba_id, NEW.tenant_id)
        ON CONFLICT (waba_id) DO NOTHING;
        SELECT tenant_id INTO owner FROM waba_ownerships WHERE waba_id = NEW.waba_id;
      END IF;
    END IF;

    IF owner IS DISTINCT FROM NEW.tenant_id THEN
      IF owner IS NULL THEN
        RAISE EXCEPTION
          'WABA % is not privately owned by tenant %', NEW.waba_id, NEW.tenant_id
          USING ERRCODE = '23514';
      ELSE
        RAISE EXCEPTION
          'WABA % is already used by another tenant or a historical line', NEW.waba_id
          USING ERRCODE = '23514';
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1 FROM communication_lines
       WHERE whatsapp_business_account_id = NEW.waba_id
         AND communication_line_tenant_id IS DISTINCT FROM NEW.tenant_id
    ) THEN
      RAISE EXCEPTION
        'WABA % is already used by another tenant or a historical line', NEW.waba_id
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- ── 3. Attachment ownership lookup indexes ─────────────────────────────────
CREATE INDEX "attachments_tenant_id_message_id_idx"
  ON "attachments"("tenant_id", "message_id");
CREATE INDEX "attachments_communication_line_id_idx"
  ON "attachments"("communication_line_id");
