-- Ticket tenant ownership and PostgreSQL integrity (Phase 2.5B, additive).
--
-- This is an expand migration. It assigns no ownership: historical rows keep
-- tenant_id NULL until an explicit, dry-run-first backfill is authorized.
--
-- Invariants added here:
--   * tickets.tenant_id / notifications.tenant_id are immutable once set.
--   * A tenant-owned ticket cannot bridge a conversation and a citizen of
--     different tenants, and its citizen is the conversation contact.
--   * A tenant-owned ticket cannot reference a department of another tenant.
--   * A tenant-owned ticket assignee must have an active membership.
--   * ticket_messages cannot link a ticket and a message from different
--     tenants/conversations.
--   * messages.ticket_id cannot cross tenants nor be cleared on a
--     tenant-owned message.
--   * conversations.active_ticket_id must reference a ticket of the same
--     tenant and of that same conversation.
--   * notifications tied to a ticket must carry the ticket tenant.
--
-- Composite foreign keys are NOT VALID: PostgreSQL still validates every new
-- or updated row, while ambiguous historical rows remain readable until an
-- explicit regularization pass. MATCH SIMPLE skips a composite FK when any
-- referencing column is NULL; the triggers below close that gap.

-- ── 1. Explicit owner columns ────────────────────────────────────────────────
ALTER TABLE "tickets" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "notifications" ADD COLUMN "tenant_id" UUID;

CREATE INDEX "tickets_tenant_id_idx" ON "tickets"("tenant_id");
CREATE UNIQUE INDEX "uq_tickets_tenant_id_id" ON "tickets"("tenant_id", "id");

-- Business folio uniqueness is per tenant. Historical rows (tenant NULL) are
-- covered by a partial unique index because NULLs are distinct in the
-- composite key. A folio is never an authorization identifier.
CREATE UNIQUE INDEX "uq_tickets_tenant_folio" ON "tickets"("tenant_id", "folio");
CREATE UNIQUE INDEX "uq_tickets_historical_folio" ON "tickets"("folio")
  WHERE "tenant_id" IS NULL;
DROP INDEX "uq_tickets_folio";

CREATE INDEX "notifications_tenant_id_occurred_at_id_idx"
  ON "notifications"("tenant_id", "occurred_at", "id");

-- Tenant-leading indexes for the future scoped list (2.5C).
CREATE INDEX "tickets_tenant_id_status_updated_at_id_idx"
  ON "tickets"("tenant_id", "status", "updated_at", "id");
CREATE INDEX "tickets_tenant_id_assigned_user_id_updated_at_id_idx"
  ON "tickets"("tenant_id", "assigned_user_id", "updated_at", "id");
CREATE INDEX "tickets_tenant_id_department_slug_updated_at_id_idx"
  ON "tickets"("tenant_id", "department_slug", "updated_at", "id");
CREATE INDEX "tickets_tenant_id_citizen_id_idx"
  ON "tickets"("tenant_id", "citizen_id");
CREATE INDEX "tickets_tenant_id_conversation_id_status_idx"
  ON "tickets"("tenant_id", "conversation_id", "status");

ALTER TABLE "tickets"
  ADD CONSTRAINT "tickets_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ── 2. Composite ownership foreign keys ──────────────────────────────────────
ALTER TABLE "tickets"
  ADD CONSTRAINT "tickets_tenant_conversation_fkey"
  FOREIGN KEY ("tenant_id", "conversation_id")
  REFERENCES "conversations"("conversation_tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "tickets"
  ADD CONSTRAINT "tickets_tenant_citizen_fkey"
  FOREIGN KEY ("tenant_id", "citizen_id")
  REFERENCES "citizens"("citizen_tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "tickets"
  ADD CONSTRAINT "tickets_tenant_department_fkey"
  FOREIGN KEY ("tenant_id", "department_slug")
  REFERENCES "departments"("department_tenant_id", "slug")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "messages"
  ADD CONSTRAINT "messages_tenant_ticket_fkey"
  FOREIGN KEY ("tenant_id", "ticket_id")
  REFERENCES "tickets"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_tenant_ticket_fkey"
  FOREIGN KEY ("tenant_id", "ticket_id")
  REFERENCES "tickets"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

-- ── 3. Owner immutability (reuses the 2.4C function) ─────────────────────────
CREATE TRIGGER "tickets_tenant_owner_immutable"
  BEFORE UPDATE ON "tickets"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('tenant_id');
CREATE TRIGGER "notifications_tenant_owner_immutable"
  BEFORE UPDATE ON "notifications"
  FOR EACH ROW EXECUTE FUNCTION "enforce_tenant_owner_not_nulled"('tenant_id');

-- ── 4. Ticket ownership links are immutable once owned ───────────────────────
CREATE OR REPLACE FUNCTION "enforce_ticket_owner_links_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (OLD.tenant_id IS NOT NULL OR NEW.tenant_id IS NOT NULL)
     AND (
       NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
       OR NEW.citizen_id IS DISTINCT FROM OLD.citizen_id
     ) THEN
    RAISE EXCEPTION
      'ticket ownership links cannot change (id=%, conversation %->%, citizen %->%)',
      OLD.id, OLD.conversation_id, NEW.conversation_id, OLD.citizen_id, NEW.citizen_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "tickets_owner_links_immutable"
  BEFORE UPDATE OF conversation_id, citizen_id ON "tickets"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ticket_owner_links_immutable"();

-- ── 5. Ticket owner agrees with both parents and with the contact ───────────
CREATE OR REPLACE FUNCTION "enforce_ticket_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  conversation_tenant uuid;
  conversation_citizen uuid;
  citizen_tenant uuid;
BEGIN
  SELECT conversation_tenant_id, citizen_id
    INTO conversation_tenant, conversation_citizen
    FROM conversations WHERE id = NEW.conversation_id;

  SELECT citizen_tenant_id INTO citizen_tenant
    FROM citizens WHERE id = NEW.citizen_id;

  IF NEW.tenant_id IS NULL THEN
    -- A historical ticket may not be linked to a private parent.
    IF conversation_tenant IS NOT NULL OR citizen_tenant IS NOT NULL THEN
      RAISE EXCEPTION
        'historical ticket cannot reference tenant-owned resources (conversation tenant=%, citizen tenant=%)',
        conversation_tenant, citizen_tenant
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF conversation_tenant IS DISTINCT FROM NEW.tenant_id
       OR citizen_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION
        'cross-tenant ticket ownership (ticket=%, conversation=%, citizen=%)',
        NEW.tenant_id, conversation_tenant, citizen_tenant
        USING ERRCODE = '23514';
    END IF;
    -- The ticket contact is the conversation contact for owned tickets.
    IF conversation_citizen IS DISTINCT FROM NEW.citizen_id THEN
      RAISE EXCEPTION
        'ticket contact does not match conversation contact (ticket citizen=%, conversation citizen=%)',
        NEW.citizen_id, conversation_citizen
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "tickets_owner_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, conversation_id, citizen_id ON "tickets"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ticket_owner_consistent"();

-- ── 6. Assignee must be an active member of the ticket tenant ────────────────
CREATE OR REPLACE FUNCTION "enforce_ticket_assignee_membership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.tenant_id IS NOT NULL
     AND NEW.assigned_user_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM tenant_memberships
       WHERE tenant_id = NEW.tenant_id
         AND user_id = NEW.assigned_user_id
         AND status = 'active'
     ) THEN
    RAISE EXCEPTION
      'ticket assignee requires an active membership of tenant % (user=%)',
      NEW.tenant_id, NEW.assigned_user_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "tickets_assignee_membership_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, assigned_user_id ON "tickets"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ticket_assignee_membership"();

-- ── 7. TicketMessage cannot bridge a ticket and a message ───────────────────
CREATE OR REPLACE FUNCTION "enforce_ticket_message_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  ticket_tenant uuid;
  ticket_conversation uuid;
  message_tenant uuid;
  message_conversation uuid;
BEGIN
  SELECT tenant_id, conversation_id
    INTO ticket_tenant, ticket_conversation
    FROM tickets WHERE id = NEW.ticket_id;

  SELECT tenant_id, conversation_id
    INTO message_tenant, message_conversation
    FROM messages WHERE id = NEW.message_id;

  IF ticket_tenant IS NULL THEN
    IF message_tenant IS NOT NULL THEN
      RAISE EXCEPTION
        'historical ticket cannot link a tenant-owned message (ticket=%, message=%, message tenant=%)',
        NEW.ticket_id, NEW.message_id, message_tenant
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF message_tenant IS DISTINCT FROM ticket_tenant THEN
      RAISE EXCEPTION
        'cross-tenant ticket message (ticket tenant=%, message tenant=%)',
        ticket_tenant, message_tenant
        USING ERRCODE = '23514';
    END IF;
    IF message_conversation IS DISTINCT FROM ticket_conversation THEN
      RAISE EXCEPTION
        'ticket message conversation mismatch (ticket conversation=%, message conversation=%)',
        ticket_conversation, message_conversation
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "ticket_messages_owner_consistent"
  BEFORE INSERT OR UPDATE OF ticket_id, message_id ON "ticket_messages"
  FOR EACH ROW EXECUTE FUNCTION "enforce_ticket_message_owner_consistent"();

-- ── 8. messages.ticket_id preserves ownership and traceability ──────────────
CREATE OR REPLACE FUNCTION "enforce_message_ticket_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  ticket_tenant uuid;
BEGIN
  IF NEW.ticket_id IS NULL THEN
    -- Clearing the link is a traceability loss, not an ownership change. It is
    -- forbidden for tenant-owned messages and allowed for historical ones.
    IF TG_OP = 'UPDATE' AND OLD.ticket_id IS NOT NULL AND OLD.tenant_id IS NOT NULL THEN
      RAISE EXCEPTION
        'cannot clear ticket link on tenant-owned message (message=%, tenant=%)',
        OLD.id, OLD.tenant_id
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  SELECT tenant_id INTO ticket_tenant FROM tickets WHERE id = NEW.ticket_id;

  IF NEW.tenant_id IS NULL THEN
    IF ticket_tenant IS NOT NULL THEN
      RAISE EXCEPTION
        'historical message cannot link a tenant-owned ticket (message=%, ticket=%, ticket tenant=%)',
        NEW.id, NEW.ticket_id, ticket_tenant
        USING ERRCODE = '23514';
    END IF;
  ELSIF ticket_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION
      'cross-tenant message ticket (message tenant=%, ticket tenant=%)',
      NEW.tenant_id, ticket_tenant
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "messages_ticket_owner_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, ticket_id ON "messages"
  FOR EACH ROW EXECUTE FUNCTION "enforce_message_ticket_owner_consistent"();

-- ── 9. Conversation active ticket stays in the same tenant/conversation ─────
CREATE OR REPLACE FUNCTION "enforce_conversation_active_ticket_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  ticket_tenant uuid;
  ticket_conversation uuid;
BEGIN
  IF NEW.active_ticket_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT tenant_id, conversation_id
    INTO ticket_tenant, ticket_conversation
    FROM tickets WHERE id = NEW.active_ticket_id;

  IF NEW.conversation_tenant_id IS NULL THEN
    IF ticket_tenant IS NOT NULL THEN
      RAISE EXCEPTION
        'historical conversation cannot activate a tenant-owned ticket (conversation=%, ticket tenant=%)',
        NEW.id, ticket_tenant
        USING ERRCODE = '23514';
    END IF;
  ELSIF ticket_tenant IS DISTINCT FROM NEW.conversation_tenant_id THEN
    RAISE EXCEPTION
      'cross-tenant active ticket (conversation tenant=%, ticket tenant=%)',
      NEW.conversation_tenant_id, ticket_tenant
      USING ERRCODE = '23514';
  END IF;

  IF ticket_conversation IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION
      'active ticket belongs to another conversation (conversation=%, ticket=%, ticket conversation=%)',
      NEW.id, NEW.active_ticket_id, ticket_conversation
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "conversations_active_ticket_consistent"
  BEFORE INSERT OR UPDATE OF active_ticket_id, conversation_tenant_id ON "conversations"
  FOR EACH ROW EXECUTE FUNCTION "enforce_conversation_active_ticket_consistent"();

-- ── 10. Notification tied to a ticket carries the ticket owner ──────────────
CREATE OR REPLACE FUNCTION "enforce_notification_ticket_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  ticket_tenant uuid;
BEGIN
  IF NEW.ticket_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT tenant_id INTO ticket_tenant FROM tickets WHERE id = NEW.ticket_id;

  IF NEW.tenant_id IS NULL THEN
    IF ticket_tenant IS NOT NULL THEN
      RAISE EXCEPTION
        'historical notification cannot reference a tenant-owned ticket (notification=%, ticket tenant=%)',
        NEW.id, ticket_tenant
        USING ERRCODE = '23514';
    END IF;
  ELSIF ticket_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION
      'cross-tenant notification ticket (notification tenant=%, ticket tenant=%)',
      NEW.tenant_id, ticket_tenant
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "notifications_ticket_owner_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, ticket_id ON "notifications"
  FOR EACH ROW EXECUTE FUNCTION "enforce_notification_ticket_owner_consistent"();

-- ── 11. Deferred validation notes ───────────────────────────────────────────
-- VALIDATE CONSTRAINT is only allowed after a dry-run report proves that every
-- row is either unambiguously owned or legitimately historical. NOT NULL on
-- tickets.tenant_id requires the same evidence plus all producers persisting an
-- owner (2.5C/2.5F). No backfill is executed here.
COMMENT ON CONSTRAINT "tickets_tenant_conversation_fkey" ON "tickets" IS
  'NOT VALID in 2.5B; validate after an authorized ownership report.';
COMMENT ON CONSTRAINT "tickets_tenant_citizen_fkey" ON "tickets" IS
  'NOT VALID in 2.5B; validate after an authorized ownership report.';
COMMENT ON CONSTRAINT "messages_tenant_ticket_fkey" ON "messages" IS
  'NOT VALID in 2.5B; composite FK is skipped for historical NULL tenant rows.';
