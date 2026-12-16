-- Phase 2.8E.4 - structured document extraction, validation and evidence.
--
-- Additive only: no previous migration is rewritten, no row is backfilled, no
-- tenant/capability/permission/grant is enabled and no document is extracted.
--
-- Physical ownership is composite and doubles as a tenancy proof:
--   jobs.(tenant_id, source_result_id) -> document_processing_results.(tenant_id, id)
--   jobs.(tenant_id, attachment_id)    -> attachments.(tenant_id, id)
--   results.(tenant_id, job_id)        -> jobs.(tenant_id, id)
--   fields.(tenant_id, result_id)      -> results.(tenant_id, id)
--   evidence.(tenant_id, field_id)     -> fields.(tenant_id, id)
--   evidence.(tenant_id, page_id)      -> document_processing_pages.(tenant_id, id)
--
-- Triggers additionally prove that:
--   * a job only admits a succeeded document result with the same source hash;
--   * a result pins exactly the job's source, schema and extractor identity;
--   * evidence cites a page of the job's own source result;
--   * terminal jobs are never revived and stale attempts never settle.

-- ── 0. Page ownership anchor for evidence FKs ───────────────────────────────
CREATE UNIQUE INDEX "uq_document_processing_pages_tenant_id_id"
  ON "document_processing_pages" ("tenant_id", "id");

-- ── 1. Enums ────────────────────────────────────────────────────────────────
CREATE TYPE "structured_extraction_result_status" AS ENUM (
  'succeeded', 'partial', 'rejected', 'uncertain'
);
CREATE TYPE "structured_field_state" AS ENUM (
  'missing', 'candidate', 'validated', 'confirmed', 'ambiguous', 'contradictory', 'rejected'
);

-- ── 2. Durable extraction job ───────────────────────────────────────────────
CREATE TABLE "structured_extraction_jobs" (
  "id"                    UUID NOT NULL,
  "tenant_id"             UUID NOT NULL,
  "source_result_id"      UUID NOT NULL,
  "attachment_id"         UUID NOT NULL,
  "actor_user_id"         UUID NOT NULL,
  "correlation_id"        UUID NOT NULL,
  "source_content_sha256" CHAR(64) NOT NULL,
  "schema_id"             VARCHAR(64) NOT NULL,
  "schema_version"        INTEGER NOT NULL,
  "schema_digest"         CHAR(64) NOT NULL,
  "extractor_id"          VARCHAR(64) NOT NULL,
  "extractor_version"     VARCHAR(64) NOT NULL,
  "configuration_hash"    CHAR(64) NOT NULL,
  "request_hash"          CHAR(64) NOT NULL,
  "idempotency_key"       VARCHAR(128) NOT NULL,
  "status"                "document_processing_status" NOT NULL DEFAULT 'pending',
  "deadline_at"           TIMESTAMPTZ(6) NOT NULL,
  "attempt_token"         UUID,
  "lease_owner"           VARCHAR(100),
  "lease_expires_at"      TIMESTAMPTZ(6),
  "attempts"              INTEGER NOT NULL DEFAULT 0,
  "max_attempts"          INTEGER NOT NULL DEFAULT 3,
  "next_attempt_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "stop_reason"           VARCHAR(100),
  "last_error_code"       VARCHAR(80),
  "started_at"            TIMESTAMPTZ(6),
  "finished_at"           TIMESTAMPTZ(6),
  "created_at"            TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"            TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "structured_extraction_jobs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "structured_extraction_jobs_attempt_token_key"
  ON "structured_extraction_jobs" ("attempt_token");
CREATE UNIQUE INDEX "uq_structured_extraction_jobs_tenant_id_id"
  ON "structured_extraction_jobs" ("tenant_id", "id");
CREATE UNIQUE INDEX "uq_structured_extraction_jobs_idempotency"
  ON "structured_extraction_jobs" ("tenant_id", "idempotency_key");
CREATE INDEX "idx_structured_extraction_jobs_dispatch"
  ON "structured_extraction_jobs" ("status", "next_attempt_at", "created_at");
CREATE INDEX "idx_structured_extraction_jobs_tenant_status"
  ON "structured_extraction_jobs" ("tenant_id", "status", "created_at");
CREATE INDEX "idx_structured_extraction_jobs_source_schema"
  ON "structured_extraction_jobs" ("tenant_id", "source_result_id", "schema_id", "schema_version");

-- One non-terminal extraction per source result: a second logical request for
-- the same document must replay, wait or run after the first is settled.
CREATE UNIQUE INDEX "uq_structured_extraction_jobs_active_source"
  ON "structured_extraction_jobs" ("tenant_id", "source_result_id")
  WHERE "status" IN ('pending', 'running');

ALTER TABLE "structured_extraction_jobs"
  ADD CONSTRAINT "structured_extraction_jobs_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "structured_extraction_jobs"
  ADD CONSTRAINT "structured_extraction_jobs_tenant_id_source_result_id_fkey"
  FOREIGN KEY ("tenant_id", "source_result_id")
  REFERENCES "document_processing_results"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "structured_extraction_jobs"
  ADD CONSTRAINT "structured_extraction_jobs_tenant_id_attachment_id_fkey"
  FOREIGN KEY ("tenant_id", "attachment_id")
  REFERENCES "attachments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "structured_extraction_jobs"
  ADD CONSTRAINT "structured_extraction_jobs_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "structured_extraction_jobs"
  ADD CONSTRAINT "structured_extraction_jobs_shape_check" CHECK (
    "source_content_sha256" ~ '^[0-9a-f]{64}$'
    AND "schema_digest" ~ '^[0-9a-f]{64}$'
    AND "configuration_hash" ~ '^[0-9a-f]{64}$'
    AND "request_hash" ~ '^[0-9a-f]{64}$'
    AND "schema_id" ~ '^[a-z][a-z0-9-]{1,63}$'
    AND "schema_version" BETWEEN 1 AND 1000
    AND "extractor_id" ~ '^[a-z0-9._-]{1,64}$'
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

-- Admission is physical: only a succeeded document result of the same tenant,
-- attachment and source hash can become an extraction source.
CREATE OR REPLACE FUNCTION "guard_structured_extraction_job_insert"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM document_processing_results r
    JOIN document_processing_jobs j
      ON j.id = r.job_id AND j.tenant_id = r.tenant_id
    WHERE r.id = NEW."source_result_id"
      AND r.tenant_id = NEW."tenant_id"
      AND r.attachment_id = NEW."attachment_id"
      AND r.source_content_sha256 = NEW."source_content_sha256"
      AND j.status = 'succeeded'
  ) THEN
    RAISE EXCEPTION 'Structured extraction requires a succeeded owned document result'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "structured_extraction_jobs_admission_guard"
  BEFORE INSERT ON "structured_extraction_jobs"
  FOR EACH ROW EXECUTE FUNCTION "guard_structured_extraction_job_insert"();

CREATE OR REPLACE FUNCTION "guard_structured_extraction_job"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
    OR NEW."source_result_id" IS DISTINCT FROM OLD."source_result_id"
    OR NEW."attachment_id" IS DISTINCT FROM OLD."attachment_id"
    OR NEW."actor_user_id" IS DISTINCT FROM OLD."actor_user_id"
    OR NEW."correlation_id" IS DISTINCT FROM OLD."correlation_id"
    OR NEW."source_content_sha256" IS DISTINCT FROM OLD."source_content_sha256"
    OR NEW."schema_id" IS DISTINCT FROM OLD."schema_id"
    OR NEW."schema_version" IS DISTINCT FROM OLD."schema_version"
    OR NEW."schema_digest" IS DISTINCT FROM OLD."schema_digest"
    OR NEW."extractor_id" IS DISTINCT FROM OLD."extractor_id"
    OR NEW."extractor_version" IS DISTINCT FROM OLD."extractor_version"
    OR NEW."configuration_hash" IS DISTINCT FROM OLD."configuration_hash"
    OR NEW."request_hash" IS DISTINCT FROM OLD."request_hash"
    OR NEW."idempotency_key" IS DISTINCT FROM OLD."idempotency_key"
    OR NEW."max_attempts" IS DISTINCT FROM OLD."max_attempts"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'Structured extraction identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW."attempts" < OLD."attempts" THEN
    RAISE EXCEPTION 'Structured extraction attempts cannot decrease' USING ERRCODE = '23514';
  END IF;

  IF NEW."status" = OLD."status" THEN
    RETURN NEW;
  END IF;

  IF OLD."status"::text IN ('succeeded', 'failed', 'blocked', 'cancelled', 'revoked') THEN
    RAISE EXCEPTION 'Structured extraction job is terminal' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'pending' THEN
    IF NEW."status" = 'running' THEN
      IF NEW."attempt_token" IS NULL OR OLD."attempt_token" IS NOT NULL
        OR NEW."lease_owner" IS NULL OR NEW."lease_expires_at" IS NULL
        OR NEW."attempts" <> OLD."attempts" + 1 THEN
        RAISE EXCEPTION 'Structured extraction claim requires a fresh token, lease and one attempt'
          USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status"::text IN ('cancelled', 'revoked', 'failed', 'blocked') THEN
      IF NEW."lease_expires_at" IS NOT NULL THEN
        RAISE EXCEPTION 'Unclaimed structured extraction cannot keep a lease' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'Invalid structured extraction transition from pending' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status" = 'pending' THEN
    IF NEW."attempt_token" IS NOT NULL OR NEW."lease_expires_at" IS NOT NULL
      OR NEW."lease_owner" IS NOT NULL THEN
      RAISE EXCEPTION 'Recovered structured extraction must release its lease' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status"::text IN ('succeeded', 'blocked', 'failed', 'cancelled', 'revoked') THEN
    IF NEW."lease_expires_at" IS NOT NULL THEN
      RAISE EXCEPTION 'Settled structured extraction must release its lease' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Invalid structured extraction transition from running' USING ERRCODE = '23514';
END $$;

CREATE TRIGGER "structured_extraction_jobs_guard"
  BEFORE UPDATE ON "structured_extraction_jobs"
  FOR EACH ROW EXECUTE FUNCTION "guard_structured_extraction_job"();

-- ── 3. Immutable, versioned result ──────────────────────────────────────────
CREATE TABLE "structured_extraction_results" (
  "id"                    UUID NOT NULL,
  "tenant_id"             UUID NOT NULL,
  "job_id"                UUID NOT NULL,
  "source_result_id"      UUID NOT NULL,
  "attachment_id"         UUID NOT NULL,
  "source_content_sha256" CHAR(64) NOT NULL,
  "schema_id"             VARCHAR(64) NOT NULL,
  "schema_version"        INTEGER NOT NULL,
  "schema_digest"         CHAR(64) NOT NULL,
  "extractor_id"          VARCHAR(64) NOT NULL,
  "extractor_version"     VARCHAR(64) NOT NULL,
  "classification"        VARCHAR(40) NOT NULL,
  "status"                "structured_extraction_result_status" NOT NULL,
  "field_count"           INTEGER NOT NULL,
  "review_required_count" INTEGER NOT NULL,
  "warnings"              JSONB NOT NULL DEFAULT '[]',
  "result_hash"           CHAR(64) NOT NULL,
  "created_at"            TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "structured_extraction_results_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "structured_extraction_results_job_id_key"
  ON "structured_extraction_results" ("job_id");
CREATE UNIQUE INDEX "uq_structured_extraction_results_tenant_id_id"
  ON "structured_extraction_results" ("tenant_id", "id");
CREATE UNIQUE INDEX "uq_structured_extraction_results_tenant_job"
  ON "structured_extraction_results" ("tenant_id", "job_id");
CREATE INDEX "idx_structured_extraction_results_tenant_source"
  ON "structured_extraction_results" ("tenant_id", "source_result_id");

ALTER TABLE "structured_extraction_results"
  ADD CONSTRAINT "structured_extraction_results_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "structured_extraction_results"
  ADD CONSTRAINT "structured_extraction_results_tenant_id_job_id_fkey"
  FOREIGN KEY ("tenant_id", "job_id")
  REFERENCES "structured_extraction_jobs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "structured_extraction_results"
  ADD CONSTRAINT "structured_extraction_results_tenant_id_source_result_id_fkey"
  FOREIGN KEY ("tenant_id", "source_result_id")
  REFERENCES "document_processing_results"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "structured_extraction_results"
  ADD CONSTRAINT "structured_extraction_results_tenant_id_attachment_id_fkey"
  FOREIGN KEY ("tenant_id", "attachment_id")
  REFERENCES "attachments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "structured_extraction_results"
  ADD CONSTRAINT "structured_extraction_results_shape_check" CHECK (
    "source_content_sha256" ~ '^[0-9a-f]{64}$'
    AND "schema_digest" ~ '^[0-9a-f]{64}$'
    AND "result_hash" ~ '^[0-9a-f]{64}$'
    AND "schema_version" BETWEEN 1 AND 1000
    AND "classification" ~ '^[a-z][a-z0-9_]{1,39}$'
    AND "field_count" BETWEEN 0 AND 64
    AND "review_required_count" BETWEEN 0 AND "field_count"
    AND jsonb_typeof("warnings") = 'array'
  );

-- The result pins exactly the job's source, schema version/digest and extractor.
CREATE OR REPLACE FUNCTION "guard_structured_extraction_result"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Structured extraction result is immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM structured_extraction_jobs j
    WHERE j.id = NEW."job_id"
      AND j.tenant_id = NEW."tenant_id"
      AND j.source_result_id = NEW."source_result_id"
      AND j.attachment_id = NEW."attachment_id"
      AND j.source_content_sha256 = NEW."source_content_sha256"
      AND j.schema_id = NEW."schema_id"
      AND j.schema_version = NEW."schema_version"
      AND j.schema_digest = NEW."schema_digest"
      AND j.extractor_id = NEW."extractor_id"
      AND j.extractor_version = NEW."extractor_version"
  ) THEN
    RAISE EXCEPTION 'Structured extraction result must pin its job identity'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "structured_extraction_results_guard"
  BEFORE INSERT OR UPDATE ON "structured_extraction_results"
  FOR EACH ROW EXECUTE FUNCTION "guard_structured_extraction_result"();

-- ── 4. Schema-declared fields ───────────────────────────────────────────────
CREATE TABLE "structured_extraction_fields" (
  "id"                  UUID NOT NULL,
  "tenant_id"           UUID NOT NULL,
  "result_id"           UUID NOT NULL,
  "field_name"          VARCHAR(64) NOT NULL,
  "field_type"          VARCHAR(20) NOT NULL,
  "state"               "structured_field_state" NOT NULL,
  "value"               JSONB,
  "normalized_value"    JSONB,
  "provenance"          JSONB NOT NULL DEFAULT '{}',
  "sensitive"           BOOLEAN NOT NULL DEFAULT false,
  "review_required"     BOOLEAN NOT NULL,
  "review_reason"       VARCHAR(80),
  "warnings"            JSONB NOT NULL DEFAULT '[]',
  "decided_by_user_id"  UUID,
  "decided_at"          TIMESTAMPTZ(6),
  "decision_reason"     VARCHAR(200),
  "decision_value"      JSONB,
  "decision_normalized_value" JSONB,
  "created_at"          TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "structured_extraction_fields_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_structured_extraction_fields_result_name"
  ON "structured_extraction_fields" ("result_id", "field_name");
CREATE UNIQUE INDEX "uq_structured_extraction_fields_tenant_id_id"
  ON "structured_extraction_fields" ("tenant_id", "id");
CREATE INDEX "idx_structured_extraction_fields_tenant_result"
  ON "structured_extraction_fields" ("tenant_id", "result_id");

ALTER TABLE "structured_extraction_fields"
  ADD CONSTRAINT "structured_extraction_fields_tenant_id_result_id_fkey"
  FOREIGN KEY ("tenant_id", "result_id")
  REFERENCES "structured_extraction_results"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "structured_extraction_fields"
  ADD CONSTRAINT "structured_extraction_fields_decided_by_user_id_fkey"
  FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "structured_extraction_fields"
  ADD CONSTRAINT "structured_extraction_fields_shape_check" CHECK (
    "field_name" ~ '^[a-z][a-zA-Z0-9]{0,63}$'
    AND "field_type" IN ('string', 'integer', 'number', 'boolean', 'date', 'money', 'enum')
    AND jsonb_typeof("warnings") = 'array'
    AND jsonb_typeof("provenance") = 'object'
    AND ("value" IS NULL OR jsonb_typeof("value") IN ('string', 'number', 'boolean', 'null'))
    AND ("normalized_value" IS NULL OR jsonb_typeof("normalized_value") IN ('string', 'number', 'boolean', 'null'))
    AND (("state" = 'confirmed') = ("decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL))
    AND ("decision_reason" IS NULL OR char_length("decision_reason") BETWEEN 1 AND 200)
    AND ("decision_value" IS NULL OR jsonb_typeof("decision_value") IN ('string', 'number', 'boolean', 'null'))
    AND ("decision_normalized_value" IS NULL OR jsonb_typeof("decision_normalized_value") IN ('string', 'number', 'boolean', 'null'))
  );

-- Provider data can never rewrite identity, value, evidence or provenance.
-- Only a human decision (state -> confirmed) may touch the decision columns.
CREATE OR REPLACE FUNCTION "guard_structured_extraction_field"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
    OR NEW."result_id" IS DISTINCT FROM OLD."result_id"
    OR NEW."field_name" IS DISTINCT FROM OLD."field_name"
    OR NEW."field_type" IS DISTINCT FROM OLD."field_type"
    OR NEW."value" IS DISTINCT FROM OLD."value"
    OR NEW."normalized_value" IS DISTINCT FROM OLD."normalized_value"
    OR NEW."provenance" IS DISTINCT FROM OLD."provenance"
    OR NEW."sensitive" IS DISTINCT FROM OLD."sensitive"
    OR NEW."review_required" IS DISTINCT FROM OLD."review_required"
    OR NEW."review_reason" IS DISTINCT FROM OLD."review_reason"
    OR NEW."warnings" IS DISTINCT FROM OLD."warnings"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'Structured extraction field content is immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW."state" IS DISTINCT FROM OLD."state" THEN
    IF NOT (NEW."state" = 'confirmed'
      AND OLD."state" IN ('candidate', 'validated', 'ambiguous', 'contradictory')) THEN
      RAISE EXCEPTION 'Invalid structured field transition' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF OLD."state" = 'confirmed' AND (
       NEW."state" <> 'confirmed'
       OR NEW."decided_by_user_id" IS DISTINCT FROM OLD."decided_by_user_id"
       OR NEW."decided_at" IS DISTINCT FROM OLD."decided_at"
       OR NEW."decision_reason" IS DISTINCT FROM OLD."decision_reason"
       OR NEW."decision_value" IS DISTINCT FROM OLD."decision_value"
       OR NEW."decision_normalized_value" IS DISTINCT FROM OLD."decision_normalized_value"
     ) THEN
    RAISE EXCEPTION 'Confirmed structured field cannot be reopened' USING ERRCODE = '23514';
  END IF;
  IF (NEW."decision_value" IS DISTINCT FROM OLD."decision_value"
      OR NEW."decision_normalized_value" IS DISTINCT FROM OLD."decision_normalized_value")
     AND NEW."state" <> 'confirmed' THEN
    RAISE EXCEPTION 'Decision value requires a confirmation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "structured_extraction_fields_guard"
  BEFORE UPDATE ON "structured_extraction_fields"
  FOR EACH ROW EXECUTE FUNCTION "guard_structured_extraction_field"();

-- ── 5. Verified field evidence ─────────────────────────────────────────────
CREATE TABLE "structured_extraction_field_evidence" (
  "id"                    UUID NOT NULL,
  "tenant_id"             UUID NOT NULL,
  "result_id"             UUID NOT NULL,
  "field_id"              UUID NOT NULL,
  "page_id"               UUID NOT NULL,
  "page_number"           INTEGER NOT NULL,
  "source_content_sha256" CHAR(64) NOT NULL,
  "normalized_text_sha256" CHAR(64) NOT NULL,
  "start_offset"          INTEGER NOT NULL,
  "end_offset"            INTEGER NOT NULL,
  "quote_sha256"          CHAR(64) NOT NULL,
  "normalization_version" VARCHAR(40) NOT NULL,
  "created_at"            TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "structured_extraction_field_evidence_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_structured_extraction_evidence_location"
  ON "structured_extraction_field_evidence" ("field_id", "page_id", "start_offset");
CREATE INDEX "idx_structured_extraction_evidence_tenant_result"
  ON "structured_extraction_field_evidence" ("tenant_id", "result_id");
CREATE INDEX "idx_structured_extraction_evidence_tenant_field"
  ON "structured_extraction_field_evidence" ("tenant_id", "field_id");

ALTER TABLE "structured_extraction_field_evidence"
  ADD CONSTRAINT "structured_extraction_field_evidence_tenant_id_result_id_fkey"
  FOREIGN KEY ("tenant_id", "result_id")
  REFERENCES "structured_extraction_results"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "structured_extraction_field_evidence"
  ADD CONSTRAINT "structured_extraction_field_evidence_tenant_id_field_id_fkey"
  FOREIGN KEY ("tenant_id", "field_id")
  REFERENCES "structured_extraction_fields"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "structured_extraction_field_evidence"
  ADD CONSTRAINT "structured_extraction_field_evidence_tenant_id_page_id_fkey"
  FOREIGN KEY ("tenant_id", "page_id")
  REFERENCES "document_processing_pages"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "structured_extraction_field_evidence"
  ADD CONSTRAINT "structured_extraction_field_evidence_shape_check" CHECK (
    "source_content_sha256" ~ '^[0-9a-f]{64}$'
    AND "normalized_text_sha256" ~ '^[0-9a-f]{64}$'
    AND "quote_sha256" ~ '^[0-9a-f]{64}$'
    AND "page_number" BETWEEN 1 AND 30
    AND "start_offset" >= 0
    AND "end_offset" > "start_offset"
    AND "end_offset" - "start_offset" <= 200
    AND "normalization_version" ~ '^[a-z0-9._-]{1,40}$'
  );

-- Evidence is insert-only and must cite a page of the job's own source result.
CREATE OR REPLACE FUNCTION "guard_structured_extraction_evidence"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Structured extraction evidence is immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM document_processing_pages p
    JOIN structured_extraction_results r
      ON r.tenant_id = p.tenant_id AND r.source_result_id = p.result_id
    WHERE p.id = NEW."page_id"
      AND p.tenant_id = NEW."tenant_id"
      AND p.page_number = NEW."page_number"
      AND r.id = NEW."result_id"
      AND r.source_content_sha256 = NEW."source_content_sha256"
      AND p.text_sha256 = NEW."normalized_text_sha256"
  ) THEN
    RAISE EXCEPTION 'Evidence must cite a page of the source result'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "structured_extraction_evidence_guard"
  BEFORE INSERT OR UPDATE ON "structured_extraction_field_evidence"
  FOR EACH ROW EXECUTE FUNCTION "guard_structured_extraction_evidence"();
