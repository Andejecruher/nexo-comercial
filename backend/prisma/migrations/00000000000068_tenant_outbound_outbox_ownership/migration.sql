-- Phase 2.4F: tenant-owned outbound messaging and Outbox ownership (additive).
--
-- The durable outbox previously had no owner: an event could only be tied to a
-- conversation id and a phone, the idempotency key was globally unique, and the
-- worker rebuilt its context from the JSON payload. This migration makes the
-- owner explicit and durable:
--
--   * outbox_events gains tenant_id, message_id, communication_line_id,
--     actor_user_id and correlation_id.
--   * composite FKs (NOT VALID, same pattern as migrations 64/66) reject an
--     event that references a message/conversation/line of another tenant.
--   * triggers close the MATCH SIMPLE NULL gap and freeze the owner once set.
--   * idempotency becomes per partition: one partial unique index for historical
--     rows (tenant_id IS NULL) and one for tenant rows, so the same client key
--     can be reused independently by two companies.
--
-- Expand only: no existing row is assigned to a tenant and no historical event
-- is reinterpreted. Historical events stay NULL and unreachable from tenant
-- scopes until an explicit backfill exists.

-- ── 1. Durable ownership columns ─────────────────────────────────────────────
ALTER TABLE "outbox_events"
  ADD COLUMN "tenant_id" UUID,
  ADD COLUMN "message_id" UUID,
  ADD COLUMN "communication_line_id" UUID,
  ADD COLUMN "actor_user_id" UUID,
  ADD COLUMN "correlation_id" VARCHAR(255);

CREATE INDEX "outbox_events_tenant_id_status_next_retry_at_idx"
  ON "outbox_events"("tenant_id", "status", "next_retry_at");
CREATE INDEX "outbox_events_tenant_id_message_id_idx"
  ON "outbox_events"("tenant_id", "message_id");
CREATE INDEX "outbox_events_tenant_id_communication_line_id_idx"
  ON "outbox_events"("tenant_id", "communication_line_id");

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- Supporting unique key required by the composite message FK.
CREATE UNIQUE INDEX "uq_messages_tenant_id_id" ON "messages"("tenant_id", "id");

-- ── 2. Composite ownership FKs ───────────────────────────────────────────────
-- NOT VALID preserves ambiguous historical links; PostgreSQL still checks every
-- new or updated row. ON DELETE RESTRICT means deleting a parent can never
-- silently orphan or "historicize" a pending delivery intent.
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_tenant_conversation_fkey"
  FOREIGN KEY ("tenant_id", "conversation_id")
  REFERENCES "conversations"("conversation_tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_tenant_message_fkey"
  FOREIGN KEY ("tenant_id", "message_id")
  REFERENCES "messages"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_tenant_line_fkey"
  FOREIGN KEY ("tenant_id", "communication_line_id")
  REFERENCES "communication_lines"("communication_line_tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

-- ── 3. Owner cannot be cleared or reassigned ─────────────────────────────────
-- Reuses the migration-67 function, which rejects any change of a non-NULL
-- owner. A tenant event can therefore never become a "historical" event.
CREATE TRIGGER "outbox_events_tenant_owner_immutable"
  BEFORE UPDATE ON "outbox_events"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('tenant_id');

-- ── 4. References must agree with the event owner ────────────────────────────
CREATE OR REPLACE FUNCTION "enforce_outbox_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  conversation_tenant uuid;
  message_tenant uuid;
  message_conversation uuid;
  line_tenant uuid;
BEGIN
  IF NEW.conversation_id IS NOT NULL THEN
    SELECT conversation_tenant_id INTO conversation_tenant
    FROM conversations WHERE id = NEW.conversation_id;
    IF conversation_tenant IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM conversation_tenant THEN
      RAISE EXCEPTION
        'cross-tenant outbox conversation reference (event=%, conversation=%, tenant=%, expected=%)',
        NEW.id, NEW.conversation_id, NEW.tenant_id, conversation_tenant
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.message_id IS NOT NULL THEN
    SELECT tenant_id, conversation_id INTO message_tenant, message_conversation
    FROM messages WHERE id = NEW.message_id;
    IF message_tenant IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM message_tenant THEN
      RAISE EXCEPTION
        'cross-tenant outbox message reference (event=%, message=%, tenant=%, expected=%)',
        NEW.id, NEW.message_id, NEW.tenant_id, message_tenant
        USING ERRCODE = '23514';
    END IF;
    IF NEW.conversation_id IS NOT NULL
       AND message_conversation IS DISTINCT FROM NEW.conversation_id THEN
      RAISE EXCEPTION
        'outbox message does not belong to the referenced conversation (event=%, message=%, conversation=%)',
        NEW.id, NEW.message_id, NEW.conversation_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.communication_line_id IS NOT NULL THEN
    SELECT communication_line_tenant_id INTO line_tenant
    FROM communication_lines WHERE id = NEW.communication_line_id;
    IF line_tenant IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM line_tenant THEN
      RAISE EXCEPTION
        'cross-tenant outbox line reference (event=%, line=%, tenant=%, expected=%)',
        NEW.id, NEW.communication_line_id, NEW.tenant_id, line_tenant
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- A tenant-owned delivery intent must be fully attributable. Historical
  -- events (tenant NULL) keep their legacy shape.
  IF NEW.tenant_id IS NOT NULL
     AND (NEW.conversation_id IS NULL
          OR NEW.message_id IS NULL
          OR NEW.communication_line_id IS NULL) THEN
    RAISE EXCEPTION
      'tenant outbox event requires message, conversation and line (event=%, tenant=%)',
      NEW.id, NEW.tenant_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "outbox_events_owner_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, conversation_id, message_id, communication_line_id
  ON "outbox_events"
  FOR EACH ROW EXECUTE FUNCTION "enforce_outbox_owner_consistent"();

-- ── 5. Ownership links are immutable after creation ──────────────────────────
CREATE OR REPLACE FUNCTION "enforce_outbox_links_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.message_id IS DISTINCT FROM OLD.message_id
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.communication_line_id IS DISTINCT FROM OLD.communication_line_id
     OR NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id THEN
    RAISE EXCEPTION
      'outbox ownership links are immutable (event=%)',
      OLD.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "outbox_events_links_immutable"
  BEFORE UPDATE ON "outbox_events"
  FOR EACH ROW EXECUTE FUNCTION "enforce_outbox_links_immutable"();

-- ── 6. Idempotency per partition ─────────────────────────────────────────────
-- The single global unique index is replaced by two partial indexes. The
-- historical partition keeps its previous guarantee; each tenant gets its own.
DROP INDEX "outbox_events_idempotency_key_key";

CREATE UNIQUE INDEX "uq_outbox_events_idempotency_key_historical"
  ON "outbox_events"("idempotency_key")
  WHERE "tenant_id" IS NULL;

CREATE UNIQUE INDEX "uq_outbox_events_tenant_idempotency_key"
  ON "outbox_events"("tenant_id", "idempotency_key")
  WHERE "tenant_id" IS NOT NULL;

-- ── 7. Send permission (catalogue only, never auto-granted) ──────────────────
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" = 'tenant.messaging.send'
      AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'tenant.messaging.send exists with incompatible scope; inspect before migration';
  END IF;

  INSERT INTO "permissions"
    ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
  VALUES
    (gen_random_uuid(), 'Send tenant messaging', 'tenant.messaging.send', 'tenant',
     'Create outbound messages for an authorized tenant member. Never granted automatically.',
     TRUE, TRUE, CURRENT_TIMESTAMP)
  ON CONFLICT ("slug") DO NOTHING;
END
$$;
