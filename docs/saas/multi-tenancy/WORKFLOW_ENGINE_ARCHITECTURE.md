# Workflow Engine Architecture (Phase 2.8D.0)

**Status:** design only. No engine, table, migration, route, dependency or feature flag is added.
No workflow is enabled and no autonomous trigger is admitted.

**Decision:** a bounded, declarative workflow engine implemented in the application and persisted in
PostgreSQL. See [ADR-007](ADR-007-bounded-postgresql-workflow-engine.md).

**Companions:** [ownership and versioning](WORKFLOW_OWNERSHIP_AND_VERSIONING_DESIGN.md),
[execution and recovery](WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md),
[authorization and triggers](WORKFLOW_AUTHORIZATION_AND_TRIGGER_POLICY.md),
[security and test matrix](WORKFLOW_SECURITY_AND_TEST_MATRIX.md).

---

## 1. Architectural position

A workflow execution is a **tenant-owned durable aggregate**, not an in-memory chain and not a
second job system. Its steps are claimed and executed like other durable work, using the same
PostgreSQL claim, lease, token, fairness and admission primitives verified in Phase 2.7.

```mermaid
flowchart LR
  Producer[Authenticated producer / trigger] --> Exec[WorkflowExecution]
  Exec --> Sched[Step scheduler: SKIP LOCKED + lease + token]
  Sched --> Runtime[Step runtime: closed types]
  Runtime --> Authz[Shared authorization frontier]
  Authz --> AI[AiRun / ToolRunner]:::existing
  Authz --> Domain[Domain adapters]:::existing
  Runtime --> Checkpoint[Step result + receipt]
  Checkpoint --> Exec
  Exec --> Wait[wait_for_event]
  Wait --> Resume[Resume from persisted state]
  Resume --> Sched
  classDef existing fill:#eef
```

The engine owns orchestration. It does **not** own authorization, credentials, messaging, AI
providers or domain rules; it calls the existing boundaries.

---

## 2. Engine alternatives evaluated

Scoring: **Strong / Adequate / Weak**, against the repository's guarantees. Popularity is not a
criterion.

| Criterion | A. Bounded own engine on PostgreSQL | B. Temporal | C. n8n | D. BullMQ / Redis |
| --- | --- | --- | --- | --- |
| Integration with existing code | Strong: same Prisma client, scopes, adapters | Weak: new SDK, worker identity, namespace | Weak: external runtime, node model | Weak: new queue plus PostgreSQL |
| Multi-tenant isolation | Strong: composite FKs, tenant predicates, triggers | Adequate: namespaces, but authorization is application-side and duplicated | Weak: credential/node model is not tenant-aware by default | Weak: queue payloads carry authority |
| Per-step authorization | Strong: one frontier, re-read from PostgreSQL | Adequate: activities can call the same service, but a second boundary invites bypass | Weak: nodes execute arbitrary code/HTTP | Weak: no authorization model |
| Versioning | Strong: immutable published version + hash pin | Strong: versioning built in | Weak: workflow edits mutate live state | None |
| Durability | Strong: PostgreSQL WAL + explicit state | Strong | Adequate | Adequate (Redis persistence configurable) |
| Idempotency | Strong: persisted request hash + attempt token | Strong (workflow ID reuse) but identity model differs | Weak | Weak (job IDs only) |
| Recovery | Strong: explicit checkpoint/receipt/quarantine | Strong, but history is a second evidence store | Weak | Weak |
| Fencing | Strong: `attempt_token`, DB clock | Adequate | None | Lease-based only |
| Operational dependencies | None new | Server cluster, DB, UI, workers | n8n instance, DB, credentials | Redis, worker fleet |
| Maintenance cost | Medium (engine code + migrations) | High (platform team) | Medium-high (upgrades, security patches, node sprawl) | Medium |
| Observability | Strong: existing structured logs + DB evidence | Strong built-in UI | Adequate | Adequate |
| Security | Strong: closed step types, no arbitrary code | Adequate; large surface | Weak: arbitrary code/HTTP/credentials | Adequate |
| AI tool compatibility | Strong: reuses `AiRun`, `ToolRunner`, receipts | Adequate: activities wrap the same calls | Weak: bypasses the AI boundary | Weak |
| Initial complexity | Medium | High | Low to start, high to secure | Medium |
| Evolution path | Strong: persisted aggregates can migrate later | Strong but costly | Weak | Weak |

### 2.1 Why not Temporal now

Temporal is a good product, but it would introduce a namespace/worker identity model, a second
history store and a second authorization boundary before the workflow surface has a single approved
use case. It also duplicates evidence the repository is required to keep in PostgreSQL. A future
migration can be evaluated when the workflow contract is stable; that would be a new ADR.

### 2.2 Why not n8n

The explicit constraints forbid a visual editor, arbitrary code, dynamic plugins, unapproved HTTP
and shell/SQL execution. n8n's value is exactly those capabilities. Adopting it would require
disabling most of the product and still inheriting its credential and node execution surface.

### 2.3 Why not BullMQ / Redis

BullMQ is a queue, not a workflow authority. It does not provide ownership, per-step authorization,
version pinning, immutable definitions, receipts or fencing. Those would still be implemented in
PostgreSQL, producing two coordination models and a cross-store reconciliation problem.

---

## 3. Component model

| Component | Responsibility | Reuses |
| --- | --- | --- |
| `WorkflowDefinitionService` | Create/update definitions, draft graph validation, publish immutable versions | Tenant repository scope, audit |
| `WorkflowVersionValidator` | Closed schema, graph, reference and budget validation | Zod, bounded JSON Schema subset |
| `WorkflowExecutionService` | Admission, identity, idempotency, state transitions | `AiExecutionAuthorization` pattern, PostgreSQL transaction |
| `WorkflowStepScheduler` | Claim eligible steps with `FOR UPDATE SKIP LOCKED`, lease, attempt token | Existing claim idioms, `TenantWorkScheduler` |
| `WorkflowStepRuntime` | Execute closed step types, persist checkpoint | Domain adapters, `AiExecutionAuthorization` |
| `WorkflowAuthorizationFacade` | Common per-effect authorization and receipts | `AiExecutionAuthorization`, `TenantDomainAdapter`, tenant scopes |
| `WorkflowWaitService` | Persist waits, consume matching events idempotently | Inbox/outbox event identity |
| `WorkflowRecoveryService` | Reclaim expired leases, classify, quarantine | `AiRunRecovery` pattern |
| `WorkflowCancellationService` | Stop new steps, record revocation | Invalidation events, live re-read |
| `WorkflowObservability` | Bounded metrics/logs/evidence | Structured logger, existing metric conventions |

No component may mint an authorization scope, bypass the tenant repository scopes or call a
provider directly.

---

## 4. Step type catalog (closed)

| Type | Purpose | Inputs | Outputs | Side effects | Blocked capabilities |
| --- | --- | --- | --- | --- | --- |
| `validate_input` | Validate/normalize the execution input against a versioned schema | Execution input | Normalized object or validation error | None | None |
| `transform_data` | Deterministic, allowlisted projection/mapping | Prior step outputs, literals | New object | None | No expression evaluation beyond an allowlisted transform (`pick`, `map`, `coalesce`, `template`) |
| `condition` | Choose a branch from a closed predicate set | Typed values | Boolean + selected edge | None | No arbitrary expressions, `eval`, regex from user input, or function calls |
| `ai_execution` | Run a tenant agent step | Prompt template ref, context refs, agent ref | Bounded model output/result ref | `AiRun`, `AiToolCall` through the existing boundary | No direct provider call, no tool selection from the model outside bindings |
| `domain_tool` | Execute one authorized domain operation | Operation name from a closed catalog, typed params | Receipt + result | Domain adapter effects | No external HTTP, no shell, no SQL, no arbitrary handler |
| `wait_for_event` | Suspend until a correlated durable event or deadline | Wait identity, correlation, deadline | Event payload ref | Releases the slot | No inbound private provider event in the MVP |
| `finish` | Terminal success/failure projection | Result refs, status | Terminal execution state | None | Cannot emit an external message |
| `external_tool` (future) | Authorized HTTP adapter | Adapter ref, typed params | Bounded response | External effect | **Blocked** until 2.8F and SSRF/credential review |

Hard rules:

- Step types are stored as an enum; an unknown type is a validation error, not a dynamic dispatch.
- `internalKey`/handler resolution is from a closed server catalog, never from the definition.
- A definition cannot embed code, a URL, an env var name, a SQL fragment or a module path.
- A step's output is untrusted data; it cannot become a permission, tenant, actor or tool selector.
- The number of step types in the MVP is intentionally small. New types require a new ADR and
  security matrix, not a plugin.

---

## 5. Execution topology

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> running: claim
  pending --> cancelled: cancel/revoke before claim
  pending --> blocked: precondition revoked
  running --> waiting: wait_for_event
  running --> succeeded: finish(success)
  running --> failed: terminal error
  running --> blocked: authority/policy revoked
  running --> uncertain: external effect unresolved
  running --> cancelled: cancel observed
  waiting --> running: matching event
  waiting --> cancelled: cancel/deadline
  waiting --> failed: wait deadline without event
  succeeded --> [*]
  failed --> [*]
  cancelled --> [*]
  blocked --> [*]
  uncertain --> [*]: operator review only
```

Execution, step and attempt states are distinct. Full transition tables, identity and recovery
rules are in [WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md](WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md).

---

## 6. Scheduling and distributed coordination

### 6.1 Claim

- Eligible step attempts are selected with `FOR UPDATE SKIP LOCKED` inside one transaction.
- The claim writes `attempt_token = gen_random_uuid()`, `lease_until = clock_timestamp() + lease`,
  `claimed_by` (worker instance) and `started_at`.
- The PostgreSQL clock is authoritative for lease, deadline and wait expiry.
- A claim re-validates the execution state, the version hash, the tenant, the principal and the
  current authority before any effect. A claim is not an authorization.

### 6.2 Fairness

`TenantWorkScheduler` currently holds one round-robin cursor per tenant and
`selectFairTenantWork` is hard-coded to `outbox_events`. Two options:

| Option | Description | Trade-off |
| --- | --- | --- |
| Share the cursor | Workflow steps participate in the same per-tenant rotation | Simple and globally fair across classes; one tenant's heavy workflow can delay its own outbox |
| Partition by work class | Cursor key becomes `(tenant, work_class)` | Isolates classes; requires an additive key and a migration, and does not guarantee cross-class fairness |

**Proposal:** partition the cursor by work class (`outbox`, `bulk`, `workflow`) only if a
two-tenant test proves that sharing starves outbound messaging. Do not assume outbox fairness
proves workflow fairness. The MVP starts with a dedicated selection query and an explicit fairness
test, then decides.

### 6.3 Concurrency and budgets

| Dimension | Mechanism | Key | Notes |
| --- | --- | --- | --- |
| Global step execution | `DistributedSemaphore` | `global` | Bounded process/provider protection |
| Per-tenant concurrency | `DistributedSemaphore` | `tenant` | One tenant cannot occupy all slots |
| Per-workflow concurrency | `DistributedSemaphore` | `operation: workflow:<versionId>` | Optional, proven per workflow |
| Model calls / speed | `DistributedRateLimiter` | tenant + provider/model class | Policies belong to 2.8F |
| Outbound admission | `OutboxAdmissionService` | tenant | No bypass for AI/workflow messages |
| Queue depth | Existing backpressure/admission | tenant | Fail closed when saturated |

The semaphore catalog currently exposes `global`, `tenant`, `line` and `operation`. Workflow steps
can use `global`/`tenant`/`operation` without a schema change. Rate-limit policies are a closed
server catalog; adding AI/workflow policies is 2.8F work.

### 6.4 Pollers and Cloud Tasks

- Reuse the existing worker process and polling pattern. Do not create an independent scheduler.
- Cloud Tasks may enqueue a wake-up, but the wake-up is an optimization; correctness comes from the
  PostgreSQL claim. A lost task never loses work.
- No worker, transaction or slot is held during a `wait_for_event`.

---

## 7. Budgets and technical limits (proposed, not approved)

| Limit | Proposed default | Enforcement |
| --- | --- | --- |
| Steps per execution | 50 | `CHECK` + runtime |
| Total execution duration (deadline) | 24 h for manual/workflow; shorter for AI steps | Persisted absolute deadline, DB clock |
| Attempts per step | 3 | `attempt_no` bound + recovery policy |
| Concurrent executions per tenant | 5 | Semaphore `tenant` |
| Pending executions per tenant | 100 | Admission/backpressure |
| AI tool calls per execution | Existing `AiRun.max_tool_calls` | `AiRun` |
| Input size | 256 KiB | Producer schema + DB `CHECK` |
| Output size per step | 256 KiB | Runtime + DB `CHECK` |
| Variable depth | 8 | Validator |
| Referenced prior outputs | 20 | Validator |
| Chained workflow depth | 2 | Execution identity + validator |
| Wait duration | 7 days | Deadline + expiry |

Numbers are placeholders for capacity review (`RB-LIMITS`). They are not prices, plans or provider
quotas. Recovery never resets a budget or a deadline.

---

## 8. Waiting and resumption (summary)

- `wait_for_event` persists a wait row with tenant, execution, step, correlation identity, expected
  event class, deadline and state. It then releases the worker.
- Resume is triggered by a durable event row or a poller that matches the wait identity. Matching
  requires tenant + execution + correlation, never a phone number or a name.
- Duplicate events are idempotent by event identity; a late event is either accepted once or
  rejected as expired, never applied twice.
- An event received before the wait is persisted is not lost: the event is durable, and the wait
  creation and consumption are ordered by a persisted sequence/claim, or the event parks until the
  wait exists. The exact mechanism is defined in the execution contract.
- Resumption rebuilds authority from persisted state and re-validates tenant, principal, policy,
  binding, resource and capability.

---

## 9. Recovery and reconciliation (summary)

Recovery classifies each step attempt as:

| Evidence | Classification | Action |
| --- | --- | --- |
| No attempt row / not started | `not_started` | Safe to schedule |
| Local effect + completed receipt | `confirmed` | Reuse result; never repeat |
| Attempt running, lease expired, no effect | `abandoned_before_effect` | Reclaim with a new attempt token |
| Attempt running, effect receipt exists, no terminal state | `pending_receipt` | Reconcile from receipt; never repeat |
| External effect with reference | `confirmed_external` | Reconcile by reference |
| External effect without reference | `uncertain` | Quarantine; no auto-resume |
| Terminal step | `terminal` | Preserve |
| Execution cancelled/revoked | `cancelled`/`revoked` | Stop new steps; preserve effects |

A workflow is resumed from the last confirmed checkpoint, never from step one. Terminal states
never return to `pending`.

---

## 10. Cancellation and revocation

Cancellation and revocation stop **new** steps. They do not revert a committed local effect and
cannot recall an external effect. Sources: tenant suspended, membership/user revoked, permission
removed, capability disabled, agent/tool binding removed, workflow/version disabled, policy
revoked, gate off, deadline exhausted, user cancellation.

The engine reuses live revalidation at each claim and each effect. It does not rely on a cached
authorization snapshot. A revoked execution is terminal (`blocked`/`cancelled`) and is never
silently reactivated (`D-REC-REVOKED` remains open).

---

## 11. Compensation

The MVP has **no generic compensation engine**.

| Mechanism | In scope | Semantics |
| --- | --- | --- |
| PostgreSQL rollback | Yes | A failed local transaction leaves no effect |
| Retry | Yes | Same logical step, new attempt token, bounded |
| Reconciliation | Yes | Read persisted evidence; never repeat a confirmed effect |
| Quarantine | Yes | `uncertain` requires operator review |
| Explicit compensating action | No | Would be a new authorized operation with its own identity and evidence |
| Generic undo of any tool | No | Forbidden; no such contract exists |

If a domain contract for compensation is required, it must be designed per operation and approved
before entering the MVP.

---

## 12. Reference case: document quotation (conceptual)

The engine represents the documented reference flow without unsafe exceptions:

| # | Step type | Notes |
| --- | --- | --- |
| 1 | `validate_input` | Verify a persisted, tenant-owned document reference (Phase 2.8E) |
| 2 | `ai_execution` | Extract fields via a fake provider in tests; output is untrusted |
| 3 | `validate_input` | Validate extracted data against a closed quotation schema |
| 4 | `condition` | Missing required fields? |
| 5 | `wait_for_event` | Wait for additional customer information (correlated, bounded) |
| 6 | `domain_tool` | Authorize quotation via a closed adapter |
| 7 | `domain_tool` | Execute the fake multicotizador adapter (no real API) |
| 8 | `transform_data` | Persist/normalize results (no invented fields) |
| 9 | `transform_data` | Prepare a bounded response |
| 10 | `finish` | Deliver only through a future authorized outbound mechanism (blocked) |

No PDF, credential, WhatsApp send, browser or external API is used. The case proves that the
architecture can represent extraction, validation, waiting, authorization and delivery as separate
steps, each with its own evidence and failure mode.

---

## 13. Observability and evidence

- Identity chain: `workflowDefinitionId → workflowVersionId → workflowExecutionId →
  stepExecutionId → attemptId → correlationId`.
- Every transition records actor/principal, decision, reason code, and PostgreSQL timestamps.
- Evidence retained for idempotency and recovery: definition hash, version, input hash, attempt
  token, request hash, receipt, terminal status, error class, external reference (future).
- Never log secrets, full prompts, model reasoning, full documents, credentials or fencing tokens.
- Retention periods are **not** approved here (`D-RET`). Evidence needed for idempotency and
  recovery must outlive the execution; no destructive purge is designed.

---

## 14. What the MVP explicitly does not include

- No visual editor, no arbitrary code, shell, SQL generation, `eval`, Python, dynamic plugins.
- No unapproved HTTP, browser automation, real messaging, real AI provider or real multicotizador.
- No autonomous trigger: `scheduled`, `inbound_message`, `domain_event` and `workflow_requested`
  remain blocked until their policies are approved.
- No compensation engine, no cross-tenant sharing, no workflow marketplace.
- No new infrastructure dependency.

---

## 15. Verdict

**Workflow architecture:** APPROVED AS A DESIGN, WITH CONDITIONS. The bounded engine on PostgreSQL
is the only alternative that preserves the existing authorization, isolation, fencing and recovery
guarantees without adding a parallel state authority. Implementation remains blocked on the
decisions in `WORKFLOW_SECURITY_AND_TEST_MATRIX.md` §9 and on the 2.8D.1 prerequisites in
`AI_AUTHENTICATED_EXECUTION_PRODUCER_DESIGN.md` §9.

## Phase 2.8D.2 implementation

Implemented: tenant execution aggregate with pinned published version, manual
authenticated admission, contextual idempotency, durable dispatch, logical step
rows created at admission, attempt rows per claim, lease/token fencing,
deterministic `validate_input` / `transform_data` / `condition` / `finish`,
branch and inclusive-join evaluation, transactional checkpoints, bounded
recovery, cancellation, revocation, fairness cursor reuse, backpressure and
allowlisted status DTOs.

Still blocked: `ai_execution` (consumer deferred to 2.8D.3),
`domain_tool` (2.8D.3), `wait_for_event` (2.8D.4), `external_tool`, autonomous
triggers, bots and sends. See `WORKFLOW_DURABLE_EXECUTION.md` and
`WORKFLOW_PHASE_2.8D.2_ACCEPTANCE.md`.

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

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 update

`wait_for_event` is integrated as a durable suspension: the wait aggregate, the
event inbox and the authorized resume path are described in
`WORKFLOW_DURABLE_WAITING.md` and `WORKFLOW_EVENT_CORRELATION_AND_RESUME.md`.
The engine still has no autonomous trigger: only an already admitted execution can
resume from an event.

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.
