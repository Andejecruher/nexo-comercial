-- Phase 2.6F: durable campaign execution authorization and outbox intents.
--
-- Additive only. No tenant is enabled, no campaign is executed, no provider is
-- called and no capability/permission is granted by this migration.
--
-- Invariants:
--   * A campaign execution belongs to exactly one tenant and one campaign, and
--     the campaign belongs to the same tenant. One execution per campaign.
--   * The execution owner, campaign, actor, line, template and idempotency key
--     are immutable; an execution is never reassigned to another actor.
--   * A campaign recipient intent belongs to the execution of its own campaign.
--   * A campaign-origin outbox event points to a recipient of the same tenant
--     and the campaign's line. One outbox intent per recipient.
--   * A campaign exclusion is tenant-scoped; there is no global phone identity.
--   * Materialized provider media ids are bound to one line and never reused
--     across tenants or lines.
--
-- No backfill runs: existing private campaigns stay unauthorized.

-- ── 1. Execution authorization ──────────────────────────────────────────────
CREATE TYPE "campaign_execution_status" AS ENUM ('authorized', 'preparing', 'prepared', 'revoked');

CREATE TABLE "campaign_executions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "campaign_id" UUID NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "communication_line_id" UUID NOT NULL,
  "template_id" VARCHAR(100) NOT NULL,
  "correlation_id" VARCHAR(255) NOT NULL,
  "idempotency_key" VARCHAR(255) NOT NULL,
  "status" "campaign_execution_status" NOT NULL DEFAULT 'authorized',
  "authorized_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "prepared_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  "revoke_reason" VARCHAR(80),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "campaign_executions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "campaign_executions_tenant_id_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "campaign_executions_campaign_id_fkey" FOREIGN KEY ("campaign_id")
    REFERENCES "campaigns"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "campaign_executions_actor_user_id_fkey" FOREIGN KEY ("actor_user_id")
    REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "campaign_executions_communication_line_id_fkey" FOREIGN KEY ("communication_line_id")
    REFERENCES "communication_lines"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "campaign_executions_revocation_consistent" CHECK (
    ("status" = 'revoked') = ("revoked_at" IS NOT NULL)
  ),
  CONSTRAINT "campaign_executions_prepared_consistent" CHECK (
    "status" <> 'prepared' OR "prepared_at" IS NOT NULL
  )
);

CREATE UNIQUE INDEX "uq_campaign_executions_tenant_campaign"
  ON "campaign_executions"("tenant_id", "campaign_id");
CREATE UNIQUE INDEX "uq_campaign_executions_tenant_id_id"
  ON "campaign_executions"("tenant_id", "id");
CREATE UNIQUE INDEX "uq_campaign_executions_tenant_idempotency"
  ON "campaign_executions"("tenant_id", "idempotency_key");
CREATE INDEX "campaign_executions_tenant_id_status_idx"
  ON "campaign_executions"("tenant_id", "status");
CREATE INDEX "campaign_executions_campaign_id_idx"
  ON "campaign_executions"("campaign_id");

ALTER TABLE "campaign_executions"
  ADD CONSTRAINT "campaign_executions_tenant_campaign_fkey"
  FOREIGN KEY ("tenant_id", "campaign_id")
  REFERENCES "campaigns"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
ALTER TABLE "campaign_executions"
  ADD CONSTRAINT "campaign_executions_tenant_line_fkey"
  FOREIGN KEY ("tenant_id", "communication_line_id")
  REFERENCES "communication_lines"("communication_line_tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

-- ── 2. Recipient intent ownership ───────────────────────────────────────────
ALTER TABLE "campaign_recipients" ADD COLUMN "execution_id" UUID;
ALTER TABLE "campaign_recipients" ADD COLUMN "authorized_at" TIMESTAMPTZ(6);
ALTER TABLE "campaign_recipients" ADD COLUMN "eligibility_code" VARCHAR(80);

CREATE INDEX "campaign_recipients_execution_id_idx"
  ON "campaign_recipients"("execution_id");

ALTER TABLE "campaign_recipients"
  ADD CONSTRAINT "campaign_recipients_execution_id_fkey"
  FOREIGN KEY ("execution_id") REFERENCES "campaign_executions"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE OR REPLACE FUNCTION "enforce_campaign_recipient_execution_ownership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  execution_campaign uuid;
BEGIN
  IF NEW.execution_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT campaign_id INTO execution_campaign
    FROM campaign_executions WHERE id = NEW.execution_id;
  IF execution_campaign IS NULL THEN
    RAISE EXCEPTION 'campaign recipient execution does not exist (recipient=%)', NEW.id
      USING ERRCODE = '23514';
  END IF;
  IF execution_campaign <> NEW.campaign_id THEN
    RAISE EXCEPTION 'campaign recipient execution belongs to another campaign (recipient=%)', NEW.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_campaign_recipient_execution_ownership"
  BEFORE INSERT OR UPDATE OF "execution_id", "campaign_id" ON "campaign_recipients"
  FOR EACH ROW EXECUTE FUNCTION "enforce_campaign_recipient_execution_ownership"();

-- ── 3. Outbox campaign origin ───────────────────────────────────────────────
ALTER TABLE "outbox_events" ADD COLUMN "campaign_recipient_id" UUID;

CREATE UNIQUE INDEX "uq_outbox_events_campaign_recipient_id"
  ON "outbox_events"("campaign_recipient_id")
  WHERE "campaign_recipient_id" IS NOT NULL;
CREATE INDEX "outbox_events_campaign_recipient_id_idx"
  ON "outbox_events"("campaign_recipient_id");

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_campaign_recipient_id_fkey"
  FOREIGN KEY ("campaign_recipient_id") REFERENCES "campaign_recipients"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE OR REPLACE FUNCTION "enforce_outbox_campaign_recipient_ownership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  campaign_tenant uuid;
  campaign_line uuid;
BEGIN
  IF NEW.campaign_recipient_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.tenant_id IS NULL THEN
    RAISE EXCEPTION 'campaign outbox event requires a tenant owner (event=%)', NEW.id
      USING ERRCODE = '23514';
  END IF;
  SELECT c.tenant_id, c.line_id INTO campaign_tenant, campaign_line
    FROM campaign_recipients r
    JOIN campaigns c ON c.id = r.campaign_id
   WHERE r.id = NEW.campaign_recipient_id;
  IF campaign_tenant IS NULL THEN
    RAISE EXCEPTION 'campaign outbox recipient is not tenant-owned (event=%)', NEW.id
      USING ERRCODE = '23514';
  END IF;
  IF campaign_tenant <> NEW.tenant_id THEN
    RAISE EXCEPTION 'campaign outbox tenant mismatch (event=%)', NEW.id
      USING ERRCODE = '23514';
  END IF;
  IF NEW.communication_line_id IS DISTINCT FROM campaign_line THEN
    RAISE EXCEPTION 'campaign outbox line mismatch (event=%)', NEW.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_outbox_campaign_recipient_ownership"
  BEFORE INSERT OR UPDATE OF "campaign_recipient_id", "tenant_id", "communication_line_id"
  ON "outbox_events"
  FOR EACH ROW EXECUTE FUNCTION "enforce_outbox_campaign_recipient_ownership"();

-- ── 4. Immutability of execution ownership and outbox origin ────────────────
CREATE OR REPLACE FUNCTION "enforce_campaign_execution_owner_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.campaign_id IS DISTINCT FROM OLD.campaign_id
     OR NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id
     OR NEW.communication_line_id IS DISTINCT FROM OLD.communication_line_id
     OR NEW.template_id IS DISTINCT FROM OLD.template_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key THEN
    RAISE EXCEPTION 'campaign execution ownership is immutable (id=%)', OLD.id
      USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_campaign_execution_owner_immutable"
  BEFORE UPDATE ON "campaign_executions"
  FOR EACH ROW EXECUTE FUNCTION "enforce_campaign_execution_owner_immutable"();

CREATE OR REPLACE FUNCTION "enforce_outbox_campaign_origin_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.campaign_recipient_id IS NOT NULL
     AND NEW.campaign_recipient_id IS DISTINCT FROM OLD.campaign_recipient_id THEN
    RAISE EXCEPTION 'outbox campaign origin is immutable (event=%)', OLD.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_outbox_campaign_origin_immutable"
  BEFORE UPDATE OF "campaign_recipient_id" ON "outbox_events"
  FOR EACH ROW EXECUTE FUNCTION "enforce_outbox_campaign_origin_immutable"();

-- A recipient intent cannot be silently detached from its execution.
CREATE OR REPLACE FUNCTION "enforce_campaign_recipient_execution_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.execution_id IS NOT NULL AND NEW.execution_id IS DISTINCT FROM OLD.execution_id THEN
    RAISE EXCEPTION 'campaign recipient execution is immutable (recipient=%)', OLD.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_campaign_recipient_execution_immutable"
  BEFORE UPDATE OF "execution_id" ON "campaign_recipients"
  FOR EACH ROW EXECUTE FUNCTION "enforce_campaign_recipient_execution_immutable"();

-- ── 5. Tenant-scoped exclusions ─────────────────────────────────────────────
CREATE TABLE "campaign_exclusions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "channel" VARCHAR(20) NOT NULL DEFAULT 'whatsapp',
  "recipient_identity" VARCHAR(32) NOT NULL,
  "excluded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "source" VARCHAR(40) NOT NULL,
  "reason" VARCHAR(255),
  "evidence" JSONB NOT NULL DEFAULT '{}',
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "campaign_exclusions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "campaign_exclusions_tenant_id_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "campaign_exclusions_created_by_fkey" FOREIGN KEY ("created_by")
    REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "uq_campaign_exclusions_tenant_channel_identity"
  ON "campaign_exclusions"("tenant_id", "channel", "recipient_identity");
CREATE INDEX "campaign_exclusions_tenant_id_recipient_identity_idx"
  ON "campaign_exclusions"("tenant_id", "recipient_identity");

-- ── 6. Private media materialization metadata ───────────────────────────────
ALTER TABLE "campaign_attachments" ADD COLUMN "provider_media_id" VARCHAR(255);
ALTER TABLE "campaign_attachments" ADD COLUMN "provider_media_line_id" UUID;
ALTER TABLE "campaign_attachments" ADD COLUMN "provider_media_at" TIMESTAMPTZ(6);

ALTER TABLE "campaign_attachments"
  ADD CONSTRAINT "campaign_attachments_provider_media_line_id_fkey"
  FOREIGN KEY ("provider_media_line_id") REFERENCES "communication_lines"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
ALTER TABLE "campaign_attachments"
  ADD CONSTRAINT "campaign_attachments_provider_media_consistent" CHECK (
    ("provider_media_id" IS NULL) = ("provider_media_line_id" IS NULL)
  );

CREATE OR REPLACE FUNCTION "enforce_campaign_attachment_provider_media_owner"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  line_tenant uuid;
BEGIN
  IF NEW.provider_media_line_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT communication_line_tenant_id INTO line_tenant
    FROM communication_lines WHERE id = NEW.provider_media_line_id;
  IF NEW.tenant_id IS NULL OR line_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'provider media line does not belong to the attachment tenant (attachment=%)', NEW.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_campaign_attachment_provider_media_owner"
  BEFORE INSERT OR UPDATE OF "provider_media_line_id", "tenant_id" ON "campaign_attachments"
  FOR EACH ROW EXECUTE FUNCTION "enforce_campaign_attachment_provider_media_owner"();
