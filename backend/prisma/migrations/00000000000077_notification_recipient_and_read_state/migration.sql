-- Phase 2.5F: notification recipient and per-recipient read state (additive).
--
-- Why:
--  * `notifications.tenant_id` (migration 74) gives the row an owner, but no
--    column says WHO may receive it. `assigned_user_id` is a resource snapshot,
--    not authorization.
--  * The notification center needs a read marker per delivered row without
--    mutating the durable event projection for every user.
--
-- Ownership and integrity:
--  * The recipient FK keeps referential integrity; ON DELETE SET NULL keeps the
--    historical notification when a user is deleted (it is then delivered to no
--    feed instead of being reassigned).
--  * A recipient must be an active member of the notification tenant at write
--    time. The trigger is limited to the ownership columns, so a later
--    mark-as-read update is never revalidated (suspension is handled at
--    delivery, not by deleting history).
--  * No backfill: existing rows keep recipient NULL and are therefore not
--    delivered to any tenant feed. They remain historical/platform evidence.

ALTER TABLE "notifications" ADD COLUMN "recipient_user_id" UUID;
ALTER TABLE "notifications" ADD COLUMN "read_at" TIMESTAMPTZ(6);

ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_recipient_user_id_fkey"
  FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE NO ACTION;

CREATE INDEX "notifications_tenant_id_recipient_user_id_read_at_occurred_at_idx"
  ON "notifications"("tenant_id", "recipient_user_id", "read_at", "occurred_at");
CREATE INDEX "notifications_recipient_user_id_read_at_idx"
  ON "notifications"("recipient_user_id", "read_at");

CREATE OR REPLACE FUNCTION "enforce_notification_recipient_membership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.recipient_user_id IS NOT NULL AND NEW.tenant_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM "tenant_memberships" m
      JOIN "users" u ON u.id = m.user_id
      WHERE m.tenant_id = NEW.tenant_id
        AND m.user_id = NEW.recipient_user_id
        AND m.status = 'active'
        AND u.is_active
    ) THEN
      RAISE EXCEPTION
        'notification recipient % is not an active member of tenant %',
        NEW.recipient_user_id, NEW.tenant_id
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "notifications_recipient_membership"
  BEFORE INSERT OR UPDATE OF recipient_user_id, tenant_id ON "notifications"
  FOR EACH ROW EXECUTE FUNCTION "enforce_notification_recipient_membership"();
