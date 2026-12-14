-- Phase 2.8D.3B/E/F -- closed state vocabularies.
--
-- PostgreSQL cannot use a freshly added enum value in the same transaction that
-- adds it, so the values live here and the structures/constraints that consume
-- them live in 00000000000095. Additive only: no previous migration changes.

-- Durable AI admission: an admitted run exists as `pending` before any worker
-- claims it. No `running` row ever represents unclaimed work.
ALTER TYPE "ai_run_status" ADD VALUE IF NOT EXISTS 'pending';

-- A child AI run (or a durable effect) can be pending while the workflow step
-- holds no claim and no concurrency slot. `waiting` is internal coordination,
-- never a business wait (`wait_for_event` belongs to 2.8D.4).
ALTER TYPE "workflow_step_status" ADD VALUE IF NOT EXISTS 'waiting';
-- An effect may have happened but its result cannot be verified. It never
-- returns to ready automatically and never enables dependents.
ALTER TYPE "workflow_step_status" ADD VALUE IF NOT EXISTS 'uncertain';

ALTER TYPE "workflow_step_attempt_status" ADD VALUE IF NOT EXISTS 'uncertain';
