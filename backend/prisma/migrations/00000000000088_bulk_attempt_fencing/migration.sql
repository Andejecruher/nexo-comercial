-- Phase 2.7G: durable attempt identity for bulk item fencing and recovery.
--
-- Additive and contained. No backfill, no tenant/capability change and no
-- historical row rewrite.
--
-- Why: the previous fence was `(status = running, claimedAt = leaseStart)`.
-- `claimedAt` is a millisecond timestamp assigned by the claim; equality on a
-- timestamp is a weak identity (clock granularity, defer/re-claim cycles).
-- A random per-attempt token is unique by construction: a late writer holding a
-- previous attempt can never match the current one, even if both attempts share
-- the same millisecond.
--
-- Existing rows get NULL. A running lease from the previous binary becomes
-- `uncertain` when it expires (never replayed automatically); new claims always
-- write a token.

ALTER TABLE "conversation_bulk_items" ADD COLUMN "attempt_token" TEXT;
