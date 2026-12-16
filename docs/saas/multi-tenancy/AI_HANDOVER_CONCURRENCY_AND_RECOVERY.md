# Handover Concurrency and Recovery (Phase 2.8E.2)

**Date:** 2026-12-14 · **Branch:** `develop` · No gate enabled.

This document records how concurrent control changes, in-flight work and
recovery are settled. PostgreSQL row locks and fencing are the only mutual
exclusion; no decision depends on an in-memory lock.

---

## 1. Lock order

The established order is preserved:

```
workflow execution → wait → step/attempt
conversation → conversation_meta → assignment
```

`returnControlToAutomation` locks the conversation and then its meta row.
`applyAssignmentInTransaction` now locks the conversation before touching
assignments (previously it only checked ownership with a plain read, which let
two concurrent assignments both leave an active row). `transferToDepartment`
already locked the conversation.

A transaction that follows the order can wait; a transaction that contradicts
it would deadlock. No new path contradicts it.

## 2. Race outcomes

| Race | Winner | Guarantee |
| --- | --- | --- |
| Two operators assign the same conversation | Last committed assignment | Exactly one active `Assignment`; `assignedUserId` equals it. |
| Two operators return control | First committed transition | One audit row, one realtime event; the second returns `changed: false`. |
| Handover vs AI admission | Whoever commits first decides the next boundary | The AI admission re-reads attendance/handover under lock; no effect after a committed handover. |
| Handover vs tool execution | Handover committed before the effect transaction's control read | The effect is denied before a receipt; a receipt already confirmed is adopted, never repeated. |
| Handover vs inbound resume | Handover | The wait and event stay untouched; no checkpoint. |
| Handover vs manual resume | Handover | 423, no event written, wait still waiting. |
| Handover vs ticket close | If the ticket effect committed first, it stands as evidence | No rollback of a confirmed effect; later steps are blocked. |
| Cancel vs return control | Cancel of the execution is independent of conversational control | Returning control never revives a cancelled execution. |
| Revocation vs transition | Revocation | The transition fails closed; no partial state. |
| Stale worker vs control change | Control change | The worker's lease or live control check fences it; a late result cannot recover authority. |

"Winner" means the transaction whose commit is observed first. It never means
that the loser's already-confirmed external effect is undone.

## 3. In-flight operations

| Operation | Authorization point | After handover |
| --- | --- | --- |
| Long model call | Before the call; revalidated after it returns | The response is not adopted; the next boundary retires the run. The provider request is not claimed cancelled. |
| Pending AI step | Child admission and claim | Not claimed, or abandoned with `authority_changed`. |
| Running AI step | Every `nextStep`/`revalidate` | Guard reads live control; the run is retired. |
| Tool invocation | `invoke` inside its transaction | Live configuration fails; no new tool call. An existing receipt is replayed only if identical. |
| Domain transaction | Inside the effect transaction before the receipt | `WORKFLOW_HUMAN_CONTROL_ACTIVE`; the receipt and effect roll back together. |
| Checkpoint | Fenced by attempt token/lease | A late writer is fenced; a confirmed receipt is adopted. |
| `WorkflowWait` | Before event consumption | Contained; no deadline extension. |
| Inbound resume | Same | Contained. |

A confirmed effect is never reverted. An uncertain effect is never resent: it
requires operator reconciliation. A late result never regains a lost lease,
token or control.

## 4. Return of control and recovery

Returning control is a single transaction and is idempotent. If the process
crashes before commit, nothing changed; if it crashes after commit, the audit
row and the realtime outbox event are already durable and a replay returns
`changed: false`.

It never:

- resumes a wait or workflow;
- revives a `pending`, `uncertain`, `blocked` or terminal execution;
- reuses an attempt token or lease;
- extends a deadline;
- creates an `AiRun`;
- grants a permission or enables a gate.

Pending inbound events are parked (`rejected`, `human_control_returned`) in the
same transaction, so a later return cannot replay messages received while a
human was in control. A **new** message after the return may satisfy a wait that
is still active and unexpired; that is normal inbound operation, not a replay.

## 5. Evidence

| Guarantee | Test |
| --- | --- |
| Concurrent assignment leaves one active row | `workflow-waits.postgres.test.ts` |
| Concurrent returns produce one transition/audit/event | same |
| Closed/inconsistent/foreign control fails without mutation | same |
| Inbound and manual resume contained | same |
| Return parks old events and never replays them | same |
| `domain_tool` blocked after handover, no receipt | `conversational-ticket-binding.postgres.test.ts` |
| Claim/resume refused after attendance/handover change | `ai-execution-authorization.postgres.test.ts` |
| Late model response after handover produces no tool call | same |
| HTTP authorization, audit and durable event | `tenant-messaging-http.postgres.test.ts` |

## 6. Limits

- A provider call already sent cannot be cancelled; only its result can be
  refused.
- Invalidation is not the authority: every boundary re-reads PostgreSQL.
  `RB-INV` (latency under contention) remains open.
- No multi-process handover test exercises a real provider; the fake provider
  is deterministic.
- Uncertain effects still require a future reconciliation contract.
