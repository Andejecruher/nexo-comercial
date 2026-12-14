# Tool invocation lifecycle — Phase 2.8C

Each bound proposal has an invocation ordinal issued by orchestration and a unique `(run_id, invocation_ordinal)` receipt. The provider tool-call ID is only a message-format correlation. Same arguments on two ordinals are separate requests. An identical replay under live authority can return the persisted result; incompatible proposals at a used ordinal are denied.

## Transaction and fencing

1. Lock the run and verify policy, attempt token, state, lease, deadline and current source/configuration.
2. Validate the exact binding and parameters. Write a `blocked` row with a machine-readable reason for known bound denials; unknown/ambiguous bindings emit bounded structured evidence with no model input.
3. For an allowed local adapter, insert the running receipt, apply the domain effect on the same transaction client, and persist its bounded technical result. The receipt and effect commit or roll back together.
4. Recheck time and cancellation before a local result can commit. The run-level lock serializes competing workers and the FK/SQL trigger defends the tool/run relationship. No external effect is started.

The same revalidation applies before model steps, after a provider response and at the historical reply transaction. Cancellation, handover, disabled configuration and stale leases stop subsequent effects. A tool executing under the run lock before a concurrent cancellation wins that lock can commit before cancellation. Cancellation does not reverse committed effects. Provider abort is advisory; a late provider result is discarded by the runtime.

There is no automatic resumption of an abandoned model continuation or automatic forwarding of uncertain external results. No external exactly-once guarantee is provided. `maxIterations`, `maxToolCalls`, duplicate detection, the FSM timeout and database deadline remain distinct. Aggregate budgets, credential resolution and historical audit retention remain later work.

## Abandoned attempts and recovery (Phase 2.8C.1)

`AiRunRecovery.recoverAbandoned` claims expired `running` runs with `FOR UPDATE SKIP LOCKED` and
revalidates the lease after locking, so two workers cannot recover the same execution. Completed
receipts and their effects are preserved untouched. A running receipt with no persisted output is
failed as `abandoned_attempt` and never retried. A foreign attempt token or an output payload on a
running receipt is insufficient evidence and quarantines the whole run as terminal `failed` with
`stop_reason='quarantined_insufficient_evidence'`.

Recovery never resets `attempt_token`, `request_hash`, `max_tool_calls`, `steps`, `deadline`,
`lease_until` or `configuration_digest`, and never returns a terminal run to `pending`
(`AIRunStatus` has no such value). The invocation trigger remains mandatory on `INSERT`; on
`UPDATE` the identity columns are immutable so only the outcome can advance. A stale attempt cannot
commit after recovery: it fails the lease check, writes no effect and no receipt.

`containAbandonedAttempt` applies the same expiry when a duplicate source message arrives, while
preserving the previous execution identity.

<!-- phase-2.8d.3 -->
## Phase 2.8D.3 update

- AI admission is durable: an `AiRun` may exist as `pending` before a worker
  claims it. No `running` row represents unclaimed work.
- `ai_execution` and `domain_tool` steps are integrated behind an injected
  effect runtime. Every operational gate remains off by default.
- Workflow steps can be `waiting` (child/effect in progress, no concurrency
  slot) or `uncertain` (terminal, never retried automatically).
- Domain effects keep a durable receipt in `workflow_step_effects`. A confirmed
  effect is adopted, never repeated; incompatible arguments are rejected.
- The AI worker and dispatcher are not deployed, and no tenant, bot or
  commercial capability was enabled.
- Details: `WORKFLOW_PHASE_2.8D.3_ACCEPTANCE.md`, `AI_DURABLE_EXECUTION_DISPATCH_AND_WORKER.md`,
  `WORKFLOW_AI_STEP_INTEGRATION.md`, `WORKFLOW_DOMAIN_TOOL_AUTHORIZATION.md`,
  `WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN.md`, `WORKFLOW_DOMAIN_EVENTS_AND_RECOVERY.md`.
