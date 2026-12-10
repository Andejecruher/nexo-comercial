-- Phase 2.4H.2: explicit tenant ownership for Attachment.
--
-- An attachment that is tenant-operational data must have a verifiable owner
-- from creation time. `uploaded_by` is never an ownership source: a user can
-- belong to several tenants. Historical/ambiguous rows keep NULL and are never
-- reusable by a tenant.

ALTER TABLE "attachments" ADD COLUMN "tenant_id" UUID;

ALTER TABLE "attachments"
  ADD CONSTRAINT "attachments_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE INDEX "attachments_tenant_id_idx" ON "attachments" ("tenant_id");

-- ── Backfill only unambiguous ownership ─────────────────────────────────────
-- Derive from Message when the linked Citizen does not disagree. Never guess
-- from uploaded_by, filename, phone or storage key. Conflicting rows stay NULL.
UPDATE "attachments" a
   SET "tenant_id" = m."tenant_id"
  FROM "messages" m
 WHERE a."message_id" = m."id"
   AND a."tenant_id" IS NULL
   AND m."tenant_id" IS NOT NULL
   AND (
     a."citizen_id" IS NULL
     OR EXISTS (
       SELECT 1 FROM "citizens" c
        WHERE c."id" = a."citizen_id"
          AND c."citizen_tenant_id" = m."tenant_id"
     )
   );

-- Rows without a message derive from an explicit Citizen owner.
UPDATE "attachments" a
   SET "tenant_id" = c."citizen_tenant_id"
  FROM "citizens" c
 WHERE a."citizen_id" = c."id"
   AND a."tenant_id" IS NULL
   AND a."message_id" IS NULL
   AND c."citizen_tenant_id" IS NOT NULL;

-- ── Ownership consistency and immutability ──────────────────────────────────
CREATE OR REPLACE FUNCTION "enforce_attachment_ownership"()
RETURNS trigger AS $$
DECLARE
  owner uuid;
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD."tenant_id" IS NOT NULL
     AND NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id" THEN
    RAISE EXCEPTION 'attachment tenant ownership is immutable (id=%)', OLD."id";
  END IF;

  IF NEW."message_id" IS NOT NULL THEN
    SELECT "tenant_id" INTO owner FROM "messages" WHERE "id" = NEW."message_id";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'attachment message does not exist (id=%)', NEW."message_id";
    END IF;
    -- A tenant-owned message can only receive an attachment of that tenant.
    IF owner IS NOT NULL AND owner IS DISTINCT FROM NEW."tenant_id" THEN
      RAISE EXCEPTION 'attachment tenant does not own message %', NEW."message_id";
    END IF;
  END IF;

  IF NEW."citizen_id" IS NOT NULL THEN
    SELECT "citizen_tenant_id" INTO owner FROM "citizens" WHERE "id" = NEW."citizen_id";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'attachment citizen does not exist (id=%)', NEW."citizen_id";
    END IF;
    IF owner IS NOT NULL AND owner IS DISTINCT FROM NEW."tenant_id" THEN
      RAISE EXCEPTION 'attachment tenant does not own citizen %', NEW."citizen_id";
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "attachments_ownership"
  BEFORE INSERT OR UPDATE OF "tenant_id", "message_id", "citizen_id"
  ON "attachments"
  FOR EACH ROW
  EXECUTE FUNCTION "enforce_attachment_ownership"();
