-- Complete messaging child integrity (Phase 2.4C, additive).
--
-- Migration 66 gave conversations, messages, conversation_meta, assignments and
-- inbox_events an explicit tenant and rejected cross-tenant parents on new
-- writes. Four child tables still had no parent-owner protection:
--
--   * conversation_reads  (no tenant column; ownership comes from conversation)
--   * message_statuses    (no tenant column; ownership comes from message)
--   * attachments         (no tenant column; ownership comes from message/citizen)
--   * assignments         (membership can be suspended after being assigned)
--
-- Nothing here backfills data. Every rule only validates new or updated rows so
-- ambiguous historical rows stay readable until an explicit regularization pass.

-- ── 1. Tenant ownership is immutable once set ────────────────────────────────
-- Migration 66 only rejected turning an owner back into NULL. A row could still
-- be reassigned from tenant A to tenant B, silently moving every child row that
-- hangs off it (statuses, attachments, reads). Replace the function in place so
-- the existing triggers now reject reassignment too. NULL → value stays allowed
-- for the explicit backfill.
CREATE OR REPLACE FUNCTION "enforce_tenant_owner_not_nulled"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  tenant_column text := TG_ARGV[0];
  old_tenant text := to_jsonb(OLD) ->> tenant_column;
  new_tenant text := to_jsonb(NEW) ->> tenant_column;
BEGIN
  IF old_tenant IS NOT NULL AND new_tenant IS DISTINCT FROM old_tenant THEN
    RAISE EXCEPTION
      'tenant ownership is immutable on %.% (id=%)',
      TG_TABLE_NAME, tenant_column, (to_jsonb(OLD) ->> 'id')
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- ── 2. MessageStatus cannot change parent message ────────────────────────────
-- message_statuses has no tenant column. Its ownership is the parent message, so
-- a status row must never be re-pointed to a different message (which could
-- belong to another tenant). The FK still guarantees the new id exists.
CREATE OR REPLACE FUNCTION "enforce_message_status_parent_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.message_id IS DISTINCT FROM OLD.message_id THEN
    RAISE EXCEPTION
      'message_status parent cannot change (id=%)',
      OLD.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "message_statuses_parent_immutable"
  BEFORE UPDATE OF message_id ON "message_statuses"
  FOR EACH ROW EXECUTE FUNCTION "enforce_message_status_parent_immutable"();

-- ── 3. Attachment cannot bridge two tenants ──────────────────────────────────
-- attachments has no tenant column either. When both an owning message and a
-- citizen are linked, both must resolve to the same tenant partition. NULL stays
-- valid for legacy rows and for unattached uploads.
CREATE OR REPLACE FUNCTION "enforce_attachment_owner_consistent"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  message_tenant uuid;
  citizen_tenant uuid;
BEGIN
  IF NEW.message_id IS NOT NULL THEN
    SELECT tenant_id INTO message_tenant FROM messages WHERE id = NEW.message_id;
  END IF;
  IF NEW.citizen_id IS NOT NULL THEN
    SELECT citizen_tenant_id INTO citizen_tenant FROM citizens WHERE id = NEW.citizen_id;
  END IF;
  IF message_tenant IS NOT NULL
     AND citizen_tenant IS NOT NULL
     AND message_tenant IS DISTINCT FROM citizen_tenant THEN
    RAISE EXCEPTION
      'cross-tenant attachment ownership (message tenant=%, citizen tenant=%)',
      message_tenant, citizen_tenant
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "attachments_owner_tenant_consistent"
  BEFORE INSERT OR UPDATE OF message_id, citizen_id ON "attachments"
  FOR EACH ROW EXECUTE FUNCTION "enforce_attachment_owner_consistent"();

-- ── 4. ConversationRead requires an active membership of the owner tenant ────
-- A read cursor is per user + conversation and has no tenant column. Without
-- this check a user from tenant B could create a read row against tenant A's
-- conversation and skew unread counts. Legacy conversations (tenant NULL) keep
-- their current behavior.
CREATE OR REPLACE FUNCTION "enforce_conversation_read_membership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  owner_tenant uuid;
BEGIN
  SELECT conversation_tenant_id INTO owner_tenant
  FROM conversations WHERE id = NEW.conversation_id;

  IF owner_tenant IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM tenant_memberships
    WHERE tenant_id = owner_tenant
      AND user_id = NEW.user_id
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION
      'conversation read requires an active member of tenant % (conversation=%, user=%)',
      owner_tenant, NEW.conversation_id, NEW.user_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "conversation_reads_membership_consistent"
  BEFORE INSERT OR UPDATE OF user_id, conversation_id ON "conversation_reads"
  FOR EACH ROW EXECUTE FUNCTION "enforce_conversation_read_membership"();

-- ── 5. Assignment requires an active member of the owner tenant ──────────────
-- assignments already references tenant_memberships, but that FK accepts a
-- suspended membership. A suspended member must not receive new work. Legacy
-- assignments (tenant NULL) keep the platform flow.
CREATE OR REPLACE FUNCTION "enforce_assignment_active_membership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.tenant_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM tenant_memberships
    WHERE tenant_id = NEW.tenant_id
      AND user_id = NEW.user_id
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION
      'assignment requires an active member of tenant % (user=%)',
      NEW.tenant_id, NEW.user_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "assignments_active_membership_consistent"
  BEFORE INSERT OR UPDATE OF tenant_id, user_id ON "assignments"
  FOR EACH ROW EXECUTE FUNCTION "enforce_assignment_active_membership"();

-- ── 6. Tenant messaging permissions (catalogue only, never auto-granted) ─────
-- These are platform permission catalogue rows. They are NOT attached to the
-- Owner role: a tenant admin must grant them explicitly. tenant.messaging.send
-- is intentionally absent.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "permissions"
    WHERE "slug" IN ('tenant.messaging.read', 'tenant.conversations.manage')
      AND ("module" <> 'tenant' OR "is_system" <> TRUE OR "is_active" <> TRUE)
  ) THEN
    RAISE EXCEPTION 'tenant messaging permissions exist with incompatible scope; inspect before migration';
  END IF;

  INSERT INTO "permissions"
    ("id", "name", "slug", "module", "description", "is_active", "is_system", "updated_at")
  VALUES
    (gen_random_uuid(), 'Read tenant messaging', 'tenant.messaging.read', 'tenant',
     'Read conversations and messages inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Manage tenant conversations', 'tenant.conversations.manage', 'tenant',
     'Update conversations, assignments and delivery state inside the authorized tenant only.',
     TRUE, TRUE, CURRENT_TIMESTAMP)
  ON CONFLICT ("slug") DO NOTHING;
END
$$;
