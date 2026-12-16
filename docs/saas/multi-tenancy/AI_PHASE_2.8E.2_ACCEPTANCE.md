# Phase 2.8E.2 Acceptance: Handover, Human Control and Conversational Authority

**Date:** 2026-12-14
**Branch:** `develop` (no commit, push, merge, reset, rebase or deployment)
**Baseline HEAD:** `d8bc1b2` plus the uncommitted 2.8D.5.1/2.8E.0/2.8E.1 working tree
**Verdict summary:** A–F approved with explicit conditions; G blocked.

## 1. Scope delivered

Implemented:

- Fail-closed conversational control state machine over the existing fields
  (`conversational-control.ts`) and a live reader.
- Tenant-aware return-of-control route `POST /tenant/messaging/conversations/:id/release`
  with audit and a durable realtime event; no workflow/AI resumption.
- Human-control containment for inbound **and** authorized manual wait resume
  (HTTP 423 for the latter).
- Live control guard in AI execution (`nextStep`, `revalidate`), `handoverAt` in
  AI admission, and a control check inside `domain_tool` effect transactions.
- Conversation row lock for assignment to serialize concurrent operators.
- Direct adversarial #9 with two tenants, two A conversations, distinct tickets,
  a published workflow and the real `TenantDomainAdapter`/receipt/fencing.
- Unit tests for the control state machine.

Not implemented (deliberately): approval engine/aggregate, SLA or escalation
timers, document pipeline, OCR, extraction, quotation, multicotizador, long
waits, autonomous start, tenant/bot/provider enablement, Phase 2.8E.3.

## 2. Inventory

| Item | Initial | Final |
| --- | --- | --- |
| Prisma models | 82 | 82 |
| Enums | 54 | 54 |
| Migration directories | 99 (last 98) | 99 (last 98) |
| Schema change | — | none |
| New capability / permission / grant | — | none |
| Enabled tenant / line / bot / workflow | — | none |
| New production gate | — | none |

No migration 99 was needed: the existing `Conversation`, `ConversationMeta`,
`Assignment`, `WorkflowEventInbox`, `AuditLog` and `RealtimeOutboxEvent` rows
represent the contract. `docker_nuke.sh` was not modified.

## 3. Effective contracts

| Concern | Contract |
| --- | --- |
| Control derivation | `evaluateConversationalControl` → `automated` / `human_control` / `handover` / `bot_disabled` / `closed` / `inconsistent`; only `automated` allows automation |
| Return of control | Explicit, idempotent, audited; clears assignment/handover; parks pending inbound events; never resumes |
| Assignment | Responsibility only; no domain permission; serialized |
| Manual resume | `manual_resume=false` means the HTTP resume route refuses that event type (403); `conversation.message_received` remains inbound-only. Under human control, even an allowed manual event returns 423 |
| Inbound resume | Original principal revalidated; contained under human control; one event → one wait |
| Producer gate | `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` is a **production** switch. Disabling it stops new events; already persisted events remain evidence and may satisfy a wait under the existing authority/control checks. It never starts a workflow |
| Autonomy | `TENANT_AWARE_INBOUND_BLOCKED` remains; `inbound_provider` is not a commercial AI principal |

## 4. Regression evidence

All commands ran in this workspace on 2026-12-14 against a disposable local
PostgreSQL (never a shared database).

| Check | Command | Result |
| --- | --- | --- |
| Prisma validate | `prisma validate` | passed |
| Prisma generate | `prisma generate` | passed |
| Fresh migrations | PostgreSQL global setup, empty DB → all 99 migrations | passed |
| Upgrade evidence | included in the PostgreSQL run (`workflow-waits-upgrade`, `inbound-event-catalog-upgrade`, …) | passed |
| Backend typecheck | `tsc --noEmit` | passed |
| Backend test typecheck | `tsc --noEmit -p tsconfig.test.json` | passed |
| Backend lint | `eslint "src/**/*.{ts,tsx}"` | 0 errors, 3 pre-existing warnings (`department.repository.ts` return types) |
| Backend build | `tsc && copy-runtime-assets` | passed |
| Backend full suite | `jest --runInBand` | **2172 passed, 3 skipped** (baseline 2167 + 5 new unit tests) |
| PostgreSQL full suite | `jest --config=jest.postgres.config.js --runInBand` | **975 passed, 1 skipped, 0 failed (81/81 suites)** |
| Handover PG suite | `workflow-waits.postgres.test.ts` | 40/40 |
| Adversarial #9 PG suite | `conversational-ticket-binding.postgres.test.ts` | 5/5 |
| Messaging HTTP matrix | `tenant-messaging-http.postgres.test.ts` | 44/44 |
| AI authorization PG | `ai-execution-authorization.postgres.test.ts` | 12/12 |
| Control unit suite | `conversational-control.test.ts` | 5/5 |
| Frontend typecheck | `tsc --noEmit` | passed |
| Frontend suite | `npm test` | **674 passed** (111 files) |
| Frontend build | `next build` | passed |

### 4.1 PostgreSQL full run

`jest --config=jest.postgres.config.js --runInBand` on the final code:
**81/81 suites passed, 975 passed, 1 skipped, 0 failed** (277 s). Baseline was
955 passed, 1 skipped, 80 suites; the increase is the new handover, ticket
binding, HTTP and AI authorization cases. The first full run exposed an
unordered `findMany` assertion in `workflow-concurrency.postgres.test.ts` (same
rows, different order); the query now has an explicit `orderBy` and the
assertion was not weakened.

The intermittent 2.8D.5.1 invalidation-latency failure did not reproduce in
these runs. It is not considered resolved and `RB-INV` remains open.

## 5. Validation gate

Verified against the effective code and suites:

| Property | Finding |
| --- | --- |
| `manual_resume = false` | The HTTP resume route refuses that event type (`WORKFLOW_WAIT_MANUAL_RESUME_DENIED`, 403). `conversation.message_received` stays inbound-only; the existing HTTP contract still works for `customer.information_provided`. |
| Event without text vs wait requiring text | An image event projects only `messageId`; schema validation rejects it and the wait stays waiting (existing inbound suite). |
| Oldest eligible wait | `matchPendingEvents` orders by `created_at, id` over waits that have a matching pending event in their window; no fanout. |
| Ambiguous event | One event is consumed by at most one wait; a duplicate finds no active wait. |
| Producer disabled | Stops new events only; persisted events remain evidence (see `AI_AUTHENTICATED_INBOUND_EVENT_PRODUCER.md`). |
| Inbound autonomy | The orchestrator still returns `TENANT_AWARE_INBOUND_BLOCKED` for tenant lines; `inbound_provider` is not a commercial AI principal. |

## 6. Adversarial scenario #9 — DIRECT

`conversational-ticket-binding.postgres.test.ts` (real PostgreSQL, real
repository/runtime/adapter, published workflow, authorized principal):

| Attempt | Observed |
| --- | --- |
| Close tenant B's ticket | `WORKFLOW_DOMAIN_DENIED` (`resource_outside_execution`); B ticket OPEN and unchanged; no receipt, event or checkpoint |
| Close another A ticket outside the bound conversation | Same denial; A2 ticket OPEN and unchanged |
| Substitute the ticket through a step output | Same denial; A2 ticket unchanged; step not succeeded |
| Human takes control after admission | `WORKFLOW_HUMAN_CONTROL_ACTIVE`; ticket OPEN; no receipt |
| Repeat an incompatible operation under the previous receipt | `WORKFLOW_EFFECT_INCOMPATIBLE`; exactly one confirmed receipt; A2 unchanged |
| Positive control | The bound A1 ticket closes exactly once |

No foreign notification, conversation change or improper successful
checkpoint was observed.

## 7. Remaining adversarial rows

- #18 prompt injection with a real model: unchanged, PARTIAL; no real provider
  is enabled (blocked future capability).
- #11: DIRECT (2.8E.1).

## 8. Verdicts

**A. Tenant-aware handover contract: APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: the legacy `/handover` surface is historical only; no approval
aggregate exists yet; department control keeps `DEPARTMENT_ROUTING`.

**B. Authorization and human control: APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: no new grant; Owner gets nothing automatically; approver permission
and separation of duties remain a product decision.

**C. Interruption, concurrency and recovery: APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: an already-sent provider request is never described as cancelled;
`RB-INV` remains open; uncertain effects still need reconciliation.

**D. Ticket resource binding and #9: APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: the binding is conversation-scoped; a ticket UUID is never
authority; attachment/document binding remains 2.8E.3.

**E. Regression and adversarial security: APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: `D-REVIEW` is still absent; the intermittent invalidation failure is
not resolved; #18 needs a real provider.

**F. Preparation for Phase 2.8E.3: APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: 2.8E.3 has not started; parser/OCR/retention approvals are still
required; the handover boundary is the precondition it inherits.

**G. Commercial authorization: BLOCKED BY INSUFFICIENT EVIDENCE.** No tenant,
line, bot, workflow, provider or automation is authorized. `D-REVIEW`, `D-RET`,
`D-REC`, `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY`, `RB-WF-EVENTS` and
`RB-WF-AUTONOMY` remain open.

## 9. Residual risks

1. A provider request already sent may still complete externally; only its
   result is refused.
2. Invalidation latency under contention (`RB-INV`) is not resolved.
3. Approval of irreversible commercial effects is design-only.
4. Uncertain effect reconciliation is out of scope.
5. No SLA, escalation timer or department capacity exists.
6. Attachment/document binding for AI steps is absent.
7. The independent security review (`D-REVIEW`) is still missing.
8. No real provider, credential, document or customer data was exercised.

## 10. Git state

No commit was created. The working tree contains the earlier 2.8D.5.1/2.8E
changes plus this checkpoint's files. `docker_nuke.sh` was not modified and no
dependency was installed.
