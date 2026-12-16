-- Phase 2.8E.3 - private document processing pipeline.
--
-- Additive only: no previous migration is rewritten, no row is backfilled, no
-- tenant/capability/permission/grant is enabled. The original document bytes
-- stay in `attachments` + private object storage; these tables hold durable
-- processing identity, versioned results and per-page provenance.
--
-- Physical ownership is composite:
--   jobs.(tenant_id, attachment_id)  -> attachments.(tenant_id, id)
--   results.(tenant_id, job_id)       -> jobs.(tenant_id, id)
--   results.(tenant_id, attachment_id)-> attachments.(tenant_id, id)
--   pages.(tenant_id, result_id)      -> results.(tenant_id, id)
-- A cross-tenant reference is therefore rejected by PostgreSQL, not only by
-- application code.

-- ── 0. Attachment ownership anchor (nullable tenant stays historical) ───────
CREATE UNIQUE INDEX "uq_attachments_tenant_id_id" ON "attachments" ("tenant_id", "id");

-- ── 1. Closed work class catalogue gains the real document consumer ─────────
ALTER TABLE "tenant_work_scheduler"
  DROP CONSTRAINT "tenant_work_scheduler_work_class_check";
ALTER TABLE "tenant_work_scheduler"
  ADD CONSTRAINT "tenant_work_scheduler_work_class_check"
  CHECK ("work_class" IN ('outbox', 'bulk', 'workflow', 'ai', 'document'));

-- ── 2. Enums ────────────────────────────────────────────────────────────────
CREATE TYPE "document_processing_status" AS ENUM (
  'pending', 'running', 'succeeded', 'failed', 'blocked', 'cancelled', 'revoked'
);
CREATE TYPE "document_extraction_method" AS ENUM (
  'native_pdf', 'ocr', 'hybrid', 'unsupported'
);

-- ── 3. Durable processing job ───────────────────────────────────────────────
CREATE TABLE "document_processing_jobs" (
  "id"                     UUID NOT NULL,
  "tenant_id"              UUID NOT NULL,
  "attachment_id"          UUID NOT NULL,
  "actor_user_id"          UUID NOT NULL,
  "correlation_id"         UUID NOT NULL,
  "source_content_sha256"  CHAR(64) NOT NULL,
  "processing_profile"     VARCHAR(64) NOT NULL,
  "extractor_version"      VARCHAR(64) NOT NULL,
  "request_hash"           CHAR(64) NOT NULL,
  "idempotency_key"        VARCHAR(128) NOT NULL,
  "status"                 "document_processing_status" NOT NULL DEFAULT 'pending',
  "deadline_at"            TIMESTAMPTZ(6) NOT NULL,
  "attempt_token"          UUID,
  "lease_owner"            VARCHAR(100),
  "lease_expires_at"       TIMESTAMPTZ(6),
  "attempts"               INTEGER NOT NULL DEFAULT 0,
  "max_attempts"           INTEGER NOT NULL DEFAULT 3,
  "next_attempt_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "stop_reason"            VARCHAR(100),
  "last_error_code"        VARCHAR(80),
  "started_at"             TIMESTAMPTZ(6),
  "finished_at"            TIMESTAMPTZ(6),
  "created_at"             TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"             TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "document_processing_jobs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "document_processing_jobs_attempt_token_key"
  ON "document_processing_jobs" ("attempt_token");
CREATE UNIQUE INDEX "uq_document_processing_jobs_tenant_id_id"
  ON "document_processing_jobs" ("tenant_id", "id");
CREATE UNIQUE INDEX "uq_document_processing_jobs_idempotency"
  ON "document_processing_jobs" ("tenant_id", "idempotency_key");
CREATE INDEX "idx_document_processing_jobs_dispatch"
  ON "document_processing_jobs" ("status", "next_attempt_at", "created_at");
CREATE INDEX "idx_document_processing_jobs_tenant_status"
  ON "document_processing_jobs" ("tenant_id", "status", "created_at");
CREATE INDEX "idx_document_processing_jobs_attachment_profile"
  ON "document_processing_jobs" ("tenant_id", "attachment_id", "processing_profile");

-- Only one non-terminal processing per attachment/profile: a second logical
-- request for the same source must replay or wait, never run twice.
CREATE UNIQUE INDEX "uq_document_processing_jobs_active_attachment_profile"
  ON "document_processing_jobs" ("tenant_id", "attachment_id", "processing_profile")
  WHERE "status" IN ('pending', 'running');

ALTER TABLE "document_processing_jobs"
  ADD CONSTRAINT "document_processing_jobs_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "document_processing_jobs"
  ADD CONSTRAINT "document_processing_jobs_tenant_attachment_fkey"
  FOREIGN KEY ("tenant_id", "attachment_id") REFERENCES "attachments"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "document_processing_jobs"
  ADD CONSTRAINT "document_processing_jobs_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "document_processing_jobs"
  ADD CONSTRAINT "document_processing_jobs_shape_check" CHECK (
    "source_content_sha256" ~ '^[0-9a-f]{64}$'
    AND "request_hash" ~ '^[0-9a-f]{64}$'
    AND "processing_profile" ~ '^[a-z0-9_]{1,64}$'
    AND "extractor_version" ~ '^[a-z0-9._-]{1,64}$'
    AND char_length("idempotency_key") BETWEEN 16 AND 128
    AND "attempts" BETWEEN 0 AND "max_attempts"
    AND "max_attempts" BETWEEN 1 AND 10
    AND "deadline_at" > "created_at"
    AND ("status" <> 'running' OR (
      "attempt_token" IS NOT NULL
      AND "lease_owner" IS NOT NULL
      AND "lease_expires_at" IS NOT NULL
      AND "lease_expires_at" <= "deadline_at"
    ))
    AND ("status" NOT IN ('pending', 'succeeded', 'blocked', 'failed', 'cancelled', 'revoked')
      OR "lease_expires_at" IS NULL)
  );

-- State machine is physical: identity is immutable, a claim needs one fresh
-- token, a stale worker can never overwrite a settled job and a terminal state
-- is never revived.
CREATE OR REPLACE FUNCTION "guard_document_processing_job"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
    OR NEW."attachment_id" IS DISTINCT FROM OLD."attachment_id"
    OR NEW."actor_user_id" IS DISTINCT FROM OLD."actor_user_id"
    OR NEW."correlation_id" IS DISTINCT FROM OLD."correlation_id"
    OR NEW."source_content_sha256" IS DISTINCT FROM OLD."source_content_sha256"
    OR NEW."processing_profile" IS DISTINCT FROM OLD."processing_profile"
    OR NEW."extractor_version" IS DISTINCT FROM OLD."extractor_version"
    OR NEW."request_hash" IS DISTINCT FROM OLD."request_hash"
    OR NEW."idempotency_key" IS DISTINCT FROM OLD."idempotency_key"
    OR NEW."max_attempts" IS DISTINCT FROM OLD."max_attempts"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'Document processing identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW."attempts" < OLD."attempts" THEN
    RAISE EXCEPTION 'Document processing attempts cannot decrease' USING ERRCODE = '23514';
  END IF;

  IF NEW."status" = OLD."status" THEN
    RETURN NEW;
  END IF;

  IF OLD."status"::text IN ('succeeded', 'failed', 'blocked', 'cancelled', 'revoked') THEN
    RAISE EXCEPTION 'Document processing job is terminal' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'pending' THEN
    IF NEW."status" = 'running' THEN
      IF NEW."attempt_token" IS NULL OR OLD."attempt_token" IS NOT NULL
        OR NEW."lease_owner" IS NULL OR NEW."lease_expires_at" IS NULL
        OR NEW."attempts" <> OLD."attempts" + 1 THEN
        RAISE EXCEPTION 'Document processing claim requires a fresh token, lease and one attempt'
          USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status"::text IN ('cancelled', 'revoked', 'failed', 'blocked') THEN
      IF NEW."lease_expires_at" IS NOT NULL THEN
        RAISE EXCEPTION 'Unclaimed document processing cannot keep a lease' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'Invalid document processing transition from pending' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- running -> pending is the only recovery transition and releases the lease.
  IF NEW."status" = 'pending' THEN
    IF NEW."attempt_token" IS NOT NULL OR NEW."lease_expires_at" IS NOT NULL
      OR NEW."lease_owner" IS NOT NULL THEN
      RAISE EXCEPTION 'Recovered document processing must release its lease' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status"::text IN ('succeeded', 'blocked', 'failed', 'cancelled', 'revoked') THEN
    IF NEW."lease_expires_at" IS NOT NULL THEN
      RAISE EXCEPTION 'Settled document processing must release its lease' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Invalid document processing transition from running' USING ERRCODE = '23514';
END $$;

CREATE TRIGGER "document_processing_jobs_guard"
  BEFORE UPDATE ON "document_processing_jobs"
  FOR EACH ROW EXECUTE FUNCTION "guard_document_processing_job"();

-- ── 4. Versioned result ─────────────────────────────────────────────────────
CREATE TABLE "document_processing_results" (
  "id"                     UUID NOT NULL,
  "tenant_id"              UUID NOT NULL,
  "job_id"                 UUID NOT NULL,
  "attachment_id"          UUID NOT NULL,
  "source_content_sha256"  CHAR(64) NOT NULL,
  "extractor_version"      VARCHAR(64) NOT NULL,
  "extraction_method"      "document_extraction_method" NOT NULL,
  "document_class"         VARCHAR(40) NOT NULL,
  "page_count"             INTEGER NOT NULL,
  "normalized_text_sha256" CHAR(64) NOT NULL,
  "normalized_text_bytes"  INTEGER NOT NULL,
  "warnings"               JSONB NOT NULL DEFAULT '[]',
  "quality"                JSONB NOT NULL DEFAULT '{}',
  "result_hash"            CHAR(64) NOT NULL,
  "created_at"             TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_processing_results_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "document_processing_results_job_id_key"
  ON "document_processing_results" ("job_id");
CREATE UNIQUE INDEX "uq_document_processing_results_tenant_id_id"
  ON "document_processing_results" ("tenant_id", "id");
CREATE UNIQUE INDEX "uq_document_processing_results_tenant_job"
  ON "document_processing_results" ("tenant_id", "job_id");
CREATE INDEX "idx_document_processing_results_tenant_attachment"
  ON "document_processing_results" ("tenant_id", "attachment_id");

ALTER TABLE "document_processing_results"
  ADD CONSTRAINT "document_processing_results_tenant_job_fkey"
  FOREIGN KEY ("tenant_id", "job_id") REFERENCES "document_processing_jobs"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "document_processing_results"
  ADD CONSTRAINT "document_processing_results_tenant_attachment_fkey"
  FOREIGN KEY ("tenant_id", "attachment_id") REFERENCES "attachments"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "document_processing_results"
  ADD CONSTRAINT "document_processing_results_shape_check" CHECK (
    "source_content_sha256" ~ '^[0-9a-f]{64}$'
    AND "normalized_text_sha256" ~ '^[0-9a-f]{64}$'
    AND "result_hash" ~ '^[0-9a-f]{64}$'
    AND "page_count" BETWEEN 1 AND 30
    AND "normalized_text_bytes" BETWEEN 0 AND 262144
    AND "document_class" IN (
      'pdf_text', 'pdf_scanned', 'pdf_mixed', 'image', 'unsupported'
    )
  );

-- ── 5. Per-page provenance ─────────────────────────────────────────────────
CREATE TABLE "document_processing_pages" (
  "id"                UUID NOT NULL,
  "tenant_id"         UUID NOT NULL,
  "result_id"         UUID NOT NULL,
  "page_number"       INTEGER NOT NULL,
  "extraction_method" "document_extraction_method" NOT NULL,
  "text"              TEXT NOT NULL,
  "text_sha256"       CHAR(64) NOT NULL,
  "char_count"        INTEGER NOT NULL,
  "warnings"          JSONB NOT NULL DEFAULT '[]',
  "quality"           JSONB NOT NULL DEFAULT '{}',
  "created_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_processing_pages_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_document_processing_pages_result_page"
  ON "document_processing_pages" ("result_id", "page_number");
CREATE INDEX "idx_document_processing_pages_tenant_result"
  ON "document_processing_pages" ("tenant_id", "result_id");

ALTER TABLE "document_processing_pages"
  ADD CONSTRAINT "document_processing_pages_tenant_result_fkey"
  FOREIGN KEY ("tenant_id", "result_id") REFERENCES "document_processing_results"("tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "document_processing_pages"
  ADD CONSTRAINT "document_processing_pages_shape_check" CHECK (
    "page_number" BETWEEN 1 AND 30
    AND "char_count" >= 0
    AND "char_count" = char_length("text")
    AND "text_sha256" ~ '^[0-9a-f]{64}$'
    AND octet_length("text") <= 262144
  );
