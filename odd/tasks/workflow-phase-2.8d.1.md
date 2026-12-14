# Phase 2.8D.1 — Authenticated AI execution producer and workflow configuration

Objective: close the 2.8D.0 prerequisites, implement the authenticated manual-AI-execution
producer, contain the legacy AI writer, and add tenant-owned workflow definitions/versions with
immutable publications and closed DAG validation. **No workflow runtime.** Repository:
`nexo-comercial`; branch `develop`; no commit, push, merge, deploy or shared-database migration.

## Delivered

- Mandatory admission in the AI orchestrator; terminal steering decoupled from admission.
- `AILogger.startRun` contained as terminal audit evidence (`skipped`,
  `legacy_writer_contained`, NULL principal).
- Closed denial taxonomy and allowlist DTO projections for the execution producer.
- `AiExecutionProducer` + controller + routes, with a durable-consumer port. No consumer exists,
  so admission returns `503` and creates no row.
- Migration 92 and Prisma models for `workflow_definitions` / `workflow_versions` with ownership,
  publication coherence, immutability and delete guards.
- Branded workflow configuration scope, scoped repository, versioning/publication service,
  controller and routes; three catalogue-only permissions with no grants.
- Closed DAG validator with prototype-safe documents and a canonical digest.

## Verification

| Runner | Result |
| --- | --- |
| Backend typecheck / test typecheck | pass |
| Backend lint | 0 errors (3 pre-existing warnings) |
| Backend build | pass |
| Backend unit Jest | 2121 passed, 3 skipped (baseline 2052) |
| PostgreSQL Jest | 819 passed, 1 skipped, 1 latency flake of 821 (baseline 764); flake passes in isolation |
| Frontend typecheck / Vitest / build | pass / 674 passed / pass |

## Not delivered

No workflow execution runtime, step worker, trigger, wait, resume, scheduler, `pending` run state,
queue consumer, autonomous principal producer, external tool, tenant/capability/permission/bot/
workflow enablement or grant.

## References

- `docs/saas/multi-tenancy/WORKFLOW_PHASE_2.8D.1_ACCEPTANCE.md`
- `docs/saas/multi-tenancy/AI_AUTHENTICATED_EXECUTION_PRODUCER_ACCEPTANCE.md`
- `docs/saas/multi-tenancy/WORKFLOW_CONFIGURATION_OWNERSHIP_AND_VERSIONING.md`
- `docs/saas/multi-tenancy/WORKFLOW_DEFINITION_VALIDATION.md`
