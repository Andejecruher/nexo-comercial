# Phase 2.8E.1 Acceptance: Authenticated Inbound Events and Conversational Resource Binding

**Date:** 2026-12-14
**Branch:** `develop` (no commit, push, merge, reset, rebase or deployment)
**Baseline HEAD:** `d8bc1b2`
**Verdict summary:** A–F approved with explicit conditions; G blocked.

## 1. Scope delivered

Implemented:

- `InboundWorkflowEventProducer`: a closed server-side boundary that records at
  most one durable `conversation.message_received` candidate for an already
  persisted, authenticated inbound message.
- Shared transactional event writer (`workflow-event.record.ts`) used by the
  inbound producer and the existing manual record path; concurrency-safe
  idempotency with `ON CONFLICT`.
- Producer hook inside the existing `InboundIngestionService` transaction, in
  both the new-message and the already-persisted-message branches.
- Resource binding re-proven from persisted rows (InboxEvent → line → message →
  conversation → citizen).
- Bounded payload projection `{ messageId, text? }` and receipt-time
  correlation.
- Human-control containment before consuming inbound provider events.
- Migration 98: one catalogue data row (`conversation.message_received`
  `blocked → enabled`, `manual_resume` remains false).
- Default-off gate `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED`.
- Direct E2E adversarial #11 and the surrounding PostgreSQL evidence.

Not implemented (deliberately): autonomous start, new principal, AI run
creation from an event, bot reactivation, full handover/approval, documents,
OCR, extraction, quotation, multicotizador, long waits, tenant enablement.

## 2. Inventory

| Item | Initial | Final |
| --- | --- | --- |
| Prisma models | 82 | 82 |
| Enums | 54 | 54 |
| Migration directories | 98 (last 97) | 99 (last 98) |
| Schema change in migration 98 | — | none (data row only) |
| New capability / permission / grant | — | none |
| Enabled tenant / line / bot | — | none |
| New production gate | — | one, default false |

Git: no commit was created. The working tree contains the pre-existing 2.8D/2.8E
changes plus this checkpoint's files; `docker_nuke.sh` was not modified.

**Why a migration for one catalogue row:** `workflow_event_catalog.status` is
physical authority for wait admission (the migration-96 insert guard reads it).
Changing only the TypeScript projection would leave every deployed database
with the event blocked. Migration 98 performs the minimal data update, adds no
schema object and enables nothing by itself: the producer gate, tenant
capability, execution gate, principal authority and human-control check still
decide whether anything runs. The alternative (no migration) would make the
code and physical catalogue disagree, which the parity test explicitly forbids.

## 3. Operational contract

| Combination | Control | Default |
| --- | --- | --- |
| Receive/persist an inbound message | `messaging_inbound` capability | per tenant, off |
| Produce a workflow event candidate | `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` | **false** |
| Resume a wait / run workflow | `workflows_execution` + `TENANT_WORKFLOW_EXECUTION_ENABLED` + original principal authority | **false** |
| AI step / AiRun | `ai_execution` + `TENANT_PRIVATE_AI_EXECUTION_ENABLED` + AI worker | **false** |
| Manual resume HTTP | `tenant.workflows.execution.resume` | catalogue only, no grants |
| Autonomous start | `RB-WF-AUTONOMY` policy | **blocked** |

`messaging_inbound` alone never produces an event; the event gate alone never
resumes a wait; resume never enables the bot or AI execution.

## 4. Regression evidence

All commands were run in this workspace on 2026-12-14. PostgreSQL was a
disposable local Docker instance; no shared database was migrated. The full
PostgreSQL runner created a fresh database and applied every migration from
empty (fresh install), then each suite used isolated databases.

| Check | Command | Result |
| --- | --- | --- |
| Prisma validate | `prisma validate` | passed |
| Prisma generate | `prisma generate` | passed |
| Fresh migrations | full PostgreSQL global setup, empty DB → all 99 migrations | passed |
| Upgrade with real evidence | `workflow-waits-upgrade.postgres.test.ts` (95 schema → full chain incl. 98) | 4/4 passed |
| Upgrade 97 → 98 with event evidence | `inbound-event-catalog-upgrade.postgres.test.ts` | 2/2 passed |
| Backend typecheck | `tsc --noEmit` | passed |
| Backend test typecheck | `tsc --noEmit -p tsconfig.test.json` | passed |
| Backend lint | `eslint "src/**/*.{ts,tsx}"` | 0 errors, 3 pre-existing warnings (`department.repository.ts` return types) |
| Backend build | `tsc && copy-runtime-assets` | passed |
| Backend full suite | `jest --runInBand` | **2167 passed, 3 skipped** (216 suites passed, 2 skipped) |
| PostgreSQL full suite | `jest --config=jest.postgres.config.js --runInBand` | **955 passed, 1 skipped, 0 failed** (80/80 suites) |
| New inbound PG suite | `inbound-workflow-resume.postgres.test.ts` | 15/15 |
| Workflow waits PG suite | `workflow-waits.postgres.test.ts` | 34/34 |
| New producer unit suite | `inbound-workflow-event.producer.test.ts` | 9/9 |
| Frontend typecheck | `tsc --noEmit` | passed |
| Frontend suite | `npm run test:structure && vitest run` | **674 passed** (111 files) |
| Frontend build | `next build` | passed |
| CodeGraph | `codegraph sync -q .` | passed |

The 2.8D.5.1 baseline recorded one PostgreSQL failure (invalidation latency
under contention). It **did not reproduce** in this full run; it is **not**
considered resolved and `RB-INV` remains open. The backend count rose by 7
because the new producer unit suite adds 9 tests and 2 superseded cases were
replaced; no assertion was weakened.

## 5. Adversarial scenarios

### #11 Communication-line impersonation — DIRECT, completed

Two tenants, two lines of the same tenant, independent conversations, signed
synthetic webhooks, persisted identities and a real `WorkflowWait`:

- wrong HMAC → 401, no inbox/message/event, wait waiting;
- valid HMAC of another line → 401;
- missing signature → 401;
- manipulated `phone_number_id` metadata → the message binds to the line that
  actually received it; the other line's wait is not resumed;
- metadata names another line but the signature belongs to the receiving line →
  401;
- message id owned by another tenant → rejected at the boundary, no event for
  this tenant;
- payload `tenantId` forged → ignored; event tenant is the line tenant;
- event reconstructed from an incompatible line → `invalid`, no new event;
- conversation of another tenant/line → no correlation.

### #9 Foreign ticket through a workflow tool — PARTIAL, deferred

The existing ticket scope and effect receipt provide indirect evidence, but the
direct hostile workflow-adapter case requires the handover/close contract of
2.8E.2. It was not silently marked complete and the scope was not widened.

### #18 Prompt injection with a real model — unchanged

No real provider is enabled; the fake-provider frontier evidence stands.

## 6. Autonomy containment

Demonstrated: `conversation.message_received` cannot create a workflow
execution or an `AiRun`, select an agent, execute a tool, change the principal,
re-enable a bot, revive an `uncertain`/terminal execution or resume an expired
wait. The execution stays `human_initiated` / `manual`. The inbound AI
orchestrator still returns `TENANT_AWARE_INBOUND_BLOCKED` for tenant lines;
`inbound_provider` is not a commercial principal. `RB-WF-AUTONOMY` remains
blocked.

A resumed wait may let the **already admitted** execution continue to its next
step under its existing gates. If that step is an AI step, it is still governed
by the separate AI gate, capability and worker; the inbound event itself never
creates the AI run or chooses the agent.

## 7. Verdicts

**A. Authenticated and durable inbound producer: APPROVED WITH EXPLICIT
CONDITIONS.** Conditions: gate off; payload-schema ownership by product;
retention decision.

**B. Ownership and resource binding: APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: the ownership chain is proven for the persisted message; attachment
binding for AI steps remains 2.8E.3.

**C. Correlation and conversational resume: APPROVED WITH EXPLICIT
CONDITIONS.** Conditions: oldest-wait-wins is the explicit deterministic policy
(no fanout); a payload that cannot satisfy the wait leaves it waiting; full
handover policy is 2.8E.2.

**D. Autonomy containment and handover: APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: human-control containment is minimal; assignment, approval and
return of control are 2.8E.2; no bot is reactivated.

**E. Adversarial security and regression: APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: #9 remains PARTIAL; #18 needs a real provider; independent review
(`D-REVIEW`) is still absent; the intermittent `RB-INV` failure is not resolved.

**F. Preparation for Phase 2.8E.2: APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: the handover contract must decide deny-vs-park and approval scope
before 2.8E.2 enables anything.

**G. Commercial authorization: BLOCKED BY INSUFFICIENT EVIDENCE.** No tenant,
line, bot, workflow, provider or automation is authorized. `D-REVIEW`, `D-RET`,
`D-REC`, `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY`, `RB-WF-EVENTS` and
`RB-WF-AUTONOMY` remain open.

## 8. Residual risks

1. Payload schema for real customer content is not approved; rich messages may
   never satisfy a wait.
2. Human-control containment is not a full handover contract and does not model
   assignment or approval.
3. A contained event can be consumed later if a human returns the conversation
   to the bot before the wait expires; the full policy is 2.8E.2.
4. Attachment/document binding for AI steps is absent.
5. Provider timestamp is not used for correlation (deliberate); clock skew is
   handled by using the persisted receipt time.
6. Invalidation latency under contention and the independent security review
   remain open.
7. No real provider, credential, document or customer data was exercised.

## 9. Dependencies for 2.8E.2

Approved handover/approval scope; ticket/conversation permission model; a
product decision on whether an inbound event may resume without human
confirmation; retention of message text in event evidence; and the
multicotizador/AI-step decisions for later checkpoints.
