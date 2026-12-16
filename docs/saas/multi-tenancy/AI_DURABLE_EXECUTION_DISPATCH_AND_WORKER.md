# AI Durable Execution Dispatch and Worker (Phase 2.8D.3B)

Status: implemented and tested at PostgreSQL level. Not deployed and not
enabled: the production route still has no dispatcher and both gates are off.

## 1. Problem

`AiExecutionProducer` admitted an `AiRun` as `running` and then tried to hand it
to an in-process dispatcher. A crash after the database commit and before the
hand-off left a `running` row that nothing would execute, and the previous
compensation (terminalize on a caught exception) only worked when the process
was alive to catch it.

## 2. Decision: extend `AiRun`, no second intent table

`AiRun` already carries the durable identity of an execution: owner actor,
principal, bound conversation/citizen/line/agent/topic/prompt, configuration
digest, policy identity, correlation id, deadline, lease and attempt token.
Adding another dispatch table would duplicate that identity and create a second
source of truth with no additional guarantee.

The minimal extension is an explicit `pending` state:

```
pending --claim--> running --finalize--> completed | failed | skipped
   |                   |
   +----cancel--------> skipped
   +----deadline------> failed
                       running --lease expired, no invocation--> pending
                       running --lease expired, invocation exists--> failed (attempt_uncertain)
```

Physical rules (migration 95):

- a `pending` row has no `attempt_token` and no `lease_until`;
- a `running` row has both, and `lease_until <= deadline`;
- a claim increments `dispatch_attempts` exactly once;
- a terminal state never returns to a non-terminal state;
- a run that recorded any tool invocation can never return to `pending`.

`UNIQUE(source_message_id)` is untouched, no fictional message is created and
`WorkflowExecution` is never reused to hide an independent AI run.

## 3. Admission

`AiExecutionAuthorization.admit()` performs the same server-side validation as
the immediate path (tenant, membership, permission, capability, gate, resource
binding, configuration digest, principal) and commits the `pending` row instead
of a claimed one. The HTTP producer returns 202 only when:

1. the global AI gate and tenant capability are on;
2. the caller has live delegation and `tenant.ai.execution`;
3. a dispatcher is configured;
4. the admission transaction committed.

`DurableAiExecutionDispatcher.submit()` only verifies that the pending row
exists and optionally wakes an in-process consumer. A failed wake-up does not
lose the run: the worker discovers it from PostgreSQL.

## 4. Worker

`AiExecutionWorker.runOnce()`:

1. expires deadlines and recovers abandoned leases;
2. claims one row with `FOR UPDATE SKIP LOCKED`, a PostgreSQL lease and a fresh
   attempt token, using the shared `TenantWorkScheduler` cursor;
3. rebuilds the scope with `AiExecutionAuthorization.resume()`: live tenant,
   membership, user, permission, capability, gate, configuration digest,
   resource binding and parent workflow status;
4. runs the existing ReAct orchestrator with the claimed scope and the
   authorized tool bindings;
5. persists the bounded model answer and finalizes with a fenced update.

A late worker cannot overwrite a result: `finish` requires the same attempt
token, a live lease and a non-terminal status.

## 5. Crash windows

| Window | Outcome |
| --- | --- |
| Crash before the admission commit | Nothing exists; the client retries. |
| Crash after commit, before 202 | The pending row exists; the worker executes it. |
| Crash after 202 | Same pending row; idempotent replay returns it. |
| Crash after claim, before a tool | Lease expires; the run returns to `pending` with counters preserved. |
| Crash after a tool invocation | Run becomes `failed` / `attempt_uncertain`; it is never replayed from a new model answer. |
| Consumer temporarily unavailable | Work stays pending; a wake-up failure is not an exception-driven loss. |
| Two consumers | Exactly one claim wins; the other sees no work. |

## 6. Limits and non-goals

- No provider is called in tests; a fake provider implements the existing
  `AIProvider` contract.
- No second agent engine exists: the worker drives `AIOrchestrator`.
- The worker is not wired into production in this checkpoint; admission stays
  `503 EXECUTION_CONSUMER_UNAVAILABLE` without a configured dispatcher.
- Aggregate AI quotas remain Phase 2.8F.

## 7. Evidence

- `ai-durable-dispatch.postgres.test.ts` (8): pending admission with no lease,
  exclusive claim under concurrency, end-to-end fake-provider execution,
  replay of one source message, lease recovery preserving counters,
  invocation evidence preventing replay, pending cancellation, deadline.
- `ai-execution-producer.postgres.test.ts` (21): HTTP admission now asserts a
  `pending` row, default deny, foreign resources and payload rejection.
- `workflow-ai-domain-effects.postgres.test.ts`: child admission, deferral and
  completion settlement inside a workflow.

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

<!-- phase-2.8d.5.1 -->
## Phase 2.8D.5.1 update

- The AI dispatch cursor is now the `ai` row of the partitioned
  `tenant_work_scheduler` `(tenant_id, work_class)`; it no longer interferes
  with outbox, bulk or workflow rotation.
- `DurableAiExecutionDispatcher` is wired into the tenant AI execution producer
  only when `AI_EXECUTION_WORKER_ENABLED` is declared. It verifies the pending
  owned run and optionally wakes an in-process consumer; it never creates or
  compensates work.
- `AiExecutionWorker` can be started by `WorkflowConsumerRuntime` behind
  `AI_EXECUTION_WORKER_ENABLED` **and** `TENANT_PRIVATE_AI_EXECUTION_ENABLED`.
  Defaults remain off; no worker was deployed and no provider was called.
- Mixed-version workers are incompatible after migration 97 (coordinated
  upgrade required).
