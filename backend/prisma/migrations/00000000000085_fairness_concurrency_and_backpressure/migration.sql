-- Phase 2.7D: durable fairness cursor, distributed concurrency semaphore and
-- bounded parking for inbox events.
--
-- Additive only. No tenant is enabled, no capability or permission is granted,
-- no commercial quota is assigned and no historical row is backfilled.
--
-- The authoritative clock is PostgreSQL (`clock_timestamp()`); application
-- hosts never write their wall clock into these rows.
--
-- `tenant_work_scheduler` is a scheduling cursor, not an accounting ledger:
-- it stores the last time a tenant was selected and an optional bounded
-- deferral. It can always be rebuilt from `last_served_at` semantics without
-- losing work, because the outbox rows remain the durable source of truth.
--
-- `concurrency_resources` stores the effective capacity per shared resource.
-- `concurrency_leases` stores one row per admitted in-flight operation. A lease
-- is owned by (holder_id, holder_token); release and renewal are token-fenced.

CREATE TABLE "tenant_work_scheduler" (
  "tenant_id"        UUID         NOT NULL,
  "last_served_at"   TIMESTAMPTZ(6),
  "deferred_until"   TIMESTAMPTZ(6),
  "last_defer_reason" VARCHAR(100),
  "created_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

  CONSTRAINT "tenant_work_scheduler_pkey" PRIMARY KEY ("tenant_id")
);

CREATE INDEX "tenant_work_scheduler_last_served_at_idx"
  ON "tenant_work_scheduler"("last_served_at");
CREATE INDEX "tenant_work_scheduler_deferred_until_idx"
  ON "tenant_work_scheduler"("deferred_until");

CREATE TABLE "concurrency_resources" (
  "resource_type" VARCHAR(30)  NOT NULL,
  "resource_key"  VARCHAR(255) NOT NULL,
  "capacity"      INTEGER      NOT NULL,
  "created_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

  CONSTRAINT "concurrency_resources_pkey" PRIMARY KEY ("resource_type", "resource_key"),
  CONSTRAINT "concurrency_resources_capacity_positive" CHECK ("capacity" > 0)
);

CREATE TABLE "concurrency_leases" (
  "id"            UUID         NOT NULL DEFAULT gen_random_uuid(),
  "resource_type" VARCHAR(30)  NOT NULL,
  "resource_key"  VARCHAR(255) NOT NULL,
  "holder_id"     VARCHAR(255) NOT NULL,
  "holder_token"  VARCHAR(64)  NOT NULL,
  "job_kind"      VARCHAR(30)  NOT NULL,
  "job_id"        UUID,
  "acquired_at"   TIMESTAMPTZ(6) NOT NULL,
  "renewed_at"    TIMESTAMPTZ(6) NOT NULL,
  "expires_at"    TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "concurrency_leases_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "concurrency_leases_holder_token_key" UNIQUE ("holder_token"),
  CONSTRAINT "concurrency_leases_expiry_after_acquisition" CHECK ("expires_at" > "acquired_at")
);

-- Count active leases per resource and reclaim expired ones.
CREATE INDEX "concurrency_leases_resource_type_resource_key_expires_at_idx"
  ON "concurrency_leases"("resource_type", "resource_key", "expires_at");
CREATE INDEX "concurrency_leases_expires_at_idx"
  ON "concurrency_leases"("expires_at");
CREATE INDEX "concurrency_leases_job_kind_job_id_idx"
  ON "concurrency_leases"("job_kind", "job_id");

-- Bounded parking for inbox events: a parked event is not re-selected until its
-- backoff expires, without consuming the provider retry budget.
ALTER TABLE "inbox_events"
  ADD COLUMN "parked_until" TIMESTAMPTZ(6),
  ADD COLUMN "park_count" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "inbox_events_status_parked_until_idx"
  ON "inbox_events"("status", "parked_until");

-- Fair selection orders each tenant partition by age; this index keeps the
-- per-tenant window bounded instead of sorting the whole eligible set.
CREATE INDEX "outbox_events_tenant_id_created_at_idx"
  ON "outbox_events"("tenant_id", "created_at");
