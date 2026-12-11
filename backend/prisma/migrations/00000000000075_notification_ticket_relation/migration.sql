-- Notification → Ticket relation (Phase 2.5C, additive).
--
-- Migration 74 gave notifications an owner and a composite FK to the ticket,
-- but no single-column relation. Without it, a pre-existing inconsistent row
-- (tenant_id NULL, ticket_id pointing at a ticket that later became private)
-- would still be returned by the historical notification feed.
--
-- NOT VALID preserves legacy rows whose ticket no longer exists while
-- PostgreSQL still checks every new row. ON DELETE SET NULL only applies to
-- historical tickets: a tenant-owned ticket is protected by the composite
-- RESTRICT FK from migration 74.

ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_ticket_id_fkey"
  FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id")
  ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

CREATE INDEX "notifications_ticket_id_idx" ON "notifications"("ticket_id");
