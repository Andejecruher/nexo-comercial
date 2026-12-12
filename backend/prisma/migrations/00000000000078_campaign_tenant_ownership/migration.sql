-- Campaign tenant ownership and PostgreSQL integrity (Phase 2.6B, additive).
--
-- This is an expand migration. It assigns no ownership: every existing row
-- keeps tenant_id NULL until an explicit, dry-run-first backfill is authorized.
--
-- Invariants added here:
--   * campaigns.tenant_id / campaign_attachments.tenant_id /
--     managed_templates.tenant_id / template_status_events.tenant_id are
--     immutable once set (cannot be cleared or reassigned).
--   * A campaign and its communication line agree on the tenant, and the
--     campaign phone-number snapshot matches the line provider identity.
--   * A historical campaign never references a tenant-owned line, and a
--     tenant-owned campaign never references a historical line.
--   * A campaign recipient's Citizen belongs to the same scope as its
--     campaign; a provider message (wamid) projection agrees too.
--   * A campaign attachment agrees with its line, its claiming campaign and
--     the local managed-template registry.
--   * A managed template owned by a tenant is backed by a line of that tenant
--     and cannot share a WABA with a line of another tenant.
--   * A template status event agrees with the local template registry and
--     never carries a tenant that has no local proof.
--
-- Composite foreign keys are NOT VALID: PostgreSQL still validates every new
-- or updated row, while ambiguous historical rows remain readable until an
-- explicit regularization pass. MATCH SIMPLE skips a composite FK when any
-- referencing column is NULL; the triggers below close that gap.

-- ── 1. Explicit owner columns ────────────────────────────────────────────────
ALTER TABLE "campaigns" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "campaign_attachments" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "managed_templates" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "template_status_events" ADD COLUMN "tenant_id" UUID;

CREATE INDEX "campaigns_tenant_id_idx" ON "campaigns"("tenant_id");
CREATE UNIQUE INDEX "uq_campaigns_tenant_id_id" ON "campaigns"("tenant_id", "id");
CREATE INDEX "campaigns_tenant_id_created_at_id_idx"
  ON "campaigns"("tenant_id", "created_at", "id");
CREATE INDEX "campaigns_tenant_id_status_created_at_idx"
  ON "campaigns"("tenant_id", "status", "created_at");

-- Tenant-scoped intent uniqueness (expand). The global
-- (created_by, idempotency_key) index is intentionally kept until 2.6C adapts
-- every consumer; see CAMPAIGN_DATA_OWNERSHIP.md § idempotency.
CREATE UNIQUE INDEX "uq_campaigns_tenant_creator_idempotency"
  ON "campaigns"("tenant_id", "created_by", "idempotency_key")
  WHERE "tenant_id" IS NOT NULL;

CREATE INDEX "campaign_attachments_tenant_id_idx" ON "campaign_attachments"("tenant_id");
CREATE INDEX "campaign_attachments_tenant_id_line_id_idx"
  ON "campaign_attachments"("tenant_id", "line_id");
CREATE INDEX "campaign_attachments_tenant_id_campaign_id_idx"
  ON "campaign_attachments"("tenant_id", "campaign_id");

CREATE INDEX "managed_templates_tenant_id_waba_id_idx"
  ON "managed_templates"("tenant_id", "waba_id");

CREATE INDEX "template_status_events_tenant_id_waba_id_id_idx"
  ON "template_status_events"("tenant_id", "waba_id", "id");

ALTER TABLE "campaigns"
  ADD CONSTRAINT "campaigns_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "campaign_attachments"
  ADD CONSTRAINT "campaign_attachments_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "managed_templates"
  ADD CONSTRAINT "managed_templates_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "template_status_events"
  ADD CONSTRAINT "template_status_events_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ── 2. Referential links that were missing on campaign_attachments ──────────
-- NOT VALID preserves dangling historical values. New rows are checked.
ALTER TABLE "campaign_attachments"
  ADD CONSTRAINT "campaign_attachments_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
ALTER TABLE "campaign_attachments"
  ADD CONSTRAINT "campaign_attachments_line_id_fkey"
  FOREIGN KEY ("line_id") REFERENCES "communication_lines"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
-- `template_id` has no local FK on purpose: Meta templates can be used before
-- they are represented in managed_templates. Its agreement is checked by the
-- ownership trigger when a local registry row exists.

-- ── 3. Composite ownership foreign keys ─────────────────────────────────────
ALTER TABLE "campaigns"
  ADD CONSTRAINT "campaigns_tenant_line_fkey"
  FOREIGN KEY ("tenant_id", "line_id")
  REFERENCES "communication_lines"("communication_line_tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "campaign_attachments"
  ADD CONSTRAINT "campaign_attachments_tenant_line_fkey"
  FOREIGN KEY ("tenant_id", "line_id")
  REFERENCES "communication_lines"("communication_line_tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
ALTER TABLE "campaign_attachments"
  ADD CONSTRAINT "campaign_attachments_tenant_campaign_fkey"
  FOREIGN KEY ("tenant_id", "campaign_id")
  REFERENCES "campaigns"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

-- ── 4. Owner immutability ────────────────────────────────────────────────────
-- Unlike enforce_tenant_owner_not_nulled (which only blocks clearing), an owner
-- that is already set can never be reassigned to another tenant.
CREATE OR REPLACE FUNCTION "enforce_campaign_owner_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.tenant_id IS NOT NULL THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
      RAISE EXCEPTION 'campaign tenant ownership is immutable (id=%)', OLD.id
        USING ERRCODE = '23514';
    END IF;
    IF NEW.line_id IS DISTINCT FROM OLD.line_id
       OR NEW.phone_number_id IS DISTINCT FROM OLD.phone_number_id THEN
      RAISE EXCEPTION 'campaign line/provider identity is immutable once owned (id=%)', OLD.id
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.tenant_id IS NOT NULL THEN
    -- Assigning an owner (an explicit backfill) cannot swap the line or the
    -- provider snapshot in the same statement.
    IF NEW.line_id IS DISTINCT FROM OLD.line_id
       OR NEW.phone_number_id IS DISTINCT FROM OLD.phone_number_id THEN
      RAISE EXCEPTION 'campaign line cannot change while assigning tenant ownership (id=%)', OLD.id
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "campaigns_tenant_owner_immutable"
  BEFORE UPDATE ON "campaigns"
  FOR EACH ROW EXECUTE FUNCTION "enforce_campaign_owner_immutable"();

CREATE OR REPLACE FUNCTION "enforce_campaign_attachment_owner_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.tenant_id IS NOT NULL THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
      RAISE EXCEPTION 'campaign attachment tenant ownership is immutable (id=%)', OLD.id
        USING ERRCODE = '23514';
    END IF;
    IF NEW.line_id IS DISTINCT FROM OLD.line_id
       OR NEW.template_id IS DISTINCT FROM OLD.template_id THEN
      RAISE EXCEPTION
        'campaign attachment line/template is immutable once owned (id=%)', OLD.id
        USING ERRCODE = '23514';
    END IF;
  END IF;
  IF OLD.campaign_id IS NOT NULL AND NEW.campaign_id IS DISTINCT FROM OLD.campaign_id THEN
    RAISE EXCEPTION 'campaign attachment cannot be transferred between campaigns (id=%)', OLD.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "campaign_attachments_tenant_owner_immutable"
  BEFORE UPDATE ON "campaign_attachments"
  FOR EACH ROW EXECUTE FUNCTION "enforce_campaign_attachment_owner_immutable"();

CREATE OR REPLACE FUNCTION "enforce_managed_template_owner_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.tenant_id IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'managed template tenant ownership is immutable (template_id=%)',
      OLD.template_id USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "managed_templates_tenant_owner_immutable"
  BEFORE UPDATE ON "managed_templates"
  FOR EACH ROW EXECUTE FUNCTION "enforce_managed_template_owner_immutable"();

CREATE OR REPLACE FUNCTION "enforce_template_status_event_owner_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.tenant_id IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'template status event tenant ownership is immutable (id=%)', OLD.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "template_status_events_tenant_owner_immutable"
  BEFORE UPDATE ON "template_status_events"
  FOR EACH ROW EXECUTE FUNCTION "enforce_template_status_event_owner_immutable"();

-- ── 5. Campaign owner agrees with its line and provider snapshot ────────────
CREATE OR REPLACE FUNCTION "enforce_campaign_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  line_tenant uuid;
  line_phone text;
BEGIN
  SELECT communication_line_tenant_id, whatsapp_phone_number_id
    INTO line_tenant, line_phone
    FROM communication_lines WHERE id = NEW.line_id;

  IF NOT FOUND THEN
    IF NEW.tenant_id IS NOT NULL THEN
      RAISE EXCEPTION 'campaign line does not exist (id=%)', NEW.line_id
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.tenant_id IS NULL THEN
    IF line_tenant IS NOT NULL THEN
      RAISE EXCEPTION
        'historical campaign cannot reference a tenant-owned line (line tenant=%)', line_tenant
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF line_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION
        'cross-tenant campaign line (campaign tenant=%, line tenant=%)',
        NEW.tenant_id, line_tenant
        USING ERRCODE = '23514';
    END IF;
    IF line_phone IS NULL THEN
      RAISE EXCEPTION
        'tenant-owned campaign requires a line provider phone number identity (line=%)',
        NEW.line_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF line_phone IS NOT NULL AND NEW.phone_number_id IS DISTINCT FROM line_phone THEN
    RAISE EXCEPTION
      'campaign phone number snapshot does not match its line (campaign=%, line=%)',
      NEW.phone_number_id, line_phone
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "campaigns_owner_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, line_id, phone_number_id ON "campaigns"
  FOR EACH ROW EXECUTE FUNCTION "enforce_campaign_owner_consistent"();

-- ── 6. Recipient scope is derived from the campaign ─────────────────────────
CREATE OR REPLACE FUNCTION "enforce_campaign_recipient_ownership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  campaign_tenant uuid;
  citizen_tenant uuid;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.campaign_id IS NOT DISTINCT FROM OLD.campaign_id
     AND NEW.citizen_id IS NOT DISTINCT FROM OLD.citizen_id THEN
    RETURN NEW;
  END IF;

  SELECT tenant_id INTO campaign_tenant FROM campaigns WHERE id = NEW.campaign_id;
  IF NOT FOUND THEN
    RETURN NEW; -- the campaign FK reports a missing parent
  END IF;

  IF NEW.citizen_id IS NOT NULL THEN
    SELECT citizen_tenant_id INTO citizen_tenant FROM citizens WHERE id = NEW.citizen_id;
    IF FOUND AND citizen_tenant IS DISTINCT FROM campaign_tenant THEN
      RAISE EXCEPTION
        'campaign recipient citizen is outside the campaign scope (campaign tenant=%, citizen tenant=%)',
        campaign_tenant, citizen_tenant
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "campaign_recipients_owner_consistent"
  BEFORE INSERT OR UPDATE OF campaign_id, citizen_id ON "campaign_recipients"
  FOR EACH ROW EXECUTE FUNCTION "enforce_campaign_recipient_ownership"();

-- campaign_recipients.message_id stores the provider wamid (VarChar), not an
-- internal Message UUID. A FK to messages(id) would be wrong. Agreement with a
-- projected Message is checked by external_message_id when such a row exists.
CREATE OR REPLACE FUNCTION "enforce_campaign_recipient_message_ownership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  campaign_tenant uuid;
BEGIN
  IF NEW.message_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.message_id IS NOT DISTINCT FROM OLD.message_id THEN
    RETURN NEW;
  END IF;

  SELECT tenant_id INTO campaign_tenant FROM campaigns WHERE id = NEW.campaign_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM messages m
     WHERE m.external_message_id = NEW.message_id
       AND m.tenant_id IS DISTINCT FROM campaign_tenant
  ) THEN
    RAISE EXCEPTION
      'campaign recipient provider message belongs to another tenant scope (campaign tenant=%)',
      campaign_tenant
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "campaign_recipients_message_owner_consistent"
  BEFORE INSERT OR UPDATE OF message_id ON "campaign_recipients"
  FOR EACH ROW EXECUTE FUNCTION "enforce_campaign_recipient_message_ownership"();

-- ── 7. Attachment owner agrees with line, campaign and template ─────────────
CREATE OR REPLACE FUNCTION "enforce_campaign_attachment_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  line_tenant uuid;
  line_waba text;
  campaign_tenant uuid;
  campaign_line uuid;
  campaign_template text;
  template_tenant uuid;
  template_waba text;
BEGIN
  IF NEW.line_id IS NOT NULL THEN
    SELECT communication_line_tenant_id, whatsapp_business_account_id
      INTO line_tenant, line_waba
      FROM communication_lines WHERE id = NEW.line_id;
    IF FOUND THEN
      IF NEW.tenant_id IS NULL THEN
        IF line_tenant IS NOT NULL THEN
          RAISE EXCEPTION
            'historical campaign attachment cannot reference a tenant-owned line (line tenant=%)',
            line_tenant
            USING ERRCODE = '23514';
        END IF;
      ELSIF line_tenant IS DISTINCT FROM NEW.tenant_id THEN
        RAISE EXCEPTION
          'cross-tenant campaign attachment line (attachment tenant=%, line tenant=%)',
          NEW.tenant_id, line_tenant
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF NEW.campaign_id IS NOT NULL THEN
    SELECT tenant_id, line_id, template_id
      INTO campaign_tenant, campaign_line, campaign_template
      FROM campaigns WHERE id = NEW.campaign_id;
    IF FOUND THEN
      IF campaign_tenant IS DISTINCT FROM NEW.tenant_id THEN
        RAISE EXCEPTION
          'campaign attachment and campaign owners differ (attachment=%, campaign=%)',
          NEW.tenant_id, campaign_tenant
          USING ERRCODE = '23514';
      END IF;
      IF campaign_line IS DISTINCT FROM NEW.line_id THEN
        RAISE EXCEPTION 'campaign attachment line does not match its campaign'
          USING ERRCODE = '23514';
      END IF;
      IF campaign_template IS DISTINCT FROM NEW.template_id THEN
        RAISE EXCEPTION 'campaign attachment template does not match its campaign'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF NEW.template_id IS NOT NULL THEN
    SELECT tenant_id, waba_id INTO template_tenant, template_waba
      FROM managed_templates WHERE template_id = NEW.template_id;
    IF FOUND THEN
      IF template_tenant IS DISTINCT FROM NEW.tenant_id THEN
        RAISE EXCEPTION
          'campaign attachment and managed template owners differ (attachment=%, template=%)',
          NEW.tenant_id, template_tenant
          USING ERRCODE = '23514';
      END IF;
      IF line_waba IS NOT NULL AND template_waba IS DISTINCT FROM line_waba THEN
        RAISE EXCEPTION
          'campaign attachment template WABA does not match its line (template=%, line=%)',
          template_waba, line_waba
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "campaign_attachments_owner_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, line_id, campaign_id, template_id
  ON "campaign_attachments"
  FOR EACH ROW EXECUTE FUNCTION "enforce_campaign_attachment_consistent"();

-- ── 8. Managed template owner is backed by a line of the same WABA ──────────
CREATE OR REPLACE FUNCTION "enforce_managed_template_ownership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.tenant_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM communication_lines
       WHERE whatsapp_business_account_id = NEW.waba_id
         AND communication_line_tenant_id IS DISTINCT FROM NEW.tenant_id
    ) THEN
      RAISE EXCEPTION
        'WABA % is already used by another tenant or a historical line', NEW.waba_id
        USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM communication_lines
       WHERE whatsapp_business_account_id = NEW.waba_id
         AND communication_line_tenant_id = NEW.tenant_id
    ) THEN
      RAISE EXCEPTION
        'no communication line proves tenant ownership of WABA %', NEW.waba_id
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "managed_templates_owner_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, waba_id ON "managed_templates"
  FOR EACH ROW EXECUTE FUNCTION "enforce_managed_template_ownership"();

-- ── 9. Template status event agrees with the local registry ─────────────────
CREATE OR REPLACE FUNCTION "enforce_template_status_event_ownership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  template_tenant uuid;
  template_waba text;
BEGIN
  IF NEW.template_id IS NOT NULL THEN
    SELECT tenant_id, waba_id INTO template_tenant, template_waba
      FROM managed_templates WHERE template_id = NEW.template_id;
    IF FOUND THEN
      IF template_waba IS DISTINCT FROM NEW.waba_id THEN
        RAISE EXCEPTION
          'template status event WABA does not match the local registry (event=%, registry=%)',
          NEW.waba_id, template_waba
          USING ERRCODE = '23514';
      END IF;
      IF template_tenant IS DISTINCT FROM NEW.tenant_id THEN
        RAISE EXCEPTION
          'template status event owner does not match the local registry (event=%, registry=%)',
          NEW.tenant_id, template_tenant
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF NEW.tenant_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM communication_lines
        WHERE whatsapp_business_account_id = NEW.waba_id
          AND communication_line_tenant_id = NEW.tenant_id
     )
     AND NOT EXISTS (
       SELECT 1 FROM managed_templates
        WHERE template_id = NEW.template_id
          AND tenant_id = NEW.tenant_id
          AND waba_id = NEW.waba_id
     ) THEN
    RAISE EXCEPTION
      'template status event tenant has no local proof for WABA %', NEW.waba_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "template_status_events_owner_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, waba_id, template_id ON "template_status_events"
  FOR EACH ROW EXECUTE FUNCTION "enforce_template_status_event_ownership"();

-- ── 9.5. Line identity cannot be changed under an owned campaign ───────────
CREATE OR REPLACE FUNCTION "enforce_communication_line_campaign_identity"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.whatsapp_phone_number_id IS DISTINCT FROM OLD.whatsapp_phone_number_id
     AND EXISTS (SELECT 1 FROM campaigns WHERE line_id = OLD.id) THEN
    RAISE EXCEPTION
      'cannot change the provider phone number id while campaigns reference the line (line=%)',
      OLD.id
      USING ERRCODE = '23514';
  END IF;
  IF NEW.communication_line_tenant_id IS DISTINCT FROM OLD.communication_line_tenant_id
     AND (
       EXISTS (SELECT 1 FROM campaigns WHERE line_id = OLD.id)
       OR EXISTS (SELECT 1 FROM campaign_attachments WHERE line_id = OLD.id)
     ) THEN
    RAISE EXCEPTION
      'cannot change line tenant ownership while campaign resources reference it (line=%)',
      OLD.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "communication_lines_campaign_identity"
  BEFORE UPDATE OF whatsapp_phone_number_id, communication_line_tenant_id
  ON "communication_lines"
  FOR EACH ROW EXECUTE FUNCTION "enforce_communication_line_campaign_identity"();

-- ── 10. Deferred validation notes ───────────────────────────────────────────
-- VALIDATE CONSTRAINT is only allowed after a dry-run ownership report proves
-- every row is unambiguously owned or legitimately historical. NOT NULL on these
-- columns requires the same evidence plus tenant-aware producers (2.6C-2.6E).
COMMENT ON CONSTRAINT "campaigns_tenant_line_fkey" ON "campaigns" IS
  'NOT VALID in 2.6B; validate after an authorized ownership report.';
COMMENT ON CONSTRAINT "campaign_attachments_tenant_line_fkey" ON "campaign_attachments" IS
  'NOT VALID in 2.6B; composite FK is skipped for historical NULL tenant rows.';
COMMENT ON CONSTRAINT "campaign_attachments_tenant_campaign_fkey" ON "campaign_attachments" IS
  'NOT VALID in 2.6B; composite FK is skipped for historical NULL tenant rows.';
COMMENT ON CONSTRAINT "campaign_attachments_created_by_fkey" ON "campaign_attachments" IS
  'NOT VALID in 2.6B; preserves dangling historical uploaders.';
COMMENT ON CONSTRAINT "campaign_attachments_line_id_fkey" ON "campaign_attachments" IS
  'NOT VALID in 2.6B; preserves dangling historical lines.';
