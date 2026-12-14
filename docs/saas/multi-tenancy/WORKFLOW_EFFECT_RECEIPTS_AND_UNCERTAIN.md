# Workflow Effect Receipts and Uncertain Outcomes (Phase 2.8D.3E/F)

Status: implemented for local tenant domain effects. No reconciliation UI.

## 1. Effect identity

One logical effect is identified by:

```
(execution_id, step_id, operation, invocation_ordinal)
```

The receipt additionally stores tenant, step execution, resource identity,
canonical request hash, attempt token, status, result and result hash.

- A retry keeps the same identity.
- Different arguments under the same identity are rejected as incompatible.
- A confirmed receipt is never re-applied by a new attempt.
- `invocation_ordinal` exists for future multi-invocation steps; the MVP uses 1.

## 2. Statuses

| Status | Meaning | Automatic retry |
| --- | --- | --- |
| `running` | the effect transaction is in progress | no row is visible after commit |
| `confirmed` | effect, receipt and domain events committed | never |
| `uncertain` | the effect may have happened, the result is not verifiable | never |
| `incompatible` | same identity, different arguments | never |

`uncertain` is terminal for the step. It never returns to `pending`, never
counts as success, never proves the effect did not happen and never enables a
dependent step. The parent execution becomes `blocked` with `effect_uncertain`.
A future authorized reconciliation (2.8D.4+) is the only way forward; none is
implemented here.

## 3. Atomicity

In one PostgreSQL transaction the runtime:

1. locks the attempt, step and execution and rechecks token, lease, status and
   deadline;
2. re-reads live actor authority and domain permissions;
3. looks up the effect identity (adopt confirmed / reject incompatible);
4. inserts the `running` receipt with the claiming attempt token;
5. executes the domain adapter with the same transaction client and the
   transactional notifier;
6. rechecks that the lease is still alive;
7. confirms the receipt with the bounded result.

If the lease was lost after the effect, the transaction throws: the effect and
the receipt roll back together. There is no claim of atomicity between
PostgreSQL and an external provider.

The workflow checkpoint is a later transaction. A crash between them leaves a
confirmed receipt; recovery adopts it and never repeats the effect.

## 4. Recovery matrix

| Case | Behaviour |
| --- | --- |
| A. Crash before the operation | Receipt absent; recovery re-executes under a new attempt. |
| B. Local rollback | Receipt absent with the effect. |
| C. Effect and receipt confirmed | Adopted by identity and request hash. |
| D. Receipt confirmed, checkpoint missing | Adopted; step checkpoint written on the next claim. |
| E. Crash after checkpoint | Step terminal; never re-claimed. |
| F. Ambiguous result | `uncertain`; no retry, no dependents. |
| G. Incompatible replay | Rejected permanently. |
| H. Lease lost | Late confirmation is fenced; the receipt cannot be overwritten. |
| I. Obsolete worker | Attempt token mismatch; no effect, no confirmation. |
| J. Child completed, parent interrupted | `recoverWaitingChildren()` settles the parent from the child. |
| K. Two recoverers | `FOR UPDATE SKIP LOCKED`; one wins. |
| L. Revocation during recovery | Live authority check denies before a new effect. |

Budgets, deadline and counters are never reset by recovery.

## 5. Fencing

The receipt records the attempt token. The guard trigger makes the identity
immutable and forbids reviving a settled receipt. The workflow attempt token
and the child `AiRun` attempt token are distinct: a valid token in one structure
cannot authorize an effect in the other. The step link is one-to-one and
immutable, so two tokens cannot own the same logical effect.

Fencing in PostgreSQL does not cancel an in-flight external operation. For
local operations the transaction rollback is the guarantee; for external ones
the outcome is `uncertain`, not success.

## 6. Compensation contract

Distinct concepts, not interchangeable:

- **rollback**: the transaction did not commit;
- **retry**: a new attempt of the same logical effect;
- **receipt recovery**: confirm or adopt an already committed effect;
- **reconciliation**: an authorized human decision about an uncertain effect;
- **compensation**: a NEW domain operation with its own authority, identity and
  evidence.

Confirmed mutations are never automatically undone because a later step
failed. No inverse operation is invented for a tool without a compensation
contract. Commercial compensation remains pending.

## 7. Evidence

`workflow-ai-domain-effects.postgres.test.ts`: receipt + effect commit,
adoption after a simulated crash, incompatible replay, uncertain settlement.

<!-- phase-2.8d.3.1 -->
## Phase 2.8D.3.1 update

- The AI worker now renews its lease with a fenced PostgreSQL update at one
  third of the lease. The heartbeat never extends the deadline, never resets
  budgets and never restores revoked authority; failure aborts local work.
- Real independent Node processes verify exclusive AI claim, crash after claim,
  prolonged calls, killed workers, late writers, cancellation, revocation and
  deadline behavior.
- Independent processes also verify domain-effect recovery: no duplicate
  mutation after a crash between the confirmed receipt and the workflow
  checkpoint, and a late writer is fenced.
- Ticket domain events are written in the same transaction as the domain effect
  and the receipt through the transactional notifier; the outbox relay
  publishes after commit.
- Fairness across work classes is still **not measured**. The invalidation
  latency under full load was reproduced and classified as environment/load
  contention, not a data-integrity defect; authoritative checks still deny
  revoked operations.
- All gates remain off. No tenant, bot, workflow or external tool was enabled.
- Detail: `WORKFLOW_PHASE_2.8D.3.1_STABILITY_AND_ACCEPTANCE.md`,
  `AI_WORKER_LEASE_HEARTBEAT_AND_FENCING.md`,
  `WORKFLOW_DISTRIBUTED_EFFECT_RECOVERY_VERIFICATION.md`.
