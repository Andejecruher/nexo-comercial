-- Phase 2.8F.4 - external effect reconciliation and human approval.
--
-- Additive only. No previous migration is rewritten, no existing row is
-- backfilled, no budget is created, no tenant capability row is inserted, no
-- role or membership receives a permission and no real provider is enabled.
--
-- What this migration adds:
--   1. `provider_reconciliation` and `human_approval` join the closed tenant
--      capability enum. Absence of a row still means disabled.
--   2. Four catalogue permissions: read, request, approve and reconcile. They
--      are never attached to Owner or any platform role.
--   3. `external_effect_reconciliations` is one authorized, evidence-bound
--      decision about ONE existing uncertain `external_effect_bindings` row.
--      The binding keeps its original `uncertain` status: uncertainty is
--      preserved as history and is never converted back to `pending`.
--   4. `external_effect_reconciliation_evidence` is append-only provenance
--      with a digest; it never stores a provider body, header or secret.
--   5. `external_effect_reconciliation_settlements` resolves one uncertain
--      budget reservation exactly once, and only from a decisive
--      reconciliation outcome.
--   6. `external_operation_approvals` is a decision about one concrete external
--      operation, bound to tenant, effect identity, request hash, provider and
--      policy versions, consumed once under the invocation fence.
--   7. The 2.8F.2 usage-reservation trigger is relaxed ONLY for an explicit,
--      physically proven reconciliation: `uncertain -> settled|released`
--      requires a settlement row of a decided reconciliation. The period
--      projection may now decrease `uncertain` (never `consumed`/`overage`).
--
-- The physical guarantees are:
--   * a reconciliation references an uncertain effect of its own tenant;
--   * reconciliation identity is immutable, its lifecycle is one-way;
--   * at most one open reconciliation per binding and at most one decisive
--     reconciliation per binding, so incompatible resolutions cannot coexist;
--   * a decision requires evidence, and `contradictory_evidence` requires two
--     distinct sources;
--   * evidence is append-only and only accepted while the case is pending;
--   * a settlement can only resolve a still-uncertain reservation of the same
--     binding, once, and `confirmed_executed`/`confirmed_not_executed` must
--     match `settled`/`released` respectively;
--   * an approval starts pending, its identity is immutable, separations of
--     duties are enforced when required, and it can be consumed only by the
--     exact binding it approved, before its expiry.
--
-- NOTE: `ALTER TYPE ... ADD VALUE` is used for enum values that are not
-- referenced later in this migration, which keeps it valid on PostgreSQL 12+.
ALTER TYPE "tenant_capability_key" ADD VALUE IF NOT EXISTS 'provider_reconciliation';
ALTER TYPE "tenant_capability_key" ADD VALUE IF NOT EXISTS 'human_approval';

-- Catalogue permissions only. No role, membership or Owner receives them.
DO $$
DECLARE
  entry RECORD;
BEGIN
  FOR entry IN
    SELECT * FROM (VALUES
      ('tenant.tools.external.read', 'Read external effects',
       'Read authorized tenant external effect bindings, their append-only evidence and approval decisions. It never returns another tenant data, a lease, a token or a secret.'),
      ('tenant.tools.external.request', 'Request external operations',
       'Request a human approval for one catalogued external operation, and open a reconciliation case for one uncertain effect of the authorized tenant. It never approves, reconciles or executes anything.'),
      ('tenant.tools.external.approve', 'Approve external operations',
       'Approve, reject or revoke one human approval for one catalogued external operation. It never executes, reconciles or widens a principal authority.'),
      ('tenant.tools.external.reconcile', 'Reconcile uncertain external effects',
       'Record one evidence-bound reconciliation decision for one uncertain external effect of the authorized tenant. It never re-sends, re-executes or compensates an effect.')
    ) AS v(slug, name, description)
  LOOP
    IF EXISTS (
      SELECT 1 FROM "permissions"
      WHERE "slug" = entry.slug
        AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
    ) THEN
      RAISE EXCEPTION 'external effect permission % exists with incompatible scope; inspect before migration', entry.slug;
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

-- ── Closed enums ────────────────────────────────────────────────────────────

CREATE TYPE "external_effect_reconciliation_status" AS ENUM (
  'pending',
  'decided',
  'cancelled'
);

CREATE TYPE "external_effect_reconciliation_outcome" AS ENUM (
  'confirmed_executed',
  'confirmed_not_executed',
  'insufficient_evidence',
  'contradictory_evidence'
);

CREATE TYPE "external_reconciliation_evidence_source" AS ENUM (
  'provider_status_response',
  'provider_receipt',
  'local_checkpoint',
  'operator_attestation',
  'unavailable'
);

CREATE TYPE "external_operation_approval_status" AS ENUM (
  'pending',
  'approved',
  'rejected',
  'expired',
  'revoked',
  'consumed'
);

-- ── Reconciliation cases ────────────────────────────────────────────────────

CREATE TABLE "external_effect_reconciliations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "binding_id" UUID NOT NULL,
    "reconciliation_key" VARCHAR(128) NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "requested_principal_kind" VARCHAR(16) NOT NULL,
    "request_reason" VARCHAR(200) NOT NULL,
    "correlation_id" VARCHAR(128) NOT NULL,
    "provider_policy_version" INTEGER NOT NULL,
    "evidence_policy_version" INTEGER NOT NULL,
    "status" "external_effect_reconciliation_status" NOT NULL DEFAULT 'pending',
    "decided_outcome" "external_effect_reconciliation_outcome",
    "decided_by_user_id" UUID,
    "decision_reason" VARCHAR(200),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "decided_at" TIMESTAMPTZ(6),

    CONSTRAINT "external_effect_reconciliations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_external_effect_reconciliations_principal"
      CHECK ("requested_principal_kind" = 'user'),
    CONSTRAINT "chk_external_effect_reconciliations_key"
      CHECK (length("reconciliation_key") BETWEEN 1 AND 128
             AND "reconciliation_key" ~ '^[A-Za-z0-9._:-]+$'),
    CONSTRAINT "chk_external_effect_reconciliations_reason"
      CHECK (length("request_reason") BETWEEN 1 AND 200),
    CONSTRAINT "chk_external_effect_reconciliations_correlation"
      CHECK (length("correlation_id") BETWEEN 1 AND 128),
    CONSTRAINT "chk_external_effect_reconciliations_versions"
      CHECK ("provider_policy_version" >= 1 AND "evidence_policy_version" >= 1),
    CONSTRAINT "chk_external_effect_reconciliations_state_fields" CHECK (
      ("status" = 'pending'
        AND "decided_outcome" IS NULL
        AND "decided_by_user_id" IS NULL
        AND "decided_at" IS NULL
        AND "decision_reason" IS NULL)
      OR ("status" = 'decided'
        AND "decided_outcome" IS NOT NULL
        AND "decided_by_user_id" IS NOT NULL
        AND "decided_at" IS NOT NULL
        AND "decision_reason" IS NOT NULL)
      OR ("status" = 'cancelled'
        AND "decided_outcome" IS NULL
        AND "decided_by_user_id" IS NULL
        AND "decided_at" IS NOT NULL
        AND "decision_reason" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "uq_external_effect_reconciliations_tenant_id_id"
  ON "external_effect_reconciliations" ("tenant_id", "id");
CREATE UNIQUE INDEX "uq_external_effect_reconciliations_key"
  ON "external_effect_reconciliations" ("tenant_id", "binding_id", "reconciliation_key");
-- One open case per binding: a second concurrent request cannot fork the
-- decision.
CREATE UNIQUE INDEX "uq_external_effect_reconciliations_open"
  ON "external_effect_reconciliations" ("tenant_id", "binding_id")
  WHERE "status" = 'pending';
-- One decisive resolution per binding: incompatible decisive outcomes can
-- never coexist. Historical non-decisive decisions (insufficient or
-- contradictory evidence) are still allowed.
CREATE UNIQUE INDEX "uq_external_effect_reconciliations_decisive"
  ON "external_effect_reconciliations" ("tenant_id", "binding_id")
  WHERE "status" = 'decided'
    AND "decided_outcome" IN ('confirmed_executed', 'confirmed_not_executed');
CREATE INDEX "idx_external_effect_reconciliations_tenant_status"
  ON "external_effect_reconciliations" ("tenant_id", "status", "created_at");
CREATE INDEX "idx_external_effect_reconciliations_binding"
  ON "external_effect_reconciliations" ("tenant_id", "binding_id");

ALTER TABLE "external_effect_reconciliations"
  ADD CONSTRAINT "external_effect_reconciliations_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "external_effect_reconciliations"
  ADD CONSTRAINT "external_effect_reconciliations_binding_fkey"
  FOREIGN KEY ("tenant_id", "binding_id")
  REFERENCES "external_effect_bindings"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "external_effect_reconciliations"
  ADD CONSTRAINT "external_effect_reconciliations_requested_by_fkey"
  FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "external_effect_reconciliations"
  ADD CONSTRAINT "external_effect_reconciliations_decided_by_fkey"
  FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ── Append-only reconciliation evidence ─────────────────────────────────────

CREATE TABLE "external_effect_reconciliation_evidence" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "evidence_key" VARCHAR(64) NOT NULL,
    "source" "external_reconciliation_evidence_source" NOT NULL,
    "reference" VARCHAR(160),
    "payload_digest" CHAR(64),
    "observed_at" TIMESTAMPTZ(6) NOT NULL,
    "actor" VARCHAR(128) NOT NULL,
    "reason" VARCHAR(200),
    "detail" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_effect_reconciliation_evidence_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_external_effect_reconciliation_evidence_key"
      CHECK (length("evidence_key") BETWEEN 1 AND 64
             AND "evidence_key" ~ '^[A-Za-z0-9._:-]+$'),
    CONSTRAINT "chk_external_effect_reconciliation_evidence_digest" CHECK (
      ("source" = 'unavailable'
        AND "payload_digest" IS NULL
        AND "reference" IS NULL)
      OR ("source" <> 'unavailable'
        AND "payload_digest" IS NOT NULL
        AND "payload_digest" ~ '^[0-9a-f]{64}$')
    ),
    CONSTRAINT "chk_external_effect_reconciliation_evidence_detail"
      CHECK (jsonb_typeof("detail") = 'object'
             AND octet_length("detail"::text) <= 2048),
    CONSTRAINT "chk_external_effect_reconciliation_evidence_actor"
      CHECK (length("actor") BETWEEN 1 AND 128
             AND "actor" ~ '^[A-Za-z0-9._:@-]+$')
);

CREATE UNIQUE INDEX "uq_external_effect_reconciliation_evidence_key"
  ON "external_effect_reconciliation_evidence" ("tenant_id", "reconciliation_id", "evidence_key");
CREATE INDEX "idx_external_effect_reconciliation_evidence_tenant"
  ON "external_effect_reconciliation_evidence" ("tenant_id", "reconciliation_id", "created_at");

ALTER TABLE "external_effect_reconciliation_evidence"
  ADD CONSTRAINT "external_effect_reconciliation_evidence_reconciliation_fkey"
  FOREIGN KEY ("tenant_id", "reconciliation_id")
  REFERENCES "external_effect_reconciliations"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ── Exact budget resolution ─────────────────────────────────────────────────

CREATE TABLE "external_effect_reconciliation_settlements" (
    "tenant_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "reservation_id" UUID NOT NULL,
    "outcome" VARCHAR(16) NOT NULL,
    "confirmed_quantity" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_effect_reconciliation_settlements_pkey"
      PRIMARY KEY ("reconciliation_id", "reservation_id"),
    CONSTRAINT "chk_external_effect_reconciliation_settlements_outcome"
      CHECK ("outcome" IN ('settled', 'released')),
    CONSTRAINT "chk_external_effect_reconciliation_settlements_quantity" CHECK (
      ("outcome" = 'settled'
        AND "confirmed_quantity" IS NOT NULL
        AND "confirmed_quantity" >= 0)
      OR ("outcome" = 'released' AND "confirmed_quantity" IS NULL)
    )
);

-- A reservation is resolved physically once, ever.
CREATE UNIQUE INDEX "uq_external_effect_reconciliation_settlement_reservation"
  ON "external_effect_reconciliation_settlements" ("tenant_id", "reservation_id");
CREATE INDEX "idx_external_effect_reconciliation_settlements_tenant"
  ON "external_effect_reconciliation_settlements" ("tenant_id", "reconciliation_id");

ALTER TABLE "external_effect_reconciliation_settlements"
  ADD CONSTRAINT "external_effect_reconciliation_settlements_reconciliation_fkey"
  FOREIGN KEY ("tenant_id", "reconciliation_id")
  REFERENCES "external_effect_reconciliations"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "external_effect_reconciliation_settlements"
  ADD CONSTRAINT "external_effect_reconciliation_settlements_reservation_fkey"
  FOREIGN KEY ("tenant_id", "reservation_id")
  REFERENCES "usage_reservations"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ── Human approvals ─────────────────────────────────────────────────────────

CREATE TABLE "external_operation_approvals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "request_key" VARCHAR(128) NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "requested_principal_kind" VARCHAR(16) NOT NULL,
    "execution_principal_kind" VARCHAR(16) NOT NULL,
    "execution_principal_id" VARCHAR(128) NOT NULL,
    "provider_id" VARCHAR(64) NOT NULL,
    "operation" VARCHAR(64) NOT NULL,
    "effect_kind" "external_effect_kind" NOT NULL,
    "effect_id" UUID NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "input_digest" CHAR(64) NOT NULL,
    "provider_policy_version" INTEGER NOT NULL,
    "approval_policy_version" INTEGER NOT NULL,
    "separation_required" BOOLEAN NOT NULL DEFAULT TRUE,
    "status" "external_operation_approval_status" NOT NULL DEFAULT 'pending',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "decision_reason" VARCHAR(200),
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" UUID,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" VARCHAR(200),
    "consumed_at" TIMESTAMPTZ(6),
    "consumed_by_binding_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "external_operation_approvals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_external_operation_approvals_key"
      CHECK (length("request_key") BETWEEN 1 AND 128
             AND "request_key" ~ '^[A-Za-z0-9._:-]+$'),
    CONSTRAINT "chk_external_operation_approvals_principal_kinds" CHECK (
      "requested_principal_kind" = 'user'
      AND "execution_principal_kind" IN ('user', 'service', 'ai', 'system')
    ),
    CONSTRAINT "chk_external_operation_approvals_execution_principal"
      CHECK (length("execution_principal_id") BETWEEN 1 AND 128
             AND "execution_principal_id" ~ '^[A-Za-z0-9._:@-]+$'),
    CONSTRAINT "chk_external_operation_approvals_hashes"
      CHECK ("request_hash" ~ '^[0-9a-f]{64}$'
             AND "input_digest" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "chk_external_operation_approvals_versions"
      CHECK ("provider_policy_version" >= 1 AND "approval_policy_version" >= 1),
    CONSTRAINT "chk_external_operation_approvals_expiry"
      CHECK ("expires_at" > "created_at"),
    CONSTRAINT "chk_external_operation_approvals_state_fields" CHECK (
      ("status" = 'pending'
        AND "decided_by_user_id" IS NULL
        AND "decided_at" IS NULL
        AND "decision_reason" IS NULL
        AND "revoked_by_user_id" IS NULL
        AND "revoked_at" IS NULL
        AND "revoke_reason" IS NULL
        AND "consumed_at" IS NULL
        AND "consumed_by_binding_id" IS NULL)
      OR ("status" = 'approved'
        AND "decided_by_user_id" IS NOT NULL
        AND "decided_at" IS NOT NULL
        AND "decision_reason" IS NOT NULL
        AND "revoked_by_user_id" IS NULL
        AND "revoked_at" IS NULL
        AND "revoke_reason" IS NULL
        AND "consumed_at" IS NULL
        AND "consumed_by_binding_id" IS NULL)
      OR ("status" = 'rejected'
        AND "decided_by_user_id" IS NOT NULL
        AND "decided_at" IS NOT NULL
        AND "decision_reason" IS NOT NULL
        AND "revoked_by_user_id" IS NULL
        AND "revoked_at" IS NULL
        AND "revoke_reason" IS NULL
        AND "consumed_at" IS NULL
        AND "consumed_by_binding_id" IS NULL)
      OR ("status" = 'expired'
        AND "revoked_by_user_id" IS NULL
        AND "revoked_at" IS NULL
        AND "revoke_reason" IS NULL
        AND "consumed_at" IS NULL
        AND "consumed_by_binding_id" IS NULL
        AND (("decided_by_user_id" IS NULL AND "decided_at" IS NULL AND "decision_reason" IS NULL)
          OR ("decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL AND "decision_reason" IS NOT NULL)))
      OR ("status" = 'revoked'
        AND "revoked_by_user_id" IS NOT NULL
        AND "revoked_at" IS NOT NULL
        AND "revoke_reason" IS NOT NULL
        AND "consumed_at" IS NULL
        AND "consumed_by_binding_id" IS NULL)
      OR ("status" = 'consumed'
        AND "decided_by_user_id" IS NOT NULL
        AND "decided_at" IS NOT NULL
        AND "decision_reason" IS NOT NULL
        AND "revoked_by_user_id" IS NULL
        AND "revoked_at" IS NULL
        AND "revoke_reason" IS NULL
        AND "consumed_at" IS NOT NULL
        AND "consumed_by_binding_id" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "uq_external_operation_approvals_tenant_id_id"
  ON "external_operation_approvals" ("tenant_id", "id");
CREATE UNIQUE INDEX "uq_external_operation_approvals_request_key"
  ON "external_operation_approvals" ("tenant_id", "request_key");
-- At most one live approval for the same concrete operation and input: a second
-- request cannot stack authority on the same effect.
CREATE UNIQUE INDEX "uq_external_operation_approvals_live"
  ON "external_operation_approvals"
  ("tenant_id", "effect_kind", "effect_id", "operation", "request_hash")
  WHERE "status" IN ('pending', 'approved');
CREATE INDEX "idx_external_operation_approvals_tenant_status"
  ON "external_operation_approvals" ("tenant_id", "status", "expires_at");
CREATE INDEX "idx_external_operation_approvals_effect"
  ON "external_operation_approvals" ("tenant_id", "effect_kind", "effect_id");

ALTER TABLE "external_operation_approvals"
  ADD CONSTRAINT "external_operation_approvals_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "external_operation_approvals"
  ADD CONSTRAINT "external_operation_approvals_catalog_fkey"
  FOREIGN KEY ("provider_id", "operation")
  REFERENCES "provider_operation_catalog"("provider_id", "operation")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "external_operation_approvals"
  ADD CONSTRAINT "external_operation_approvals_requested_by_fkey"
  FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "external_operation_approvals"
  ADD CONSTRAINT "external_operation_approvals_decided_by_fkey"
  FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "external_operation_approvals"
  ADD CONSTRAINT "external_operation_approvals_revoked_by_fkey"
  FOREIGN KEY ("revoked_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ── Reconciliation integrity ────────────────────────────────────────────────

-- Only an uncertain effect of the same tenant is reconcilable.
CREATE OR REPLACE FUNCTION assert_reconciliation_target()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE b RECORD;
BEGIN
  SELECT id, tenant_id, status INTO b
    FROM external_effect_bindings
    WHERE id = NEW.binding_id AND tenant_id = NEW.tenant_id;
  IF b.id IS NULL THEN
    RAISE EXCEPTION 'reconciliation binding % does not belong to tenant %',
      NEW.binding_id, NEW.tenant_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF b.status <> 'uncertain' THEN
    RAISE EXCEPTION 'only an uncertain external effect can be reconciled (status %)', b.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.binding_id IS DISTINCT FROM OLD.binding_id THEN
    RAISE EXCEPTION 'reconciliation target is immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_effect_reconciliations_target"
  BEFORE INSERT OR UPDATE ON "external_effect_reconciliations"
  FOR EACH ROW EXECUTE FUNCTION assert_reconciliation_target();

CREATE OR REPLACE FUNCTION assert_reconciliation_identity_immutable()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.binding_id IS DISTINCT FROM OLD.binding_id
     OR NEW.reconciliation_key IS DISTINCT FROM OLD.reconciliation_key
     OR NEW.requested_by_user_id IS DISTINCT FROM OLD.requested_by_user_id
     OR NEW.requested_principal_kind IS DISTINCT FROM OLD.requested_principal_kind
     OR NEW.request_reason IS DISTINCT FROM OLD.request_reason
     OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
     OR NEW.provider_policy_version IS DISTINCT FROM OLD.provider_policy_version
     OR NEW.evidence_policy_version IS DISTINCT FROM OLD.evidence_policy_version
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'reconciliation identity is immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_effect_reconciliations_identity"
  BEFORE UPDATE ON "external_effect_reconciliations"
  FOR EACH ROW EXECUTE FUNCTION assert_reconciliation_identity_immutable();

-- One-way lifecycle. A decision requires evidence, and contradictory evidence
-- requires two distinct sources.
CREATE OR REPLACE FUNCTION assert_reconciliation_transition()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE evidence_rows INTEGER;
DECLARE distinct_sources INTEGER;
BEGIN
  IF OLD.status <> 'pending' AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'reconciliation status % is terminal', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'pending' AND NEW.status NOT IN ('pending', 'decided', 'cancelled') THEN
    RAISE EXCEPTION 'invalid reconciliation transition % -> %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.status = 'decided' AND OLD.status = 'pending' THEN
    SELECT count(*), count(DISTINCT source) INTO evidence_rows, distinct_sources
      FROM external_effect_reconciliation_evidence
      WHERE tenant_id = NEW.tenant_id AND reconciliation_id = NEW.id;
    IF evidence_rows < 1 THEN
      RAISE EXCEPTION 'a reconciliation decision requires evidence'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.decided_outcome = 'contradictory_evidence' AND distinct_sources < 2 THEN
      RAISE EXCEPTION 'contradictory evidence requires at least two distinct sources'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_effect_reconciliations_transition"
  BEFORE UPDATE ON "external_effect_reconciliations"
  FOR EACH ROW EXECUTE FUNCTION assert_reconciliation_transition();

-- Evidence belongs to a pending case of the same tenant.
CREATE OR REPLACE FUNCTION assert_reconciliation_evidence_scope()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE r RECORD;
BEGIN
  SELECT id, tenant_id, status INTO r
    FROM external_effect_reconciliations
    WHERE id = NEW.reconciliation_id AND tenant_id = NEW.tenant_id;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'reconciliation % does not belong to tenant %',
      NEW.reconciliation_id, NEW.tenant_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION 'evidence can only be attached to a pending reconciliation'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_effect_reconciliation_evidence_scope"
  BEFORE INSERT ON "external_effect_reconciliation_evidence"
  FOR EACH ROW EXECUTE FUNCTION assert_reconciliation_evidence_scope();

CREATE OR REPLACE FUNCTION reject_reconciliation_evidence_mutation()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'reconciliation evidence is append-only'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "trg_external_effect_reconciliation_evidence_append_only"
  BEFORE UPDATE OR DELETE ON "external_effect_reconciliation_evidence"
  FOR EACH ROW EXECUTE FUNCTION reject_reconciliation_evidence_mutation();

-- A settlement must match its reconciliation outcome and resolve an
-- uncertain reservation that authorized the same binding.
CREATE OR REPLACE FUNCTION assert_reconciliation_settlement_scope()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE r RECORD;
DECLARE res RECORD;
DECLARE linked INTEGER;
BEGIN
  SELECT id, tenant_id, binding_id, status, decided_outcome INTO r
    FROM external_effect_reconciliations
    WHERE id = NEW.reconciliation_id AND tenant_id = NEW.tenant_id;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'reconciliation % does not belong to tenant %',
      NEW.reconciliation_id, NEW.tenant_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF r.status <> 'decided' THEN
    RAISE EXCEPTION 'a budget settlement requires a decided reconciliation'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (r.decided_outcome = 'confirmed_executed' AND NEW.outcome <> 'settled')
     OR (r.decided_outcome = 'confirmed_not_executed' AND NEW.outcome <> 'released')
     OR r.decided_outcome NOT IN ('confirmed_executed', 'confirmed_not_executed') THEN
    RAISE EXCEPTION 'settlement outcome % does not match reconciliation outcome %',
      NEW.outcome, r.decided_outcome
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT id, tenant_id, status INTO res
    FROM usage_reservations
    WHERE id = NEW.reservation_id AND tenant_id = NEW.tenant_id;
  IF res.id IS NULL THEN
    RAISE EXCEPTION 'reservation % does not belong to tenant %',
      NEW.reservation_id, NEW.tenant_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF res.status <> 'uncertain' THEN
    RAISE EXCEPTION 'only an uncertain reservation can be reconciled (status %)', res.status
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*) INTO linked
    FROM external_effect_budget_bindings b
    WHERE b.tenant_id = NEW.tenant_id
      AND b.binding_id = r.binding_id
      AND b.reservation_id = NEW.reservation_id;
  IF linked < 1 THEN
    RAISE EXCEPTION 'reservation % did not authorize binding %',
      NEW.reservation_id, r.binding_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_effect_reconciliation_settlements_scope"
  BEFORE INSERT ON "external_effect_reconciliation_settlements"
  FOR EACH ROW EXECUTE FUNCTION assert_reconciliation_settlement_scope();

-- At commit, the reservation must actually reflect the settlement. This is a
-- deferred constraint trigger so the decision, settlement rows and reservation
-- updates can be written in one transaction without a partial state surviving.
CREATE OR REPLACE FUNCTION assert_reconciliation_settlement_committed()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE res RECORD;
DECLARE r RECORD;
BEGIN
  SELECT id, status, decided_outcome INTO r
    FROM external_effect_reconciliations
    WHERE id = NEW.reconciliation_id AND tenant_id = NEW.tenant_id;
  SELECT id, status, settled_quantity INTO res
    FROM usage_reservations
    WHERE id = NEW.reservation_id AND tenant_id = NEW.tenant_id;

  IF r.id IS NULL OR r.status <> 'decided' THEN
    RAISE EXCEPTION 'settlement % was not committed under a decided reconciliation',
      NEW.reservation_id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.outcome = 'settled' THEN
    IF res.status <> 'settled' OR res.settled_quantity IS DISTINCT FROM NEW.confirmed_quantity THEN
      RAISE EXCEPTION 'reservation % does not reflect its settlement', NEW.reservation_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF res.status <> 'released' THEN
    RAISE EXCEPTION 'reservation % does not reflect its release', NEW.reservation_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER "trg_external_effect_reconciliation_settlements_committed"
  AFTER INSERT ON "external_effect_reconciliation_settlements"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_reconciliation_settlement_committed();

CREATE OR REPLACE FUNCTION reject_reconciliation_settlement_mutation()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'reconciliation settlements are append-only'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "trg_external_effect_reconciliation_settlements_append_only"
  BEFORE UPDATE OR DELETE ON "external_effect_reconciliation_settlements"
  FOR EACH ROW EXECUTE FUNCTION reject_reconciliation_settlement_mutation();

-- ── Approval integrity ──────────────────────────────────────────────────────

-- Durable link from a dispatched binding to the exact approved operation
-- input. Nullable so every existing 2.8F.3 binding keeps its behavior.
ALTER TABLE "external_effect_bindings"
  ADD COLUMN "approval_request_hash" CHAR(64),
  ADD COLUMN "approval_input_digest" CHAR(64);

ALTER TABLE "external_effect_bindings"
  ADD CONSTRAINT "chk_external_effect_bindings_approval_digests" CHECK (
    ("approval_request_hash" IS NULL AND "approval_input_digest" IS NULL)
    OR ("approval_request_hash" ~ '^[0-9a-f]{64}$'
      AND "approval_input_digest" ~ '^[0-9a-f]{64}$')
  );

-- The approved effect must belong to the tenant (same closed per-kind lookup
-- used by 2.8F.3 bindings).
CREATE TRIGGER "trg_external_operation_approvals_owner"
  BEFORE INSERT OR UPDATE OF "tenant_id", "effect_kind", "effect_id"
  ON "external_operation_approvals"
  FOR EACH ROW EXECUTE FUNCTION assert_external_effect_owner();

CREATE OR REPLACE FUNCTION assert_approval_insert_scope()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.status <> 'pending' THEN
    RAISE EXCEPTION 'an approval request always starts pending'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_operation_approvals_insert_scope"
  BEFORE INSERT ON "external_operation_approvals"
  FOR EACH ROW EXECUTE FUNCTION assert_approval_insert_scope();

CREATE OR REPLACE FUNCTION assert_approval_identity_immutable()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.request_key IS DISTINCT FROM OLD.request_key
     OR NEW.requested_by_user_id IS DISTINCT FROM OLD.requested_by_user_id
     OR NEW.requested_principal_kind IS DISTINCT FROM OLD.requested_principal_kind
     OR NEW.execution_principal_kind IS DISTINCT FROM OLD.execution_principal_kind
     OR NEW.execution_principal_id IS DISTINCT FROM OLD.execution_principal_id
     OR NEW.provider_id IS DISTINCT FROM OLD.provider_id
     OR NEW.operation IS DISTINCT FROM OLD.operation
     OR NEW.effect_kind IS DISTINCT FROM OLD.effect_kind
     OR NEW.effect_id IS DISTINCT FROM OLD.effect_id
     OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
     OR NEW.input_digest IS DISTINCT FROM OLD.input_digest
     OR NEW.provider_policy_version IS DISTINCT FROM OLD.provider_policy_version
     OR NEW.approval_policy_version IS DISTINCT FROM OLD.approval_policy_version
     OR NEW.separation_required IS DISTINCT FROM OLD.separation_required
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'approval identity is immutable; request a new approval'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_operation_approvals_identity"
  BEFORE UPDATE ON "external_operation_approvals"
  FOR EACH ROW EXECUTE FUNCTION assert_approval_identity_immutable();

CREATE OR REPLACE FUNCTION assert_approval_transition()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE b RECORD;
BEGIN
  IF OLD.status IN ('rejected', 'consumed', 'revoked', 'expired')
     AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'approval status % is terminal', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status = 'pending' AND NEW.status NOT IN ('approved', 'rejected', 'expired', 'revoked') THEN
    RAISE EXCEPTION 'invalid approval transition % -> %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'approved' AND NEW.status NOT IN ('consumed', 'expired', 'revoked') THEN
    RAISE EXCEPTION 'invalid approval transition % -> %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.status IN ('approved', 'rejected') AND OLD.status = 'pending' THEN
    IF NEW.expires_at <= clock_timestamp() THEN
      RAISE EXCEPTION 'an expired approval cannot be decided'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.separation_required AND NEW.decided_by_user_id = NEW.requested_by_user_id THEN
      RAISE EXCEPTION 'self-approval is forbidden by the operation approval policy'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.status = 'consumed' AND OLD.status = 'approved' THEN
    IF NEW.expires_at <= clock_timestamp() THEN
      RAISE EXCEPTION 'an expired approval cannot be consumed'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT id, tenant_id, effect_kind, effect_id, provider_id, operation,
           approval_request_hash, approval_input_digest, status
      INTO b
      FROM external_effect_bindings
      WHERE id = NEW.consumed_by_binding_id AND tenant_id = NEW.tenant_id;
    IF b.id IS NULL THEN
      RAISE EXCEPTION 'consuming binding % does not belong to tenant %',
        NEW.consumed_by_binding_id, NEW.tenant_id
        USING ERRCODE = 'check_violation';
    END IF;
    IF b.status <> 'authorized' THEN
      RAISE EXCEPTION 'an approval is consumed before dispatch, binding status is %', b.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF b.effect_kind IS DISTINCT FROM NEW.effect_kind
       OR b.effect_id IS DISTINCT FROM NEW.effect_id
       OR b.provider_id IS DISTINCT FROM NEW.provider_id
       OR b.operation IS DISTINCT FROM NEW.operation
       OR b.approval_request_hash IS DISTINCT FROM NEW.request_hash
       OR b.approval_input_digest IS DISTINCT FROM NEW.input_digest THEN
      RAISE EXCEPTION 'approval does not match the consuming effect binding'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_operation_approvals_transition"
  BEFORE UPDATE ON "external_operation_approvals"
  FOR EACH ROW EXECUTE FUNCTION assert_approval_transition();

-- ── Usage reservation reconciliation path (relaxes 2.8F.2) ──────────────────

-- Phase 2.8F.2 made every terminal reservation status final. Phase 2.8F.4
-- permits exactly one transition: an uncertain reservation may become settled
-- or released, and only when a committed reconciliation settlement of the same
-- tenant proves it.
CREATE OR REPLACE FUNCTION prevent_usage_reservation_identity_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE settlement RECORD;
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

  IF OLD."status" = 'uncertain' AND NEW."status" IN ('settled', 'released') THEN
    SELECT s."outcome" INTO settlement
      FROM "external_effect_reconciliation_settlements" s
      JOIN "external_effect_reconciliations" r
        ON r."tenant_id" = s."tenant_id" AND r."id" = s."reconciliation_id"
      WHERE s."tenant_id" = NEW."tenant_id"
        AND s."reservation_id" = NEW."id"
        AND r."status" = 'decided'
        AND s."outcome" = NEW."status"::text;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an uncertain reservation is only resolved by an authorized reconciliation'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" <> 'reserved' AND NEW."status" <> OLD."status" THEN
    RAISE EXCEPTION 'terminal usage reservation status cannot change without reconciliation';
  END IF;
  IF OLD."status" = 'reserved' AND NEW."status" NOT IN ('reserved', 'settled', 'released', 'uncertain') THEN
    RAISE EXCEPTION 'invalid usage reservation transition';
  END IF;
  RETURN NEW;
END;
$$;

-- The period projection may now decrease `uncertain` when a reconciliation
-- resolves it. Consumed and overage remain monotonic, and revision still moves
-- by exactly one step.
CREATE OR REPLACE FUNCTION enforce_resource_budget_period_projection() RETURNS trigger
LANGUAGE plpgsql AS $$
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
     OR NEW."overage_amount" < OLD."overage_amount" THEN
    RAISE EXCEPTION 'resource budget projection counters cannot decrease';
  END IF;
  IF NEW."revision" <> OLD."revision" + 1 THEN
    RAISE EXCEPTION 'resource budget projection revision must increase by exactly one';
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE "resource_budget_periods"
  ADD CONSTRAINT "chk_resource_budget_periods_non_negative"
  CHECK ("reserved_amount" >= 0 AND "consumed_amount" >= 0
         AND "uncertain_amount" >= 0 AND "overage_amount" >= 0);

-- A dispatch whose intent snapshot declares that the operation requires human
-- approval can only become `in_flight` with an already-consumed approval of the
-- same binding. Legacy 2.8F.3 bindings do not carry the flag in their snapshot
-- and keep their original behavior; the flag is written by the 2.8F.4 gateway
-- from the closed catalogue definition.
CREATE OR REPLACE FUNCTION assert_binding_requires_consumed_approval()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE approved INTEGER;
BEGIN
  IF NEW.status = 'in_flight'
     AND NEW.intent_snapshot->>'requiresHumanApproval' = 'true' THEN
    SELECT count(*) INTO approved
      FROM external_operation_approvals a
      WHERE a.tenant_id = NEW.tenant_id
        AND a.consumed_by_binding_id = NEW.id
        AND a.status = 'consumed';
    IF approved <> 1 THEN
      RAISE EXCEPTION 'external effect binding % requires one consumed human approval', NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_external_effect_bindings_approval"
  BEFORE UPDATE OF "status" ON "external_effect_bindings"
  FOR EACH ROW EXECUTE FUNCTION assert_binding_requires_consumed_approval();
