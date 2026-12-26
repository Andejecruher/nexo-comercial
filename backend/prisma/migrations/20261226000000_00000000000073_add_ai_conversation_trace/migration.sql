ALTER TABLE "ai_runs"
  ADD COLUMN "turn_id" TEXT,
  ADD COLUMN "routing_reason" TEXT,
  ADD COLUMN "prompt_version" INTEGER,
  ADD COLUMN "termination_code" TEXT,
  ADD COLUMN "total_input_tokens" INTEGER,
  ADD COLUMN "total_output_tokens" INTEGER,
  ADD COLUMN "total_tokens" INTEGER,
  ADD COLUMN "total_duration_ms" INTEGER,
  ADD COLUMN "inbound_message_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "outbound_message_id" UUID,
  ADD COLUMN "outbox_event_id" UUID;

ALTER TABLE "ai_tool_calls"
  ADD COLUMN "provider_tool_call_id" TEXT,
  ADD COLUMN "iteration" INTEGER,
  ADD COLUMN "position" INTEGER,
  ADD COLUMN "http_status" INTEGER;

CREATE TABLE "ai_trace_steps" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "run_id" UUID NOT NULL,
  "tool_call_id" UUID,
  "sequence_order" INTEGER NOT NULL,
  "iteration" INTEGER,
  "step_type" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMPTZ(6),
  "duration_ms" INTEGER,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  CONSTRAINT "ai_trace_steps_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_trace_steps_run_id_fkey" FOREIGN KEY ("run_id")
    REFERENCES "ai_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ai_trace_steps_tool_call_id_fkey" FOREIGN KEY ("tool_call_id")
    REFERENCES "ai_tool_calls"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "ai_runs_tenant_id_conversation_id_created_at_idx"
  ON "ai_runs"("tenant_id", "conversation_id", "created_at");
CREATE UNIQUE INDEX "ai_trace_steps_run_id_sequence_order_key"
  ON "ai_trace_steps"("run_id", "sequence_order");
CREATE INDEX "ai_trace_steps_tenant_id_run_id_sequence_order_idx"
  ON "ai_trace_steps"("tenant_id", "run_id", "sequence_order");
CREATE INDEX "ai_trace_steps_tool_call_id_idx" ON "ai_trace_steps"("tool_call_id");
