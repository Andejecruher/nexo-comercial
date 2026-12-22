-- AlterTable
ALTER TABLE "conversation_bulk_items"
ADD COLUMN "attempt_number" INTEGER;

-- AlterTable
ALTER TABLE "export_jobs"
ADD COLUMN "uncertain_at" TIMESTAMPTZ(6);
