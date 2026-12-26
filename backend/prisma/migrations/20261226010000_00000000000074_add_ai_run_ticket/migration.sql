ALTER TABLE "ai_runs" ADD COLUMN "ticket_id" UUID;

CREATE INDEX "ai_runs_tenant_id_ticket_id_created_at_id_idx"
  ON "ai_runs"("tenant_id", "ticket_id", "created_at", "id");
