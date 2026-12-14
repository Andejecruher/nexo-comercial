# Workflow Execution and Recovery Contract (Phase 2.8D.0)

**Status:** design only. No execution, step, attempt, wait, recovery job or migration is created.

**Companions:** [engine architecture](WORKFLOW_ENGINE_ARCHITECTURE.md),
[ownership and versioning](WORKFLOW_OWNERSHIP_AND_VERSIONING_DESIGN.md),
[authorization and triggers](WORKFLOW_AUTHORIZATION_AND_TRIGGER_POLICY.md),
[security and test matrix](WORKFLOW_SECURITY_AND_TEST_MATRIX.md).

---

## 1. Three identities that must never be conflated

| Identity | Answers | Lifetime | Mutation |
| --- | --- | --- | --- |
| **Workflow execution** | "One logical workflow run for a tenant, version and trigger" | From admission to terminal | State advances; identity immutable |
| **Step execution** | "One logical node of this workflow run" | From first scheduling to terminal | State advances; terminal result preserved |
| **Step attempt** | "One worker's try at that step" | From claim to lease expiry/terminal | Attempt-scoped; a new try gets a new token |

A retry is a **new attempt of the same logical step**. It is never a new step execution, never a new
workflow execution and never a reason to reset budgets.

---

## 2. Execution state machine

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> running: first claim
  pending --> blocked: precondition false at admission
  pending --> cancelled: cancel before claim
  running --> waiting: durable wait persisted
  running --> succeeded: finish(succeeded)
  running --> failed: terminal error
  running --> blocked: authority revoked
  running --> cancelled: cancel observed
  running --> uncertain: external effect unresolved
  waiting --> running: matching event or resume
  waiting --> failed: wait deadline
  waiting --> cancelled: cancel
  waiting --> blocked: authority revoked
  succeeded --> [*]
  failed --> [*]
  cancelled --> [*]
  blocked --> [*]
  uncertain --> [*]
```

### 2.1 Transition table

| From | To | Condition | Side effects |
| --- | --- | --- | --- |
| `pending` | `running` | Step claimed, authority revalidated | `started_at`, first step |
| `pending` | `blocked` | Version disabled, tenant/policy revoked before claim | Terminal reason |
| `pending` | `cancelled` | Explicit cancel, no effect yet | Terminal reason |
| `running` | `waiting` | `wait_for_event` persisted | Wait row, no worker held |
| `running` | `succeeded` | `finish` with success | Output, `finished_at` |
| `running` | `failed` | Terminal error, attempts exhausted | `error_class`, `finished_at` |
| `running` | `blocked` | Authority/invalid state | `stop_reason`, `finished_at` |
| `running` | `cancelled` | Cancel observed at boundary | `finished_at` |
| `running` | `uncertain` | External attempt without reference | Quarantine |
| `waiting` | `running` | Matching event consumed | Resume from checkpoint |
| `waiting` | `failed` | Wait deadline without event | Terminal reason |
| `waiting` | `cancelled` | Cancel observed | Terminal reason |
| `waiting` | `blocked` | Authority revoked | Terminal reason |

Rules:

- `succeeded`, `failed`, `cancelled`, `blocked`, `uncertain` are terminal and never return to
  `pending` or `running` automatically.
- `uncertain` requires an explicit, audited operator decision. There is no automatic reactivation.
- A wait is not `running`; occupying a worker or a transaction during a wait is forbidden.

---

## 3. Step state machine

| From | To | Condition |
| --- | --- | --- |
| `pending` | `running` | Attempt claimed |
| `pending` | `running` | Retry after an abandoned attempt (new token) |
| `pending` | `blocked` | Step cannot be authorized |
| `running` | `waiting` | Step type is `wait_for_event` |
| `running` | `succeeded` | Result + receipt committed |
| `running` | `failed` | Attempts exhausted / permanent error |
| `running` | `quarantined` (attempt) | Ambiguous evidence; step becomes `uncertain` |
| `waiting` | `succeeded` | Event consumed, output checkpointed |
| `waiting` | `failed` | Timeout |
| any non-terminal | `cancelled`/`blocked` | Revocation |

A step execution keeps its final `output` across attempts. A retry does not erase a confirmed
result; if a result exists, the step is not retried.

---

## 4. Attempt state machine

| State | Meaning | Terminal |
| --- | --- | --- |
| `running` | Lease held by a worker | No |
| `completed` | Effect and receipt committed | Yes |
| `failed` | Attempt failed; retry allowed while budget remains | Yes for this attempt |
| `blocked` | Authorization/domain denial; no effect | Yes for this attempt |
| `abandoned` | Lease expired; no confirmed effect | Yes for this attempt; step may retry |
| `quarantined` | Ambiguous evidence; no auto-retry | Yes; operator review |

Attempt identity (`attempt_token`, `attempt_no`, `request_hash`, `step_execution_id`) is immutable.
A late writer with an old token cannot complete, overwrite a result or create a receipt.

---

## 5. Execution identity contract

| Field | Source | Immutable | Notes |
| --- | --- | --- | --- |
| `id` | Server-generated | Yes | UUID |
| `tenant_id` | Server-resolved | Yes | Composite ownership |
| `definition_id` / `version_id` / `definition_hash` | Published version | Yes | Pin |
| `principal_kind` | Server-set (`human_initiated` in MVP) | Yes | Never from payload/model |
| `actor_user_id` | JWT/session | Yes | Null only for autonomous (blocked) |
| `trigger_kind` / `trigger_id` | Server-verified trigger | Yes | `manual` in MVP |
| `idempotency_key` | Server-scoped client key | Yes | Unique per tenant |
| `request_hash` | Normalized request | Yes | Replay/conflict detection |
| `correlation_id` | Server or bounded client value | Yes | Trace |
| `deadline` | Server policy at admission | Yes | Never reset |
| `budget_steps` / `budget_depth` | Server policy | Yes | Never reset |
| `input` / `input_hash` | Validated input | Yes | Immutable snapshot |

### 5.1 Replay identity per trigger

| Trigger | Replay identity |
| --- | --- |
| `manual` | `(tenant, idempotency_key)` + request hash; or `(tenant, source_message_id, workflow_version)` for a message-driven manual run |
| `inbound_message` (blocked) | `(tenant, line, provider_event_id)` |
| `scheduled` (blocked) | `(tenant, schedule_id, scheduled_slot)` |
| `domain_event` (blocked) | `(tenant, event_id, subscription_id)` |
| `workflow_requested` (blocked) | `(tenant, parent_execution, parent_step, child_index)` |

A phone number, a workflow name or a timestamp is not an execution identity. An idempotency key is
never shared between tenants.

### 5.2 Deadline and budgets

- Deadline is absolute and persisted at admission; every attempt checks
  `deadline > clock_timestamp()`.
- `budget_steps` bounds step executions; `steps_used` is monotonic.
- `budget_depth` bounds chained workflows; the MVP allows at most 2 and the child is blocked.
- Recovery, replay and resumption never increase a budget, extend a deadline or reset
  `steps_used`.
- AI provider quotas (tokens/cost) are **Phase 2.8F** and are not designed here.

---

## 6. Step identity and idempotency

| Field | Rule |
| --- | --- |
| `execution_id` + `step_id` | Unique logical step |
| `step_type` | Immutable, from the published graph |
| `input_hash` | Hash of the resolved, ordered input |
| `attempt_no` | Monotonic within the step |
| `attempt_token` | Random UUID per attempt |
| `request_hash` | Hash of the exact authorized request |
| `lease_until` | PostgreSQL clock |
| `receipt` | Persisted effect evidence |
| `result` | Bounded output snapshot |
| `external_reference` | Future external effect proof |

A duplicate claim with the same `request_hash` is idempotent. A different `request_hash` for the
same `attempt_no` is an invocation conflict and is denied. A different `attempt_no` is a legitimate
retry only when the prior attempt is terminal and the budget allows it.

---

## 7. AI step integration with `AiRun` and `AiToolCall`

### 7.1 What is reused

An `ai_execution` step must use the existing runtime and boundary:

- admission through `AiExecutionAuthorization.start`;
- `ToolRunner` + `AiExecutionAuthorization.invoke` for every tool call;
- `AiToolCall` receipts, request hashes and fencing;
- live delegation, capability, gate and resource binding;
- `AiRunRecovery` semantics for abandoned AI attempts.

The workflow engine must **not** reimplement the ReAct loop, provider calls, tool schemas or the
tenant adapters.

### 7.2 Verified physical constraint

`ai_runs.source_message_id` is `UNIQUE`, and both admitted principals require it `NOT NULL`. That
makes the source message the replay identity of an AI run. Consequences:

- **A workflow execution that wants two `ai_execution` steps anchored on the same source message
  cannot create two `AiRun` rows.** The second insert violates the unique constraint.
- Anchoring every AI step on a synthetic message is forbidden: it would corrupt conversation
  history and replay identity.
- Anchoring on the same message and reusing one `AiRun` is only valid while that run is running; a
  completed run cannot be extended.

### 7.3 Proposed MVP rule

**At most one `ai_execution` step per workflow execution, and only when the trigger supplies a real,
coherent inbound message.** The step reuses that message's `AiRun` identity, or creates the single
`AiRun` for it. Additional AI steps are a future extension.

If a later product requirement needs multiple AI steps, the extension must be explicit and
reviewed, for example:

- a new principal/trigger branch (`workflow_step`) with its own coherence rule and unique identity
  `(workflow_execution_id, step_execution_id)`, plus an additive uniqueness scope on `ai_runs`;
- or a workflow-level `AiRun` that hosts a bounded multi-step conversation, with the workflow
  steps delegating to it rather than creating runs.

Both options change migration-91 invariants and require their own ADR. **Do not** make
`source_message_id` nullable for `human_initiated` and do not add a synthetic message.

### 7.4 Shared deadline and budget

- The AI step inherits the workflow deadline; `AiRun.deadline = min(workflow.deadline,
  aiStepDeadline)`.
- `AiRun.max_steps` and `max_tool_calls` come from the AI policy, bounded by the workflow's
  remaining budget.
- A workflow retry of an AI step never resubmits a model response that may have been produced. The
  AI run is recovered/quarantined exactly like 2.8C.1.

### 7.5 Non-AI steps

Non-AI steps do **not** create `AiRun` or `AiToolCall`. Their receipt lives in
`workflow_step_attempts`. Forcing a domain operation into `AiToolCall` would misrepresent it as an
AI invocation and would require a fake run.

---

## 8. Shared tool authorization frontier

### 8.1 Requirement

A workflow must not execute an operation that the same principal would be denied through the AI or
HTTP consumer. There must be **one** authorization implementation, not a second privileged runner.

### 8.2 Pipeline (identical for AI and workflow)

| # | Check | Source |
| --- | --- | --- |
| 1 | Tenant active | `tenants.status` |
| 2 | Principal valid | actor + membership + user active |
| 3 | Delegation live | re-read permissions in the same transaction |
| 4 | Capability on | `tenant_capabilities.ai_execution` (and future workflow capability) |
| 5 | Global gate on | `TENANT_PRIVATE_AI_EXECUTION_ENABLED` / future workflow gate |
| 6 | Execution valid | workflow execution `running`/`waiting`, lease/attempt valid |
| 7 | Version pinned | `workflow_versions.status = published`, hash matches |
| 8 | Step authorized | step type + closed operation catalog |
| 9 | Resource bound | tenant, conversation, citizen, line or document match |
| 10 | Schema valid | bounded JSON Schema subset |
| 11 | Specific permission | per-operation permission set |
| 12 | Domain state | FSM, ticket, consent, quota |
| 13 | Deadline/lease | PostgreSQL clock |
| 14 | Idempotency | persisted request hash |
| 15 | Receipt + effect | one transaction |

### 8.3 Adaptation boundary

- If the current code is coupled to `AiRun`, add a **thin facade** that accepts a verified
  execution identity and delegates to the same permission/capability/resource checks. It must not
  copy the checks into a new class with different logic.
- For domain operations already covered by `TenantDomainAdapter`, reuse it with a workflow binding
  (tenant, actor, conversation, citizen, line) built from the execution, never from the payload.
- For operations that are not conversational (future document/quotation), the adapter must be
  designed with its own resource binding; it cannot reuse conversation fields as if they existed.

### 8.4 Forbidden

- A second `ToolRunner` with broader privileges.
- A workflow-only operation catalog that includes operations forbidden to the same principal
  elsewhere.
- Passing the model's tool name or operation as authority.
- Persisting a permission snapshot as a permanent grant.

---

## 9. Atomicity and domain events

### 9.1 Verified 2.8C.1 contract

`AiExecutionAuthorization.invoke`:

1. locks the live run and reconstructs configuration;
2. resolves the exact binding and validates parameters;
3. inserts the `AiToolCall` receipt with `request_hash` (identity immutable);
4. executes the tenant adapter **inside the same transaction**;
5. re-checks the lease and deadline; a lost lease throws and rolls back effect + receipt;
6. completes the receipt with the result.

`TenantDomainAdapter` is constructed with the transaction client. `TicketService` is constructed
without the realtime notifier, so it takes the in-transaction path. `tagCitizen` is implemented
directly on the transaction client because the legacy repository opened its own transaction.

### 9.2 Confirmed behavioral divergence (not a confirmed defect)

`TicketService.emitTicketEvent` writes **nothing** when no notifier is wired
(`ticket.service.ts:229-231` and `:990`). The AI tenant adapter deliberately omits the notifier to
keep the effect and receipt atomic. Therefore ticket changes made by an AI run do not emit the
durable realtime/outbox event that HTTP ticket routes emit.

This is a real difference, not a vulnerability, and AI execution is disabled. It matters for
2.8D.3: a workflow that closes a ticket may need downstream notifications that are currently absent.
**Do not claim this is a confirmed defect without a product requirement.** The safe design is:

- persist the domain effect and a durable event **in the same transaction** (outbox row), so no
  external publication happens before commit;
- publish after commit through the existing relay;
- never claim atomicity for the external delivery itself.

### 9.3 Event rules

- Local effect + receipt + durable event commit together.
- An external effect is never published before commit.
- An external call cannot be made atomic with PostgreSQL; it is either confirmed with a reference or
  quarantined as uncertain.
- Consumers must be idempotent by event identity.
- The notifier-absent path is acceptable only for effects that require no downstream event; that is
  a per-operation decision, not a global one.

---

## 10. Step scheduling contract

### 10.1 Claim (conceptual SQL)

```sql
WITH eligible AS (
  SELECT a.id
  FROM workflow_step_attempts a
  JOIN workflow_step_executions s ON s.id = a.step_execution_id
  JOIN workflow_executions e ON e.id = s.execution_id
  WHERE a.status = 'running'
    AND a.lease_until <= clock_timestamp()
    AND e.status IN ('pending','running')
    AND e.deadline > clock_timestamp()
  ORDER BY e.created_at, s.step_id
  FOR UPDATE OF a SKIP LOCKED
  LIMIT $1
)
UPDATE workflow_step_attempts a
SET attempt_token = gen_random_uuid(),
    lease_until = clock_timestamp() + make_interval(secs => $2),
    claimed_by = $3,
    claimed_at = clock_timestamp()
FROM eligible
WHERE a.id = eligible.id
RETURNING a.id, a.attempt_token;
```

The real implementation will create a new attempt row rather than update in place when the prior
attempt is terminal. The invariant is: **new attempt ⇒ new token; old token is fenced.**

### 10.2 Revalidation at claim

Claiming is not authorization. Immediately before the effect, the runtime re-reads:

- execution state and version hash;
- tenant status and membership;
- permission and capability;
- gate;
- policy/trigger state (future);
- resource ownership and domain state;
- deadline and budget;
- idempotency record.

Any false condition moves the execution to `blocked`/`cancelled` and produces no effect.

### 10.3 Fairness

Do not assume outbox fairness proves workflow fairness. The first implementation must include a
two-tenant fairness test. The cursor-sharing vs work-class-partition decision is recorded in
`WORKFLOW_ENGINE_ARCHITECTURE.md` §6.2.

---

## 11. `wait_for_event` contract

| Field | Rule |
| --- | --- |
| Wait identity | `(tenant, execution, step)` unique |
| Event class | Closed enum |
| Correlation | Server-derived; never phone/name alone |
| Deadline | Absolute; bounded |
| State | `waiting` → `consumed` / `expired` / `cancelled` |
| Consumption | Idempotent by event id; consumed once |
| Duplicate event | Ignored after consumption |
| Late event | Rejected as expired, never applied to a terminal execution |
| Event before wait | Parked durably and matched when the wait row appears, or rejected; the mechanism must be deterministic and tested |

Resumption:

- rebuilds authority from persisted state;
- revalidates tenant, principal, policy, binding, resource, capability and gate;
- never resets deadline, budget or step count;
- never resumes by phone/name match or by "the only waiting execution".

The MVP does not enable private inbound provider events. A wait may only be resumed by an event
class whose producer is approved and enabled (none in 2.8D.0).

---

## 12. Recovery and reconciliation

| Evidence | Classification | Action |
| --- | --- | --- |
| Step `pending`, no attempt | Not started | Schedule |
| Attempt `completed` + receipt | Confirmed local | Reuse result; never repeat |
| Attempt `running`, lease expired, no receipt | Abandoned before effect | New attempt with new token |
| Attempt `running`, receipt exists, no terminal step | Pending receipt | Reconcile from receipt; complete or fail without repeating |
| External reference present | Confirmed external | Reconcile by reference |
| External attempt, no reference | Uncertain | Quarantine; no auto-resume |
| Step terminal | Terminal | Preserve |
| Execution cancelled/revoked | Revoked | Stop new steps; preserve effects |

Recovery rules:

- Claims expired leases with `FOR UPDATE SKIP LOCKED` and re-checks the lease after locking.
- Never starts a workflow from step one when any step is confirmed.
- Never reactivates `uncertain`, `failed` or `cancelled` automatically.
- Never resets budgets, deadlines, attempt tokens, request hashes or the version hash.
- Preserves completed outputs and effect receipts.
- Uses `AiRunRecovery` semantics for AI attempts; it does not invent a second AI recovery path.

---

## 13. Cancellation and revocation

| Event | New steps | In-flight step | Confirmed effects |
| --- | --- | --- | --- |
| Tenant suspended | Blocked | Aborts at next boundary | Preserved; not reverted |
| Actor/user revoked | Blocked | Aborts at next boundary | Preserved |
| Membership suspended | Blocked | Aborts | Preserved |
| Permission removed | Blocked | Aborts | Preserved |
| Capability disabled | Blocked | Aborts | Preserved |
| Agent disabled | Blocked | Aborts | Preserved |
| Tool binding removed | Blocked | Denied | Preserved |
| Workflow/version disabled | Blocked | Aborts | Preserved |
| Autonomous policy revoked (future) | Blocked | Aborts | Preserved |
| Gate off | Blocked | Aborts | Preserved |
| Deadline exhausted | Failed/blocked | Aborts | Preserved |
| User cancel | Cancelled | Aborts if not committed | Preserved |

- Cancellation is not retroactive. It cannot undo a committed local effect or recall an external
  one.
- A cancelled execution is terminal; `D-REC-REVOKED` remains open and no automatic reactivation is
  designed.
- Reuse `AuthorizationInvalidationEvent` and live re-reads; do not trust a cached decision.

---

## 14. Compensation

| Mechanism | MVP | Notes |
| --- | --- | --- |
| PostgreSQL rollback | Yes | Failed transaction leaves no effect |
| Retry | Yes | New attempt, same step, bounded |
| Reconciliation | Yes | Evidence-based, no repeat |
| Quarantine | Yes | `uncertain` requires operator review |
| Explicit compensation | No | Would be a new authorized operation with its own identity/evidence |
| Generic undo | No | Forbidden |

If a domain needs compensation, it must define the compensating operation, its authorization, its
idempotency identity and its evidence before it enters the MVP.

---

## 15. Evidence and observability contract

Persist and expose (bounded):

- `workflow_definition_id`, `workflow_version_id`, `workflow_execution_id`;
- `step_execution_id`, `attempt_id`, `attempt_no`;
- `correlation_id`, `tenant_id`, `principal_kind`, `actor_user_id`;
- state transitions with PostgreSQL timestamps;
- authorization decision and reason code;
- result hash and bounded result summary;
- recovery classification and actor.

Never persist in logs or HTTP: secrets, credentials, full prompts, model reasoning, fencing tokens,
full documents, tool arguments/outputs beyond the bounded evidence policy.

Retention: evidence needed for idempotency and recovery must outlive the execution. Legal periods
are not approved here (`D-RET`); no destructive purge is designed.

---

## 16. Verdict

**Execution and recovery contract:** APPROVED AS A DESIGN, WITH CONDITIONS. The three-level
identity (execution/step/attempt) and the receipt-in-transaction rule are the minimum to satisfy
"retry is not a new execution" and "a confirmed effect never repeats". Implementation is blocked on:

1. the single-AI-step MVP rule or an approved `AiRun` extension (§7);
2. the 90 → 91 upgrade test and legacy-producer containment (`AI_AUTHENTICATED_EXECUTION_PRODUCER_DESIGN.md` §9);
3. an approved decision on durable events for ticket effects (§9.2);
4. the pending decisions in `WORKFLOW_SECURITY_AND_TEST_MATRIX.md` §9.

## Phase 2.8D.2 status

Sections about execution identity, step and attempt separation, claim/lease
fencing, checkpoint atomicity, recovery, cancellation and revocation are now
implemented for deterministic steps and proven in PostgreSQL and multi-process
suites. Waits, durable events for ticket effects, AI steps and tool effects
remain unimplemented. The AI producer still has no consumer
(`503 EXECUTION_CONSUMER_UNAVAILABLE`). See
`WORKFLOW_CHECKPOINTS_AND_RECOVERY.md` and `WORKFLOW_PHASE_2.8D.2_ACCEPTANCE.md`.

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 wait contract

- A `wait_for_event` step is suspended on one durable wait per logical step. The
  wait is capped by `min(now + timeout, execution.deadline_at)`.
- Only an event of the same tenant, type and bound conversation, occurring after the
  first claim and before expiry, matching the expected schema, resumes it.
- Resume revalidates the original principal; revoked authority terminalizes the wait
  and the execution instead of continuing.
- Expiration, cancellation and revocation are one-way. A consumed wait and its event
  are immutable.
- No autonomous trigger is added by this contract.
