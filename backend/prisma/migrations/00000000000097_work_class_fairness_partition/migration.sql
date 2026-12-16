-- Phase 2.8D.5.1: partition the durable tenant scheduling cursor by work class.
--
-- Problem: one row per tenant was advanced by every claim path (outbox,
-- campaigns, bulk, workflow, AI). A service by one class moved the tenant to the
-- back of every other class, producing a stable cross-class skew.
--
-- This migration is additive for data: every existing row becomes the
-- `outbox` row, because that consumer historically owned the shared cursor and
-- campaigns/individual messaging still share it. No accepted work is stored in
-- this table; the cursor is scheduling state only and the durable work remains
-- in outbox_events, conversation_bulk_items, workflow_step_executions and
-- ai_runs. Losing or reordering the cursor can only change the starting order,
-- never drop work.
--
-- The work class is a closed catalogue validated here, not a free-text payload
-- value. Adding a class requires a new migration and a real consumer.
--
-- Consumer compatibility: this is a coordinated-upgrade migration. Older
-- workers use `ON CONFLICT (tenant_id)` and join the cursor by tenant alone;
-- after the primary-key change those writes fail closed (no matching unique
-- constraint) and the joins would see several class rows. Drain old
-- outbox/bulk/workflow/AI consumers before deploying the partitioned code.

ALTER TABLE "tenant_work_scheduler"
  ADD COLUMN "work_class" VARCHAR(32) NOT NULL DEFAULT 'outbox';

ALTER TABLE "tenant_work_scheduler"
  DROP CONSTRAINT "tenant_work_scheduler_pkey";

ALTER TABLE "tenant_work_scheduler"
  ADD CONSTRAINT "tenant_work_scheduler_pkey" PRIMARY KEY ("tenant_id", "work_class");

ALTER TABLE "tenant_work_scheduler"
  ADD CONSTRAINT "tenant_work_scheduler_work_class_check"
  CHECK ("work_class" IN ('outbox', 'bulk', 'workflow', 'ai'));

-- The selection and deferral predicates now always filter by class before
-- ordering by time; the previous single-column indexes are superseded.
DROP INDEX "tenant_work_scheduler_last_served_at_idx";
DROP INDEX "tenant_work_scheduler_deferred_until_idx";

CREATE INDEX "tenant_work_scheduler_work_class_last_served_at_idx"
  ON "tenant_work_scheduler"("work_class", "last_served_at");
CREATE INDEX "tenant_work_scheduler_work_class_deferred_until_idx"
  ON "tenant_work_scheduler"("work_class", "deferred_until");
