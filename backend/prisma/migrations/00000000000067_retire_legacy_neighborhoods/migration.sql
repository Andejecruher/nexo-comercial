BEGIN;

-- Prevent legacy writes from racing the precondition and the DDL.
LOCK TABLE "citizens" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "citizens"
    WHERE "neighborhood_id" IS NOT NULL AND "asentamiento_id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot retire neighborhoods: citizens still have unresolved legacy neighborhood IDs'
      USING HINT = 'Run the SEPOMEX import and citizen backfill, then resolve all remaining legacy IDs before retrying.';
  END IF;
END $$;

-- Preserve text-only addresses in the active snapshot. The original text stays
-- in the ignored historical column, and existing SEPOMEX snapshots win.
UPDATE "citizens"
SET "colonia" = btrim("neighborhood")
WHERE "colonia" IS NULL AND NULLIF(btrim("neighborhood"), '') IS NOT NULL;

ALTER TABLE "citizens"
  DROP CONSTRAINT "citizens_neighborhood_id_fkey",
  DROP COLUMN "neighborhood_id";

DROP TABLE "neighborhoods";

COMMIT;
