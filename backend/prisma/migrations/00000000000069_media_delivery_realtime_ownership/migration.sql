-- Phase 2.4G: durable send-attempt fence and realtime outbox ownership.
--
-- 1. outbox_events gets a durable record of the external send attempt. It is
--    written BEFORE the provider call; recovering a lease with an attempt and
--    no provider id must quarantine instead of resending.
-- 2. realtime_outbox_events gets the persistent owner of the event. The owner
--    is derived by the notifier from the conversation row, never from the
--    payload, and cannot be reassigned afterwards.

-- ── 1. Outbound send attempt fence ───────────────────────────────────────────
ALTER TABLE "outbox_events"
  ADD COLUMN "send_attempted_at" TIMESTAMPTZ(6),
  ADD COLUMN "send_attempt_token" VARCHAR(64);

CREATE INDEX "outbox_events_send_attempt_unresolved_idx"
  ON "outbox_events" ("send_attempted_at")
  WHERE "wamid" IS NULL AND "send_attempted_at" IS NOT NULL;

-- ── 2. Realtime outbox ownership ─────────────────────────────────────────────
ALTER TABLE "realtime_outbox_events"
  ADD COLUMN "tenant_id" UUID,
  ADD COLUMN "conversation_id" UUID,
  ADD COLUMN "communication_line_id" UUID;

CREATE INDEX "realtime_outbox_events_tenant_id_created_at_idx"
  ON "realtime_outbox_events" ("tenant_id", "created_at");
CREATE INDEX "realtime_outbox_events_conversation_id_idx"
  ON "realtime_outbox_events" ("conversation_id");

-- Ownership consistency and immutability. Historical/infrastructure events keep
-- NULL ownership; a tenant-owned event must match its conversation and line.
CREATE OR REPLACE FUNCTION "enforce_realtime_outbox_ownership"()
RETURNS trigger AS $$
DECLARE
  conversation_tenant uuid;
  conversation_line uuid;
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD."tenant_id" IS NOT NULL
     AND NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id" THEN
    RAISE EXCEPTION 'realtime outbox tenant ownership is immutable (id=%)', OLD."id";
  END IF;

  IF NEW."conversation_id" IS NOT NULL THEN
    SELECT "conversation_tenant_id", "communication_line_id"
      INTO conversation_tenant, conversation_line
      FROM "conversations"
     WHERE "id" = NEW."conversation_id";

    IF NOT FOUND THEN
      RAISE EXCEPTION 'realtime outbox conversation does not exist (id=%)', NEW."conversation_id";
    END IF;

    IF NEW."tenant_id" IS NOT NULL AND conversation_tenant IS DISTINCT FROM NEW."tenant_id" THEN
      RAISE EXCEPTION 'realtime outbox tenant does not own conversation %', NEW."conversation_id";
    END IF;

    IF NEW."communication_line_id" IS NOT NULL
       AND conversation_line IS NOT NULL
       AND conversation_line IS DISTINCT FROM NEW."communication_line_id" THEN
      RAISE EXCEPTION 'realtime outbox line does not own conversation %', NEW."conversation_id";
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "realtime_outbox_events_ownership"
  BEFORE INSERT OR UPDATE OF "tenant_id", "conversation_id", "communication_line_id"
  ON "realtime_outbox_events"
  FOR EACH ROW
  EXECUTE FUNCTION "enforce_realtime_outbox_ownership"();
