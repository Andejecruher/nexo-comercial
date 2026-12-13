-- Phase 2.7E: durable authorization invalidation intent.
--
-- Additive only. The event row records WHAT must be re-evaluated, never the
-- effective authorization, a credential or a token. Consumers re-read the
-- authoritative PostgreSQL state.

-- CreateEnum
CREATE TYPE "authorization_invalidation_subject" AS ENUM (
  'session',
  'user',
  'membership',
  'role',
  'permission',
  'capability',
  'tenant',
  'line',
  'credential',
  'platform_authorization'
);

-- CreateEnum
CREATE TYPE "authorization_invalidation_status" AS ENUM (
  'pending',
  'publishing',
  'published',
  'failed',
  'dead_lettered'
);

-- CreateTable
CREATE TABLE "authorization_invalidation_events" (
    "id" UUID NOT NULL,
    "sequence" BIGSERIAL NOT NULL,
    "subject" "authorization_invalidation_subject" NOT NULL,
    "subject_id" VARCHAR(255) NOT NULL,
    "tenant_id" UUID,
    "reason" VARCHAR(100),
    "correlation_id" VARCHAR(255) NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "authorization_invalidation_status" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_retry_at" TIMESTAMPTZ(6),
    "locked_at" TIMESTAMPTZ(6),
    "locked_by" VARCHAR(255),
    "published_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "authorization_invalidation_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "authorization_invalidation_events_sequence_key"
  ON "authorization_invalidation_events"("sequence");

-- CreateIndex
CREATE INDEX "authorization_invalidation_events_status_next_retry_at_idx"
  ON "authorization_invalidation_events"("status", "next_retry_at");

-- CreateIndex
CREATE INDEX "authorization_invalidation_events_tenant_id_occurred_at_idx"
  ON "authorization_invalidation_events"("tenant_id", "occurred_at");

-- CreateIndex
CREATE INDEX "authorization_invalidation_events_subject_subject_id_idx"
  ON "authorization_invalidation_events"("subject", "subject_id");

-- CreateIndex
CREATE INDEX "authorization_invalidation_events_occurred_at_idx"
  ON "authorization_invalidation_events"("occurred_at");

-- CreateIndex (Phase 2.7E SI-03): the HTTP request policy resolves a session
-- by the access token's sid (refresh_sessions.jti) for the token subject.
CREATE INDEX "refresh_sessions_jti_idx" ON "refresh_sessions"("jti");

-- Phase 2.7E.0 (§4.1): persist the effective token-bucket configuration.
-- Existing rows stay NULL and adopt the incoming value under the same LEAST
-- rule on their next acquisition. No budget is reset and no row is backfilled.
ALTER TABLE "rate_limit_buckets"
  ADD COLUMN "capacity_milli" INTEGER,
  ADD COLUMN "refill_milli_per_second" INTEGER;
