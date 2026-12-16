-- Phase 2.8F.2 - resource budgets, durable usage reservations, append-only
-- usage ledger and quotation work-class fairness.
--
-- Additive only: no previous migration is rewritten, no row is backfilled, no
-- tenant/capability/permission GRANT is created, no budget is initialized for
-- an existing tenant and no provider is enabled.
--
-- Physical ownership (composite, tenant-leading):
--   resource_budget_policies.(tenant_id)            -> tenants.(id)
--   resource_budget_periods.(tenant_id, policy_id)  -> policies.(tenant_id, id)
--   usage_reservations.(tenant_id, period_id)       -> periods.(tenant_id, id)
--   usage_ledger_events.(tenant_id, reservation_id) -> reservations.(tenant_id, id)
--
-- Triggers additionally prove that:
--   * a period's provider/operation/unit match its policy and its policy
--     version never exceeds the policy version;
--   * a reservation belongs to a period of the same provider/operation/unit;
--   * a ledger event cites the reservation's own unit, logical request,
--     attempt, request hash and policy version;
--   * policy identity and reservation identity are immutable;
--   * reservation states follow the closed lifecycle;
--   * ledger rows are append-only and the period projection only grows where
--     it must (consumed/uncertain/overage never decrease).
--
-- Quantities are BIGINT integers. There is no price, currency or billing row.

-- ── 1. Quotation work class ─────────────────────────────────────────────────
-- The cursor is an ordering identity, not a budget: no token bucket, limit or
-- semaphore is added by this class.
ALTER TABLE "tenant_work_scheduler"
  DROP CONSTRAINT "tenant_work_scheduler_work_class_check";
ALTER TABLE "tenant_work_scheduler"
  ADD CONSTRAINT "tenant_work_scheduler_work_class_check"
  CHECK ("work_class" IN ('outbox', 'bulk', 'workflow', 'ai', 'document', 'quotation'));

-- ── 2. Enums ────────────────────────────────────────────────────────────────
CREATE TYPE "resource_budget_unit" AS ENUM (
  'input_tokens', 'output_tokens', 'requests', 'quotation_requests', 'document_pages'
);
CREATE TYPE "resource_budget_period_kind" AS ENUM ('daily', 'monthly');
CREATE TYPE "resource_budget_policy_status" AS ENUM ('active', 'disabled', 'superseded');
CREATE TYPE "usage_reservation_status" AS ENUM ('reserved', 'settled', 'released', 'uncertain');
CREATE TYPE "usage_ledger_event_kind" AS ENUM (
  'reservation_created', 'usage_settled', 'reservation_released',
  'usage_uncertain', 'overage_recorded'
);

-- ── 3. Budget policy ────────────────────────────────────────────────────────
CREATE TABLE "resource_budget_policies" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "provider_id" VARCHAR(64),
  "operation" VARCHAR(64) NOT NULL,
  "unit" "resource_budget_unit" NOT NULL,
  "period_kind" "resource_budget_period_kind" NOT NULL,
  "limit_amount" BIGINT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "effective_from" TIMESTAMPTZ(6) NOT NULL,
  "effective_until" TIMESTAMPTZ(6),
  "status" "resource_budget_policy_status" NOT NULL DEFAULT 'disabled',
  "created_by" VARCHAR(128) NOT NULL,
  "policy_digest" CHAR(64) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "resource_budget_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "resource_budget_policies_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT "resource_budget_policies_limit_check"
    CHECK ("limit_amount" > 0 AND "limit_amount" <= 4611686018427387904),
  CONSTRAINT "resource_budget_policies_version_check" CHECK ("version" >= 1),
  CONSTRAINT "resource_budget_policies_effective_check"
    CHECK ("effective_until" IS NULL OR "effective_until" > "effective_from"),
  CONSTRAINT "resource_budget_policies_operation_check"
    CHECK ("operation" IN (
      'ai.generate', 'ai.tool', 'quotation.request',
      'document.process', 'extraction.structured'
    )),
  CONSTRAINT "resource_budget_policies_provider_check"
    CHECK ("provider_id" IS NULL OR (
      length("provider_id") BETWEEN 1 AND 64
      AND "provider_id" ~ '^[a-z][a-z0-9_]*$'
    )),
  CONSTRAINT "resource_budget_policies_actor_check"
    CHECK (length("created_by") BETWEEN 1 AND 128
           AND "created_by" ~ '^[A-Za-z0-9._:@-]+$'),
  CONSTRAINT "resource_budget_policies_digest_check"
    CHECK ("policy_digest" ~ '^[0-9a-f]{64}$')
);

-- NULLS NOT DISTINCT: a global (provider_id NULL) policy cannot be duplicated.
CREATE UNIQUE INDEX "uq_resource_budget_policies_identity"
  ON "resource_budget_policies" ("tenant_id", "provider_id", "operation", "unit", "version")
  NULLS NOT DISTINCT;
CREATE UNIQUE INDEX "uq_resource_budget_policies_tenant_id_id"
  ON "resource_budget_policies" ("tenant_id", "id");
CREATE INDEX "idx_resource_budget_policies_lookup"
  ON "resource_budget_policies" ("tenant_id", "operation", "unit", "status");

-- ── 4. Budget period (projection) ───────────────────────────────────────────
CREATE TABLE "resource_budget_periods" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "policy_id" UUID NOT NULL,
  "policy_version" INTEGER NOT NULL,
  "provider_id" VARCHAR(64) NOT NULL,
  "operation" VARCHAR(64) NOT NULL,
  "unit" "resource_budget_unit" NOT NULL,
  "period_start" TIMESTAMPTZ(6) NOT NULL,
  "period_end" TIMESTAMPTZ(6) NOT NULL,
  "limit_amount" BIGINT NOT NULL,
  "reserved_amount" BIGINT NOT NULL DEFAULT 0,
  "consumed_amount" BIGINT NOT NULL DEFAULT 0,
  "uncertain_amount" BIGINT NOT NULL DEFAULT 0,
  "overage_amount" BIGINT NOT NULL DEFAULT 0,
  "revision" BIGINT NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "resource_budget_periods_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "resource_budget_periods_policy_fkey"
    FOREIGN KEY ("tenant_id", "policy_id")
    REFERENCES "resource_budget_policies"("tenant_id", "id")
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT "resource_budget_periods_window_check"
    CHECK ("period_end" > "period_start"),
  CONSTRAINT "resource_budget_periods_limit_check"
    CHECK ("limit_amount" > 0 AND "limit_amount" <= 4611686018427387904),
  CONSTRAINT "resource_budget_periods_version_check" CHECK ("policy_version" >= 1),
  CONSTRAINT "resource_budget_periods_counters_check" CHECK (
    "reserved_amount" >= 0 AND "consumed_amount" >= 0
    AND "uncertain_amount" >= 0 AND "overage_amount" >= 0
    AND "uncertain_amount" <= "reserved_amount"
  ),
  CONSTRAINT "resource_budget_periods_revision_check" CHECK ("revision" >= 0),
  CONSTRAINT "resource_budget_periods_provider_check"
    CHECK (length("provider_id") BETWEEN 1 AND 64
           AND "provider_id" ~ '^[a-z][a-z0-9_]*$'),
  CONSTRAINT "resource_budget_periods_operation_check"
    CHECK ("operation" IN (
      'ai.generate', 'ai.tool', 'quotation.request',
      'document.process', 'extraction.structured'
    ))
);

CREATE UNIQUE INDEX "uq_resource_budget_periods_identity"
  ON "resource_budget_periods" ("tenant_id", "provider_id", "operation", "unit", "period_start");
CREATE UNIQUE INDEX "uq_resource_budget_periods_tenant_id_id"
  ON "resource_budget_periods" ("tenant_id", "id");
CREATE INDEX "idx_resource_budget_periods_tenant_start"
  ON "resource_budget_periods" ("tenant_id", "period_start");

-- ── 5. Usage reservation ───────────────────────────────────────────────────
CREATE TABLE "usage_reservations" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "period_id" UUID NOT NULL,
  "provider_id" VARCHAR(64) NOT NULL,
  "operation" VARCHAR(64) NOT NULL,
  "logical_request_id" VARCHAR(128) NOT NULL,
  "attempt_ordinal" INTEGER NOT NULL,
  "unit" "resource_budget_unit" NOT NULL,
  "policy_version" INTEGER NOT NULL,
  "request_hash" CHAR(64) NOT NULL,
  "reserved_quantity" BIGINT NOT NULL,
  "settled_quantity" BIGINT,
  "status" "usage_reservation_status" NOT NULL DEFAULT 'reserved',
  "correlation_id" VARCHAR(128),
  "deadline_at" TIMESTAMPTZ(6) NOT NULL,
  "evidence" JSONB NOT NULL DEFAULT '{}',
  "created_by" VARCHAR(128) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  "settled_at" TIMESTAMPTZ(6),

  CONSTRAINT "usage_reservations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "usage_reservations_period_fkey"
    FOREIGN KEY ("tenant_id", "period_id")
    REFERENCES "resource_budget_periods"("tenant_id", "id")
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT "usage_reservations_quantity_check" CHECK (
    "reserved_quantity" > 0
    AND "reserved_quantity" <= 4611686018427387904
    AND ("settled_quantity" IS NULL OR (
      "settled_quantity" >= 0 AND "settled_quantity" <= 9223372036854775807
    ))
  ),
  CONSTRAINT "usage_reservations_attempt_check"
    CHECK ("attempt_ordinal" >= 1 AND "attempt_ordinal" <= 1000000),
  CONSTRAINT "usage_reservations_policy_version_check" CHECK ("policy_version" >= 1),
  CONSTRAINT "usage_reservations_request_hash_check"
    CHECK ("request_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "usage_reservations_logical_id_check"
    CHECK (length("logical_request_id") BETWEEN 1 AND 128
           AND "logical_request_id" ~ '^[A-Za-z0-9._:-]+$'),
  CONSTRAINT "usage_reservations_actor_check"
    CHECK (length("created_by") BETWEEN 1 AND 128
           AND "created_by" ~ '^[A-Za-z0-9._:@-]+$'),
  CONSTRAINT "usage_reservations_status_check" CHECK (
    ("status" = 'reserved' AND "settled_quantity" IS NULL AND "settled_at" IS NULL)
    OR ("status" = 'settled' AND "settled_quantity" IS NOT NULL AND "settled_at" IS NOT NULL)
    OR ("status" = 'released' AND "settled_quantity" IS NULL AND "settled_at" IS NOT NULL)
    OR ("status" = 'uncertain' AND "settled_quantity" IS NULL AND "settled_at" IS NOT NULL)
  )
);

CREATE UNIQUE INDEX "uq_usage_reservations_identity"
  ON "usage_reservations"
  ("tenant_id", "provider_id", "operation", "logical_request_id", "attempt_ordinal", "unit");
CREATE UNIQUE INDEX "uq_usage_reservations_tenant_id_id"
  ON "usage_reservations" ("tenant_id", "id");
CREATE INDEX "idx_usage_reservations_tenant_status"
  ON "usage_reservations" ("tenant_id", "status");
CREATE INDEX "idx_usage_reservations_period_status"
  ON "usage_reservations" ("period_id", "status");

-- ── 6. Append-only usage ledger ─────────────────────────────────────────────
CREATE TABLE "usage_ledger_events" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "reservation_id" UUID NOT NULL,
  "event_kind" "usage_ledger_event_kind" NOT NULL,
  "unit" "resource_budget_unit" NOT NULL,
  "quantity" BIGINT NOT NULL DEFAULT 0,
  "reserved_delta" BIGINT NOT NULL,
  "consumed_delta" BIGINT NOT NULL,
  "uncertain_delta" BIGINT NOT NULL DEFAULT 0,
  "overage_delta" BIGINT NOT NULL DEFAULT 0,
  "policy_version" INTEGER NOT NULL,
  "logical_request_id" VARCHAR(128) NOT NULL,
  "attempt_ordinal" INTEGER NOT NULL,
  "request_hash" CHAR(64) NOT NULL,
  "actor" VARCHAR(128) NOT NULL,
  "reason" VARCHAR(100),
  "correlation_id" VARCHAR(128),
  "evidence" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "usage_ledger_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "usage_ledger_events_reservation_fkey"
    FOREIGN KEY ("tenant_id", "reservation_id")
    REFERENCES "usage_reservations"("tenant_id", "id")
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT "usage_ledger_events_quantity_check" CHECK (
    "quantity" >= 0 AND "quantity" <= 9223372036854775807
  ),
  CONSTRAINT "usage_ledger_events_delta_shape_check" CHECK (
    ("event_kind" = 'reservation_created'
      AND "reserved_delta" > 0 AND "consumed_delta" = 0
      AND "uncertain_delta" = 0 AND "overage_delta" = 0)
    OR ("event_kind" = 'usage_settled'
      AND "reserved_delta" < 0 AND "consumed_delta" >= 0
      AND "uncertain_delta" <= 0 AND "overage_delta" >= 0)
    OR ("event_kind" = 'reservation_released'
      AND "reserved_delta" < 0 AND "consumed_delta" = 0
      AND "uncertain_delta" <= 0 AND "overage_delta" = 0)
    OR ("event_kind" = 'usage_uncertain'
      AND "reserved_delta" = 0 AND "consumed_delta" = 0
      AND "uncertain_delta" > 0 AND "overage_delta" = 0)
    OR ("event_kind" = 'overage_recorded'
      AND "reserved_delta" = 0 AND "consumed_delta" = 0
      AND "uncertain_delta" = 0 AND "overage_delta" > 0)
  ),
  CONSTRAINT "usage_ledger_events_policy_version_check" CHECK ("policy_version" >= 1),
  CONSTRAINT "usage_ledger_events_request_hash_check"
    CHECK ("request_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "usage_ledger_events_actor_check"
    CHECK (length("actor") BETWEEN 1 AND 128
           AND "actor" ~ '^[A-Za-z0-9._:@-]+$')
);

CREATE UNIQUE INDEX "uq_usage_ledger_events_identity"
  ON "usage_ledger_events" ("tenant_id", "reservation_id", "unit", "event_kind");
CREATE INDEX "idx_usage_ledger_events_tenant_created"
  ON "usage_ledger_events" ("tenant_id", "created_at");

-- ── 7. Identity immutability ────────────────────────────────────────────────
CREATE FUNCTION "prevent_resource_budget_policy_mutation"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenant_id" <> OLD."tenant_id"
     OR NEW."provider_id" IS DISTINCT FROM OLD."provider_id"
     OR NEW."operation" <> OLD."operation"
     OR NEW."unit" <> OLD."unit"
     OR NEW."period_kind" <> OLD."period_kind"
     OR NEW."limit_amount" <> OLD."limit_amount"
     OR NEW."version" <> OLD."version"
     OR NEW."effective_from" <> OLD."effective_from"
     OR NEW."created_by" <> OLD."created_by"
     OR NEW."policy_digest" <> OLD."policy_digest"
     OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'resource budget policy identity is immutable; publish a new version';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
    (OLD."status" = 'disabled' AND NEW."status" IN ('active', 'superseded'))
    OR (OLD."status" = 'active' AND NEW."status" IN ('disabled', 'superseded'))
  ) THEN
    RAISE EXCEPTION 'invalid resource budget policy status transition % -> %',
      OLD."status", NEW."status";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_resource_budget_policies_immutable"
BEFORE UPDATE ON "resource_budget_policies"
FOR EACH ROW EXECUTE FUNCTION "prevent_resource_budget_policy_mutation"();

CREATE FUNCTION "prevent_usage_reservation_identity_mutation"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenant_id" <> OLD."tenant_id"
     OR NEW."period_id" <> OLD."period_id"
     OR NEW."provider_id" <> OLD."provider_id"
     OR NEW."operation" <> OLD."operation"
     OR NEW."logical_request_id" <> OLD."logical_request_id"
     OR NEW."attempt_ordinal" <> OLD."attempt_ordinal"
     OR NEW."unit" <> OLD."unit"
     OR NEW."policy_version" <> OLD."policy_version"
     OR NEW."request_hash" <> OLD."request_hash"
     OR NEW."reserved_quantity" <> OLD."reserved_quantity"
     OR NEW."created_by" <> OLD."created_by"
     OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'usage reservation identity is immutable';
  END IF;
  -- Phase 2.8F.2 has no reconciliation path: an uncertain reservation stays
  -- uncertain. Phase 2.8F.4 may relax this with explicit evidence.
  IF OLD."status" <> 'reserved' AND NEW."status" <> OLD."status" THEN
    RAISE EXCEPTION 'terminal usage reservation status cannot change without reconciliation';
  END IF;
  IF OLD."status" = 'reserved' AND NEW."status" NOT IN ('reserved', 'settled', 'released', 'uncertain') THEN
    RAISE EXCEPTION 'invalid usage reservation transition';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_usage_reservations_immutable"
BEFORE UPDATE ON "usage_reservations"
FOR EACH ROW EXECUTE FUNCTION "prevent_usage_reservation_identity_mutation"();

CREATE FUNCTION "prevent_usage_reservation_delete"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'usage reservations are durable history and cannot be deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_usage_reservations_no_delete"
BEFORE DELETE ON "usage_reservations"
FOR EACH ROW EXECUTE FUNCTION "prevent_usage_reservation_delete"();

-- ── 8. Ownership coherence ─────────────────────────────────────────────────
CREATE FUNCTION "enforce_resource_budget_period_coherence"() RETURNS trigger AS $$
DECLARE
  policy_provider VARCHAR(64);
  policy_operation VARCHAR(64);
  policy_unit "resource_budget_unit";
  policy_version INTEGER;
BEGIN
  SELECT p."provider_id", p."operation", p."unit", p."version"
    INTO policy_provider, policy_operation, policy_unit, policy_version
  FROM "resource_budget_policies" p
  WHERE p."tenant_id" = NEW."tenant_id" AND p."id" = NEW."policy_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'resource budget period cites a policy of another tenant';
  END IF;
  IF policy_operation <> NEW."operation" OR policy_unit <> NEW."unit" THEN
    RAISE EXCEPTION 'resource budget period operation/unit do not match its policy';
  END IF;
  IF policy_provider IS NOT NULL AND policy_provider <> NEW."provider_id" THEN
    RAISE EXCEPTION 'resource budget period provider does not match its policy';
  END IF;
  IF NEW."policy_version" > policy_version THEN
    RAISE EXCEPTION 'resource budget period cites a future policy version';
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW."policy_version" < OLD."policy_version"
    OR NEW."limit_amount" < 0
  ) THEN
    RAISE EXCEPTION 'resource budget period policy version cannot decrease';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_resource_budget_periods_coherence"
BEFORE INSERT OR UPDATE ON "resource_budget_periods"
FOR EACH ROW EXECUTE FUNCTION "enforce_resource_budget_period_coherence"();

CREATE FUNCTION "enforce_resource_budget_period_projection"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenant_id" <> OLD."tenant_id"
     OR NEW."policy_id" <> OLD."policy_id"
     OR NEW."provider_id" <> OLD."provider_id"
     OR NEW."operation" <> OLD."operation"
     OR NEW."unit" <> OLD."unit"
     OR NEW."period_start" <> OLD."period_start"
     OR NEW."period_end" <> OLD."period_end"
     OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'resource budget period identity is immutable';
  END IF;
  IF NEW."consumed_amount" < OLD."consumed_amount"
     OR NEW."uncertain_amount" < OLD."uncertain_amount"
     OR NEW."overage_amount" < OLD."overage_amount" THEN
    RAISE EXCEPTION 'resource budget projection counters cannot decrease';
  END IF;
  IF NEW."revision" <> OLD."revision" + 1 THEN
    RAISE EXCEPTION 'resource budget projection revision must increase by exactly one';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_resource_budget_periods_projection"
BEFORE UPDATE ON "resource_budget_periods"
FOR EACH ROW EXECUTE FUNCTION "enforce_resource_budget_period_projection"();

CREATE FUNCTION "enforce_usage_reservation_coherence"() RETURNS trigger AS $$
DECLARE
  held_period UUID;
  period_provider VARCHAR(64);
  period_operation VARCHAR(64);
  period_unit "resource_budget_unit";
  period_version INTEGER;
BEGIN
  SELECT NEW."period_id", p."provider_id", p."operation", p."unit", p."policy_version"
    INTO held_period, period_provider, period_operation, period_unit, period_version
  FROM "resource_budget_periods" p
  WHERE p."tenant_id" = NEW."tenant_id" AND p."id" = NEW."period_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'usage reservation cites a period of another tenant';
  END IF;
  IF period_provider <> NEW."provider_id"
     OR period_operation <> NEW."operation"
     OR period_unit <> NEW."unit" THEN
    RAISE EXCEPTION 'usage reservation dimension does not match its period';
  END IF;
  IF NEW."policy_version" > period_version THEN
    RAISE EXCEPTION 'usage reservation cites a future policy version';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_usage_reservations_coherence"
BEFORE INSERT ON "usage_reservations"
FOR EACH ROW EXECUTE FUNCTION "enforce_usage_reservation_coherence"();

CREATE FUNCTION "enforce_usage_ledger_coherence"() RETURNS trigger AS $$
DECLARE
  held RECORD;
BEGIN
  SELECT * INTO held
  FROM "usage_reservations" r
  WHERE r."tenant_id" = NEW."tenant_id" AND r."id" = NEW."reservation_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'usage ledger cites a reservation of another tenant';
  END IF;
  IF NEW."unit" <> held."unit"
     OR NEW."logical_request_id" <> held."logical_request_id"
     OR NEW."attempt_ordinal" <> held."attempt_ordinal"
     OR NEW."request_hash" <> held."request_hash"
     OR NEW."policy_version" <> held."policy_version" THEN
    RAISE EXCEPTION 'usage ledger identity does not match its reservation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_usage_ledger_events_coherence"
BEFORE INSERT ON "usage_ledger_events"
FOR EACH ROW EXECUTE FUNCTION "enforce_usage_ledger_coherence"();

-- ── 9. Append-only ledger ───────────────────────────────────────────────────
CREATE FUNCTION "prevent_usage_ledger_mutation"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'usage ledger events are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_usage_ledger_events_append_only"
BEFORE UPDATE OR DELETE ON "usage_ledger_events"
FOR EACH ROW EXECUTE FUNCTION "prevent_usage_ledger_mutation"();

-- ── 10. Permission catalogue (rows only, never a grant) ────────────────────
DO $$
DECLARE
  entry RECORD;
BEGIN
  FOR entry IN
    SELECT * FROM (VALUES
      ('tenant.providers.budgets.read', 'Read resource budgets',
       'Read authorized tenant budget policies, effective periods and available capacity. It never returns another tenant data.'),
      ('tenant.providers.usage.read', 'Read resource usage',
       'Read authorized tenant usage reservations and ledger-derived consumption. It never returns prompts, documents or secrets.'),
      ('tenant.providers.budgets.manage', 'Manage resource budgets',
       'Create and version budget policies for the authorized tenant. It never grants a domain permission or enables a provider.')
    ) AS v(slug, name, description)
  LOOP
    IF EXISTS (
      SELECT 1 FROM "permissions"
      WHERE "slug" = entry.slug
        AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
    ) THEN
      RAISE EXCEPTION 'budget permission % exists with incompatible scope; inspect before migration', entry.slug;
    END IF;

    INSERT INTO "permissions"
      ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
    VALUES
      (gen_random_uuid(), entry.name, entry.slug, 'tenant', entry.description,
       TRUE, TRUE, CURRENT_TIMESTAMP)
    ON CONFLICT ("slug") DO NOTHING;
  END LOOP;
END
$$;
