-- Hardening of messaging tenant ownership (expand phase).
--
-- Goals:
--  1. Conversations actually get their tenant column (the Prisma schema declared
--     it without a migration; the effective database never had it).
--  2. Operational rows can never lose their tenant owner: tenant deletion is
--     restricted and a tenant-owned row cannot be updated back to NULL (which
--     would otherwise turn it into a "historical" row under the legacy scope).
--  3. Child messaging rows carry an explicit tenant and cannot be linked to a
--     parent from another tenant. Composite foreign keys plus consistency
--     triggers cover the nullable-column weakness of MATCH SIMPLE FKs.
--
-- Expand only: no data is assigned here. Legacy rows stay NULL until the
-- explicit, idempotent, dry-run-first backfill confirms ownership.

-- ── 1. Conversation ownership ────────────────────────────────────────────────
ALTER TABLE "conversations" ADD COLUMN "conversation_tenant_id" UUID;
CREATE INDEX "conversations_conversation_tenant_id_idx" ON "conversations"("conversation_tenant_id");
ALTER TABLE "conversations"
  ADD CONSTRAINT "conversations_conversation_tenant_id_fkey"
  FOREIGN KEY ("conversation_tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE UNIQUE INDEX "uq_conversations_tenant_id_id"
  ON "conversations"("conversation_tenant_id", "id");
CREATE UNIQUE INDEX "uq_communication_lines_tenant_id_id"
  ON "communication_lines"("communication_line_tenant_id", "id");

-- ── 2. Child messaging ownership columns ─────────────────────────────────────
ALTER TABLE "conversation_meta" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "messages" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "assignments" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "inbox_events" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "inbox_events" ADD COLUMN "communication_line_id" UUID;

CREATE INDEX "conversation_meta_tenant_id_idx" ON "conversation_meta"("tenant_id");
CREATE INDEX "messages_tenant_id_idx" ON "messages"("tenant_id");
CREATE INDEX "assignments_tenant_id_idx" ON "assignments"("tenant_id");
CREATE INDEX "inbox_events_tenant_id_idx" ON "inbox_events"("tenant_id");
CREATE INDEX "inbox_events_communication_line_id_idx"
  ON "inbox_events"("communication_line_id");

ALTER TABLE "conversation_meta"
  ADD CONSTRAINT "conversation_meta_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "messages"
  ADD CONSTRAINT "messages_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "assignments"
  ADD CONSTRAINT "assignments_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "inbox_events"
  ADD CONSTRAINT "inbox_events_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "inbox_events"
  ADD CONSTRAINT "inbox_events_communication_line_id_fkey"
  FOREIGN KEY ("communication_line_id") REFERENCES "communication_lines"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ── 3. Provider routing identity ─────────────────────────────────────────────
-- The WhatsApp phone number id is the routing key used before tenant resolution.
-- A phone number id must belong to exactly one line. NULL stays allowed for
-- legacy rows without provider credentials.
CREATE UNIQUE INDEX "uq_communication_lines_whatsapp_phone_number_id"
  ON "communication_lines"("whatsapp_phone_number_id");

-- ── 4. Operational ownership cannot be removed ───────────────────────────────
CREATE OR REPLACE FUNCTION "enforce_tenant_owner_not_nulled"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  tenant_column text := TG_ARGV[0];
BEGIN
  IF (to_jsonb(OLD) ->> tenant_column) IS NOT NULL
     AND (to_jsonb(NEW) ->> tenant_column) IS NULL THEN
    RAISE EXCEPTION
      'tenant ownership cannot be cleared on %.% (id=%)',
      TG_TABLE_NAME, tenant_column, (to_jsonb(OLD) ->> 'id')
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "communication_lines_tenant_owner_immutable"
  BEFORE UPDATE ON "communication_lines"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('communication_line_tenant_id');
CREATE TRIGGER "conversations_tenant_owner_immutable"
  BEFORE UPDATE ON "conversations"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('conversation_tenant_id');
CREATE TRIGGER "citizens_tenant_owner_immutable"
  BEFORE UPDATE ON "citizens"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('citizen_tenant_id');
CREATE TRIGGER "tags_tenant_owner_immutable"
  BEFORE UPDATE ON "tags"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('tag_tenant_id');
CREATE TRIGGER "departments_tenant_owner_immutable"
  BEFORE UPDATE ON "departments"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('department_tenant_id');
CREATE TRIGGER "messages_tenant_owner_immutable"
  BEFORE UPDATE ON "messages"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('tenant_id');
CREATE TRIGGER "conversation_meta_tenant_owner_immutable"
  BEFORE UPDATE ON "conversation_meta"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('tenant_id');
CREATE TRIGGER "assignments_tenant_owner_immutable"
  BEFORE UPDATE ON "assignments"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('tenant_id');
CREATE TRIGGER "inbox_events_tenant_owner_immutable"
  BEFORE UPDATE ON "inbox_events"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('tenant_id');

-- ── 5. Tenant deletion must not orphan or expose operational rows ────────────
-- Replace SET NULL with RESTRICT on every operational tenant FK. Tenant
-- suspension stays a status change and never deletes conversations/messages.
ALTER TABLE "citizens" DROP CONSTRAINT "citizens_citizen_tenant_id_fkey";
ALTER TABLE "citizens"
  ADD CONSTRAINT "citizens_citizen_tenant_id_fkey"
  FOREIGN KEY ("citizen_tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "tags" DROP CONSTRAINT "tags_tag_tenant_id_fkey";
ALTER TABLE "tags"
  ADD CONSTRAINT "tags_tag_tenant_id_fkey"
  FOREIGN KEY ("tag_tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "departments" DROP CONSTRAINT "departments_department_tenant_id_fkey";
ALTER TABLE "departments"
  ADD CONSTRAINT "departments_department_tenant_id_fkey"
  FOREIGN KEY ("department_tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ── 6. Composite foreign keys reject cross-tenant references ─────────────────
-- NOT VALID keeps ambiguous historical links for explicit regularization while
-- PostgreSQL still checks every new or updated row.
ALTER TABLE "conversations"
  ADD CONSTRAINT "conversations_tenant_citizen_fkey"
  FOREIGN KEY ("conversation_tenant_id", "citizen_id")
  REFERENCES "citizens"("citizen_tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "messages"
  ADD CONSTRAINT "messages_tenant_conversation_fkey"
  FOREIGN KEY ("tenant_id", "conversation_id")
  REFERENCES "conversations"("conversation_tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "conversation_meta"
  ADD CONSTRAINT "conversation_meta_tenant_conversation_fkey"
  FOREIGN KEY ("tenant_id", "conversation_id")
  REFERENCES "conversations"("conversation_tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "conversation_meta"
  ADD CONSTRAINT "conversation_meta_tenant_line_fkey"
  FOREIGN KEY ("tenant_id", "communication_line_id")
  REFERENCES "communication_lines"("communication_line_tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "assignments"
  ADD CONSTRAINT "assignments_tenant_conversation_fkey"
  FOREIGN KEY ("tenant_id", "conversation_id")
  REFERENCES "conversations"("conversation_tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "assignments"
  ADD CONSTRAINT "assignments_tenant_membership_fkey"
  FOREIGN KEY ("tenant_id", "user_id")
  REFERENCES "tenant_memberships"("tenant_id", "user_id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "inbox_events"
  ADD CONSTRAINT "inbox_events_tenant_line_fkey"
  FOREIGN KEY ("tenant_id", "communication_line_id")
  REFERENCES "communication_lines"("communication_line_tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

-- ── 7. Nullable composite columns: reject NULL tenant under an owned parent ──
-- MATCH SIMPLE skips the FK whenever any referencing column is NULL. These
-- triggers close that gap for every new/updated child row.
CREATE OR REPLACE FUNCTION "enforce_conversation_child_tenant"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_tenant uuid;
BEGIN
  SELECT conversation_tenant_id INTO parent_tenant
  FROM conversations WHERE id = NEW.conversation_id;
  IF parent_tenant IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM parent_tenant THEN
    RAISE EXCEPTION
      'cross-tenant conversation reference on % (conversation=%, tenant=%, expected=%)',
      TG_TABLE_NAME, NEW.conversation_id, NEW.tenant_id, parent_tenant
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "messages_conversation_tenant_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, conversation_id ON "messages"
  FOR EACH ROW EXECUTE FUNCTION "enforce_conversation_child_tenant"();
CREATE TRIGGER "conversation_meta_conversation_tenant_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, conversation_id ON "conversation_meta"
  FOR EACH ROW EXECUTE FUNCTION "enforce_conversation_child_tenant"();
CREATE TRIGGER "assignments_conversation_tenant_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, conversation_id ON "assignments"
  FOR EACH ROW EXECUTE FUNCTION "enforce_conversation_child_tenant"();

CREATE OR REPLACE FUNCTION "enforce_conversation_citizen_tenant"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  citizen_tenant uuid;
BEGIN
  SELECT citizen_tenant_id INTO citizen_tenant
  FROM citizens WHERE id = NEW.citizen_id;
  IF citizen_tenant IS NOT NULL AND NEW.conversation_tenant_id IS DISTINCT FROM citizen_tenant THEN
    RAISE EXCEPTION
      'cross-tenant citizen reference on conversations (citizen=%, tenant=%, expected=%)',
      NEW.citizen_id, NEW.conversation_tenant_id, citizen_tenant
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "conversations_citizen_tenant_consistent"
  BEFORE INSERT OR UPDATE OF conversation_tenant_id, citizen_id ON "conversations"
  FOR EACH ROW EXECUTE FUNCTION "enforce_conversation_citizen_tenant"();

CREATE OR REPLACE FUNCTION "enforce_inbox_line_tenant"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  line_tenant uuid;
BEGIN
  IF NEW.communication_line_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT communication_line_tenant_id INTO line_tenant
  FROM communication_lines WHERE id = NEW.communication_line_id;
  IF line_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION
      'cross-tenant inbox line reference (line=%, tenant=%, expected=%)',
      NEW.communication_line_id, NEW.tenant_id, line_tenant
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "inbox_events_line_tenant_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, communication_line_id ON "inbox_events"
  FOR EACH ROW EXECUTE FUNCTION "enforce_inbox_line_tenant"();
