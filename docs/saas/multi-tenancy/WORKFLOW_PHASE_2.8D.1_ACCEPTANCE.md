# Workflow Phase 2.8D.1 acceptance

- **Date:** 2026-12-13
- **Branch:** `develop` (all work uncommitted; nothing pushed, deployed or migrated in a shared database)
- **Scope:** prerequisites closure, authenticated manual-AI-execution producer,
  contained legacy writer, tenant-owned workflow definitions/versions with
  immutable publications and closed DAG validation. **No workflow runtime.**

## 1. Verdicts

| Verdict | Result |
| --- | --- |
| **A. Prerequisites closure** | **CLOSED.** Dedicated 90 → 91 upgrade evidence exists and passes; the legacy AI writer is contained; the six orchestrator failures are fixed by removing the admission-dependent steering guard, not by weakening assertions. |
| **B. Authenticated AI producer** | **ACCEPTED AS AN IMPLEMENTED, CONTAINED BOUNDARY, WITH ONE EXPLICIT DEPENDENCY.** Admission is authority-delegated, denials are closed and opaque, DTOs are allowlisted, and no run is created without a durable consumer. The dependency is the durable consumer itself (2.8D.2/D.3). |
| **C. Workflow ownership/versioning** | **ACCEPTED.** Tenant ownership, immutable publications, serialized versioning, closed DAG validation and catalogue-only permissions are implemented and physically enforced. Configuration is not execution. |
| **D. Readiness for 2.8D.2** | **READY WITH CONDITIONS.** The configuration aggregate and publication contract exist. 2.8D.2 still needs the durable consumer, a `pending`/claim lifecycle, step workers, waits/resume, non-conversational execution semantics and runtime revalidation. |
| **E. Commercial authorization** | **BLOCKED / NOT AUTHORIZED.** No tenant, bot, workflow, capability or permission is enabled or granted; the global gates remain `false`; the commercial blockers and independent review remain open. |

## 2. Prerequisites (A)

- **90 → 91 upgrade:** `ai-private-execution-upgrade.postgres.test.ts` deploys exactly
  91 over schema-90 fixtures and verifies migration count, preserved
  `AiRun`/`AiToolCall` evidence, no invented actor, catalogue-only permission with
  no grant/capability, and the `human_initiated` binding plus identity
  immutability. 5/5 pass.
- **Legacy writer containment:** `AILogger.startRun` writes only a terminal audit
  row (`skipped`, `legacy_writer_contained`, `finishedAt`) with a NULL principal.
  `ai-writer-containment.postgres.test.ts` (4/4) proves it is never recoverable,
  cannot be reclassified into an admitted principal, receives no scope and
  cannot invoke tools, and does not collide with a real admitted execution for
  the same message.
- **Orchestrator P0:** admission is mandatory; the terminal flow-state steering
  guard no longer depends on `!execution`. `orchestrator-admission.test.ts`
  (5 tests) pins: no model/tools/legacy run without a boundary, fail-closed
  refusal, propagated admission failure without fallback, pre-turn cancellation,
  and terminal steering that skips a hallucinated tool while keeping the
  authorized one.

## 3. Producer (B)

Implemented: kill switch, tenant capability, live delegation, consumer-first
admission, server-side selection, `AiExecutionAuthorization.start`, opaque
denials, allowlisted DTOs, status/result/cancel, and a `503` that creates no row.
See [producer acceptance](AI_AUTHENTICATED_EXECUTION_PRODUCER_ACCEPTANCE.md).

## 4. Workflow configuration (C)

Implemented: migration 92, Prisma models, branded scope, scoped repository,
versioning/publication service, controller and routes, closed graph validator,
and three catalogue-only permissions. See
[configuration ownership](WORKFLOW_CONFIGURATION_OWNERSHIP_AND_VERSIONING.md) and
[definition validation](WORKFLOW_DEFINITION_VALIDATION.md).

## 5. Regression evidence

| Command | Result |
| --- | --- |
| `npx prisma validate` | valid |
| `npx prisma generate` | success |
| `npx tsc --noEmit` | pass |
| `npx tsc --noEmit -p tsconfig.test.json` | pass |
| `npm run lint` | 0 errors, 3 pre-existing warnings (`department.repository.ts`) |
| `npm run build` | pass |
| `npm test` | 2121 passed, 3 skipped of 2124 (baseline 2052) |
| `npm run test:postgres` | 819 passed, 1 skipped, 1 failed of 821 (baseline 764) |
| frontend `tsc --noEmit` | pass |
| frontend `vitest run` | 674 passed (baseline 674) |
| frontend `npm run build` | pass |

The single PostgreSQL failure is the pre-existing latency-sensitive
`authorization-invalidation.multiprocess.postgres.test.ts` assertion under
full-suite load. It passes in isolation (2/2) and no assertion was changed or
skipped. All migrations apply fresh in the disposable database used by the
suite, so full fresh creation is covered.

## 6. Not implemented (explicitly)

- No workflow execution runtime, step worker, trigger, wait, resume or scheduler.
- No `pending` run state or queue consumer; the producer stays at `503`.
- No `external_tool`, no autonomous principal producer, no persisted policy.
- No tenant/capability/permission/bot/workflow enablement, no grants.
- No shared-database migration, backfill, deploy or production credential use.
