-- Phase 2.8E.1 - the authenticated inbound message event becomes admissible.
--
-- This migration changes ONE data row of the closed catalogue created by
-- migration 96. It adds no column, no table, no index, no capability, no
-- permission, no grant and no tenant enablement:
--
--   conversation.message_received: blocked -> enabled
--
-- `manual_resume` stays FALSE: a provider message is not a human resume. The
-- producer remains behind WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED (default
-- off), and consuming a wait still requires the original principal's live
-- authority, the tenant `workflows_execution` capability, the global gate and
-- the human-control containment check.
--
-- No backfill: existing rows are untouched and no event is produced here.

UPDATE "workflow_event_catalog"
SET "status" = 'enabled'
WHERE "event_type" = 'conversation.message_received'
  AND "producer" = 'inbound_provider'
  AND "status" = 'blocked'
  AND "manual_resume" = FALSE;
