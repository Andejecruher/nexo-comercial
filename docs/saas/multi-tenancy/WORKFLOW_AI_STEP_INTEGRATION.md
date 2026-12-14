# Workflow AI Step Integration (Phase 2.8D.3C)

Status: implemented for the bounded MVP. Requires both `workflows_execution`
and `ai_execution` capabilities and a running AI worker; all gates default off.

## 1. One logical step, one child run

`ai_execution` keeps the conversational semantics of ADR-006:

- the workflow execution must carry a persisted, tenant-owned inbound
  `sourceMessageId`; the conversation, citizen and line are derived from that
  message row, never from a UUID in a step output;
- the step config pins `agentId`, `topicId` and `promptId`;
- `AiExecutionAuthorization.admit()` revalidates that the message,
  conversation, citizen, line, agent, topic and prompt agree and that the
  caller's delegation is live;
- the child `AiRun` is linked through
  `workflow_step_executions.ai_run_id`, which is unique and immutable.

A retry of the step never creates another `AiRun`: the link is read first. If
the source message already has a run, it is adopted only when principal, actor,
conversation, citizen, line, agent, topic, prompt and tenant all match, and the
run is not owned by another step. Otherwise the step fails with
`WORKFLOW_AI_EXECUTION_CONFLICT`; `UNIQUE(source_message_id)` is never weakened.

## 2. Coordination without a slot

After the child is admitted the step becomes `waiting` and its attempt is
abandoned. `waiting`:

- holds no running attempt and therefore no per-tenant concurrency slot;
- is not a business wait: no `WorkflowWait` row, no event resume, no trigger;
- is not terminal, but it is never reclaimed while the child is live.

When the child finalizes, `WorkflowAiChildCompletion.settle()` runs in the
child's own transaction and:

- `completed` -> step ready (the next claim reads the child result);
- `failed` -> step failed and the parent execution is reconciled as failed;
- `attempt_uncertain` or deadline -> step uncertain, parent blocked with
  `effect_uncertain`;
- parent already terminal -> a pending child is cancelled; a running child is
  fenced by the live parent check.

`recoverWaitingChildren()` repairs a parent interrupted after the child became
terminal. It never re-runs the child.

## 3. Authority of the child is bounded by the parent

- Principal and actor are the workflow initiator; the child never invents one.
- Tenant and resources come from the persisted parent binding.
- The child deadline is `min(now + admission window, parent deadline)`; it can
  never extend the parent deadline.
- `AiExecutionAuthorization.live()` re-reads the parent execution on every
  model step and tool invocation. A cancelled, revoked, failed or expired
  parent retires the child and blocks new tools.
- Permissions are never copied into the child as a durable snapshot.

## 4. Limits

- At most one `ai_execution` step per workflow (MVP, already enforced by the
  graph validator).
- Maximum 8 model iterations and 8 tool calls per child.
- Output is bounded (32 KiB) and projected as `{ text, aiRunId }`.
- A workflow without a conversational resource cannot execute this step; it can
  still use deterministic steps.

## 5. Evidence

`workflow-ai-domain-effects.postgres.test.ts`:

1. admission of one child, `waiting` with no attempt, one source-message run;
2. fake AI worker completion settles the step to ready atomically;
3. re-claim reads `{ text }` and confirms the checkpoint;
4. finish stores the authorized result.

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
