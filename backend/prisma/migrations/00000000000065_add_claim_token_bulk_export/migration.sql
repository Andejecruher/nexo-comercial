-- AlterTable
ALTER TABLE "conversation_bulk_items" ADD COLUMN "claim_token" VARCHAR(64);

-- AlterTable
ALTER TABLE "export_jobs" ADD COLUMN "claim_token" VARCHAR(64);
