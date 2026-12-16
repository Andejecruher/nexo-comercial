# Job Recovery and Reconciliation

**Phase:** 2.7G.1
**Status:** Policies implemented; administrative recovery of uncertain work remains blocked.
No tenant is enabled and no commercial authorization is implied.

## 1. Scope and principles

This document defines the transversal contract for recovering durable work. It
does not create a universal job administrator.

1. **The domain keeps authority.** A recoverer can only ask a domain service to
   re-evaluate; it cannot write arbitrary states into every table.
2. **Recovery is not a new intention.** If the original intention is
   recoverable, it is reused. A new intention is never invented by recovery.
3. **Uncertain is terminal until evidence exists.** An uncertain external
   result is never sent back to `pending`, never re-sent and never marked
   successful without evidence.
4. **Terminal states stay terminal.** `succeeded`, `failed`, `blocked`,
   `deferred` and `uncertain` are not resurrected automatically.
5. **Owner, actor and resource are re-read.** A durable context, brand,
   idempotency key or JWT claim is not an authorization.
6. **Evidence over inference.** A phone number, a name, an approximate date or
   an actor alone never identifies an effect.

## 2. Result classification

| Class | Meaning | Allowed transition |
| --- | --- | --- |
| `failed_before_effect` | The domain refused or failed before any effect | Retry by the owning domain, same intention |
| `local_effect_persisted` | The effect is committed locally (message + Outbox intent, ticket state) | Finish as succeeded; never repeat |
| `external_effect_accepted` | The provider accepted (wamid persisted) | Finish from durable evidence |
| `external_result_uncertain` | An attempt may have happened but no durable answer exists | **Quarantine**: no automatic recovery, no resend |
| `temporarily_blocked` | Admission, rate limit, concurrency or capability refusal | Defer with bounded attempts, same intention |
| `revoked` | Authorization or execution was revoked | Stop; never auto-reactivate |
| `terminal` | Definitive end | No transition |

## 3. Durable effect identity

Before recovering, the following must be provable from persisted rows:

- owner tenant and membership;
- job id and item id;
- original actor;
- target resource (for example, the exact ticket id);
- operation;
- idempotency key;
- original intention and persisted result;
- external identity (`wamid`, provider id) when it exists.

`ConversationBulkItem.result.intent` now stores the target of a `close_tickets`
effect **before** the effect is produced (`{intent:{operation,ticketId}}`).
Recovery reads that intent and never resolves `getActiveTicketByConversation`
again: a replacement ticket in the same conversation is a different target.

For `send_message`, the identity is the deterministic idempotency key
`bulk-<itemId>` (tenant-scoped in the messages/outbox partitions). A replay
cannot create a second message or a second Outbox intent.

## 4. Automatic recovery inventory

| Mechanism | Safe automatically | Evidence |
| --- | --- | --- |
| Inbox lease recovery | Yes, through the persisted execution boundary | `INBOX_EXECUTION_BOUNDARY.md` |
| Inbox parking reactivation | Yes, bounded and revalidated | `parked_until` / `park_count`, capability and ownership re-read |
| Outbox send-attempt fence | Yes: an attempt without a provider id is quarantined as uncertain instead of resent | `sendAttemptedAt` / `sendAttemptToken` |
| Campaign pre-send revalidation | Yes: refuses on revoked/uncertain | `CAMPAIGN_EXECUTION_AND_OUTBOX.md` |
| Bulk lease expiry | Yes: `running` past the lease becomes `uncertain`, never replayed | `conversation-bulk.repository.ts` `expireLeases` |
| Bulk attempt fencing | Yes: a late writer cannot finish after reassignment | `attemptToken` (migration 88) |
| Export watchdog | Yes: a timed-out processing job is marked failed | `ExportJobService.reconcile` |
| Rate-limit / bucket cleanup | Yes: only fully refilled, inactive buckets | `RATE_LIMIT_COUNTER_LIFECYCLE.md` |

Uncertain work is **not** in this table.

## 5. Administrative recovery

No product policy exists yet for replaying or reconciling an uncertain item
(who may do it, with which permission, what result is acceptable). The boundary
remains **blocked**. The verifiable manual procedure is:

1. Read the item, its job, its intent and the domain evidence (ticket state,
   message with the idempotency key, Outbox row and wamid).
2. Never mutate the item to `pending` without recording the evidence and the
   reason.
3. If the intent target is already in its final state, the item can be marked
   succeeded with the evidence.
4. If the target is unchanged and the operation is safe to repeat, the domain
   service re-executes the same intention.
5. If the target changed or the external result is unknown, keep it uncertain.

This procedure must be audited (`actor`, `reason`, `correlationId`, before and
after state) when an administrative surface is eventually implemented. A
platform administrator is not authorized by being an administrator: the domain
permission and tenant scope still apply.

## 6. Uncertain reconciliation

Valid evidence, in order of strength:

1. a persisted provider id (`wamid`) or authenticated webhook;
2. a durable result recorded before the crash;
3. a verifiable provider response, only when the real contract allows it;
4. a verifiable local effect (message idempotency key, ticket state).

There is no invented provider API that resolves any uncertain result. A
reconciliation based only on phone number or time is rejected.

## 7. Campaigns (SI-10)

`CampaignExecution` has one execution per campaign
(`uq_campaign_executions_tenant_idempotency`) and the guard honours `revoked`.
There is no operator surface to revoke, and no audited tool to reconcile an
uncertain recipient. Both remain **blocked**: implementing a revoke button
without a product policy for pending intents, in-flight sends and re-execution
would be a half-feature. What is guaranteed today:

- a revoked execution is never automatically reactivated, even if permissions
  are restored;
- uncertain recipients are quarantined and never resent;
- restoring permissions does not resume the execution.

## 8. Bulk recovery

- `send_message`: reuse the item identity and the deterministic key; never
  duplicate `Message` or `OutboxEvent`; never replay uncertain.
- `close_tickets`: reuse the persisted ticket intent; if it is closed, finish
  with evidence; if it is still open, close exactly it; never touch another
  ticket; preserve the ticket FSM and do not duplicate notifications.
- `blocked` stays terminal: no automatic recovery when a capability is
  re-enabled.
- A commercial exclusion registered after enqueue blocks the send at execution
  time (`Exclusión comercial vigente`), and recovery cannot bypass it.

## 9. Inbox recovery

Preserved: the common execution boundary, parking (`parked_until`,
`park_count`), ownership revalidation, active tenant, capability, authenticated
line and idempotency. Authentic pending events are never deleted, and parked
events are never silently purged: they are moved to `dead_lettered` with an
explicit reason and keep their owner.

## 10. Exports

Distinguished states: file not created, file created without metadata, metadata
without file, file available, token consumed, URL issued. The worker now
re-reads the requesting actor's current authorization before generating any
file or credential; a revoked actor produces no private artifact. Private
tenant exports remain blocked (no product contract).

## 11. Evidence

- `tenant-bulk-actions.postgres.test.ts`: close_tickets recovery by target
  identity (a replacement ticket stays open), attempt-token fencing, exclusion
  bypass blocked.
- `bulk-claim.multiprocess.postgres.test.ts`: two real processes claim
  disjoint items; a late writer in another process cannot finish after
  reassignment.
- `export-processor.service.test.ts`: revoked actor produces no file.
- `export.routes.test.ts`: no new credentials after authorization loss.

## 12. Residual risks

- Uncertain bulk/campaign items remain quarantined until an administrative
  product policy exists.
- The manual procedure in §5 is documented, not exposed as a UI.
- A provider webhook that never arrives leaves a result uncertain (safe
  direction, not resolved).

## Phase 2.7H (final)

No runtime behavior changed in 2.7H for this area. Final regression: two
integral PostgreSQL runs, 2029 unit/integration tests and 40/40 multiprocess
repetitions green. Open policy items are consolidated in
`COMMERCIAL_ROLLOUT_BLOCKERS.md`; technical status in
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.

---

## Phase 2.8F.4 status (2026-12-15)

Phase 2.8F.4 adds the external-effect reconciliation record and the uncertain-reservation resolution path. It does not add automatic retry, resend or compensation: recovery of the effect itself is still a human, evidence-bound decision.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.
