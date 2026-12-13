-- Phase 2.7C: distributed token buckets for shared technical budgets.
--
-- Additive only. No tenant is enabled, no capability or permission is granted
-- and no commercial budget is assigned.
--
-- The authoritative clock is PostgreSQL (`clock_timestamp()`); application
-- hosts never write their wall clock into these rows.
--
-- `tokens` is stored in milli-token units (1 token = 1000) to keep refill
-- arithmetic integral and avoid floating point drift. A bucket is identified
-- by (policy, dimension, bucket_key); `bucket_key` is derived from persisted
-- resources (tenant id, communication line id) or a one-way hash of a
-- normalized destination, never from a raw request payload.

CREATE TABLE "rate_limit_buckets" (
  "policy"     VARCHAR(50)  NOT NULL,
  "dimension"  VARCHAR(30)  NOT NULL,
  "bucket_key" VARCHAR(255) NOT NULL,
  "tokens"     INTEGER      NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

  CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY ("policy", "dimension", "bucket_key"),
  CONSTRAINT "rate_limit_buckets_tokens_nonnegative" CHECK ("tokens" >= 0)
);

-- Maintenance scans by last activity; a bucket is only eligible after it is
-- fully refilled and idle for the configured retention.
CREATE INDEX "rate_limit_buckets_updated_at_idx" ON "rate_limit_buckets"("updated_at");
