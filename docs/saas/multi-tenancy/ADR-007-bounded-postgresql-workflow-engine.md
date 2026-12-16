# ADR-007 — A bounded workflow engine on PostgreSQL, not a new orchestration dependency

- **Status:** Partially accepted. The bounded-PostgreSQL direction is adopted. Phase 2.8D.1
  implemented the configuration aggregate (migration 92: definitions, versions, immutable
  publications) and the authenticated execution producer; **no workflow execution engine,
  step worker, trigger or runtime exists yet**. See
  [2.8D.1 acceptance](WORKFLOW_PHASE_2.8D.1_ACCEPTANCE.md).
- **Date:** 2026-12-13
- **Phase:** 2.8D.0 (authenticated execution producer and workflow architecture)
- **Context:** ADR-001 (tenant RBAC), ADR-002 (capabilities), ADR-003 (PostgreSQL coordination),
  ADR-004 (authorization invalidation), ADR-005 (AI configuration ownership),
  ADR-006 (AI execution principal and delegation).
- **Supersedes:** none.
- **Related:** `WORKFLOW_ENGINE_ARCHITECTURE.md`, `WORKFLOW_OWNERSHIP_AND_VERSIONING_DESIGN.md`,
  `WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md`, `WORKFLOW_AUTHORIZATION_AND_TRIGGER_POLICY.md`,
  `WORKFLOW_SECURITY_AND_TEST_MATRIX.md`.

## Context

Nexo Comercial has a durable job substrate built on PostgreSQL and verified through Phase 2.7:
inbox/outbox claims with `FOR UPDATE SKIP LOCKED`, `attempt_token` fencing, PostgreSQL-clock
leases, `DistributedRateLimiter`, `DistributedSemaphore`, `TenantWorkScheduler`,
`FairWorkSelector`, `OutboxAdmissionService` and durable invalidation events. Phase 2.8C.1 added
`AiRun`/`AiToolCall` execution identity, live delegation, per-invocation receipts and
`AiRunRecovery`.

Phase 2.8D needs multi-step, resumable, tenant-owned workflows. The default temptation is to add
Temporal, n8n, BullMQ or Redis. Each adds a second stateful system, a second authorization
boundary, a second failure domain and an operational dependency the repository does not have today
(the local/CI harness only provides PostgreSQL, the Pub/Sub emulator and Docker Compose).

The workflow engine must satisfy the same guarantees already proven for jobs and AI executions:
immutable versions, tenant-pinned ownership, per-step authorization, idempotent steps, fencing,
recovery that never repeats a confirmed effect, bounded budgets and fail-closed gates.

## Decision

1. **Adopt a bounded, declarative workflow engine implemented in the application and persisted in
   PostgreSQL.** No Temporal, n8n, BullMQ, Redis, Kafka or broker is introduced.
2. **Reuse the existing coordination primitives**, not a parallel scheduler:
   `FOR UPDATE SKIP LOCKED` claims, random `attempt_token` per attempt, PostgreSQL-clock lease and
   deadline, `DistributedSemaphore` (`global`/`tenant`/`operation`), `DistributedRateLimiter`,
   `TenantWorkScheduler` fairness and existing pollers.
3. **One execution model, two consumers.** A workflow execution is a durable, tenant-owned
   aggregate; its steps are claimed and executed exactly like other durable work. AI steps reuse
   `AiRun`; non-AI steps do **not** create fake `AiRun` or `AiToolCall` rows.
4. **Definitions are versioned and published versions are immutable.** An execution pins a
   `workflow_version_id` and a `definition_hash`; editing a definition never mutates an active
   execution.
5. **Steps are closed and typed.** Initial types: `validate_input`, `transform_data`, `condition`,
   `ai_execution`, `domain_tool`, `wait_for_event`, `finish`. `external_tool` is explicitly
   deferred and blocked. No arbitrary code, shell, generated SQL, `eval`, dynamic modules or
   free-handler resolution.
6. **All effects pass one authorization frontier.** A workflow cannot execute an operation that the
   same principal would be denied through the AI or HTTP consumer. No second privileged
   `ToolRunner`.
7. **Autonomous triggers remain blocked** until a persisted, approved policy producer exists.
   The MVP admits only `manual` / `human_initiated`. Polling, scheduling and inbound triggers are
   recognized and denied by default.
8. **Uncertain external effects are quarantined, never auto-resumed.** Recovery may resume from a
   confirmed checkpoint; it may not restart a workflow from step one or reset budgets/deadlines.

## Alternatives considered

| Alternative | Why it is not chosen now |
| --- | --- |
| **A. Bounded own engine on PostgreSQL** (chosen) | Reuses proven claims, leases, fencing, fairness and authorization; no new state store; fits the existing deployment and test harness. Cost: the team owns the engine, its migrations and its recovery semantics. |
| **B. Temporal** | Strong durability and versioning, but adds a server cluster, namespace model, worker identity and a second authorization boundary. Its history/visibility store would duplicate evidence already persisted for compliance and would require new operational ownership. Not justified before the workflow surface is proven. |
| **C. n8n** | Visual/low-code editor contradicts the explicit no-editor and closed-step constraints; arbitrary node execution, HTTP and credential handling would widen the attack surface and bypass the repository's authorization boundary. |
| **D. BullMQ / Redis as processing infrastructure** | Adds a second stateful dependency and a queue that is not the system of record. It does not provide authorization, ownership, idempotency or fencing; those would still be built on PostgreSQL, producing two coordination models. |

Dependency popularity is not an argument. Each alternative adds operational surface that the
current scale and threat model do not require.

## Consequences

- **Positive:** one transactional authority, one evidence store, one revocation path, no
  cross-store reconciliation. The engine can enforce "definition version immutable", "effect +
  receipt in one transaction" and "no confirmed effect repeats" using the same primitives already
  tested.
- **Negative:** the engine's scheduling, retry, waiting and recovery logic is application code and
  must be tested as such, including two-worker races. It will not match a general orchestrator's
  feature set, and that is intentional.
- **Neutral:** a future migration to an external orchestrator remains possible because the public
  contracts are persisted aggregates, not in-memory chains. Such a migration is a new ADR.
- **Operational:** no new infrastructure, no new secret store, no new service identity. Capacity
  still depends on PostgreSQL; the existing `RB-LIMITS`/`RB-CAPACITY` blockers apply and are not
  lifted by this ADR.

## Guardrails that make the choice safe

- Only closed step types and closed adapters execute. A definition cannot reference a handler by
  free name.
- Every step re-reads tenant, principal, policy, binding, resource and capability from PostgreSQL at
  the decision point. A published policy is not a grant.
- The engine may not exceed the principal's authority, and it may not re-delegate it.
- Budgets and deadlines are persisted at execution creation and are never reset by recovery.
- Terminal states never return to `pending`.
- No workflow is enabled, no trigger is enabled and no tenant is enabled by this ADR.

## Open decisions

The engine choice is proposed, not approved. Implementation requires explicit approval of the
decisions listed in `WORKFLOW_SECURITY_AND_TEST_MATRIX.md` §9, in particular step-type scope,
non-conversational execution semantics, persistence shape and the autonomous-policy model.

## Phase 2.8D.1 status update (2026-12-13)

Decisions 4 (immutable published versions) and 5 (closed typed steps, blocked `external_tool`) are
now implemented at the configuration layer: migration 92, the tenant-owned configuration aggregate,
serialized publication and the closed DAG validator. Decision 6 is enforced for configuration
(references are revalidated at publication) but the runtime frontier does not exist yet. Decisions
3, 7 and 8 remain unimplemented. There is still no execution table, worker, trigger, wait, resume
or scheduler, and no consumer for the authenticated producer. The engine choice remains subject to
the §9 approvals before any runtime is built.

## References

- `AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md`
- `WORKFLOW_ENGINE_ARCHITECTURE.md`
- `WORKFLOW_SECURITY_AND_TEST_MATRIX.md`
- `DISTRIBUTED_RATE_LIMITING.md`, `DISTRIBUTED_CONCURRENCY_CONTROL.md`,
  `FAIRNESS_AND_WORK_SELECTION.md`, `BACKPRESSURE_AND_QUEUE_ADMISSION.md`,
  `JOB_RECOVERY_AND_RECONCILIATION.md`
- `AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md`

## Update - Phase 2.8D.2 (execution runtime)

The bounded PostgreSQL engine now has its first execution aggregate:
`WorkflowExecution`, `WorkflowStepExecution` and `WorkflowStepAttempt`. The
decision adds no transport and no new dependency:

- an execution pins one **published** version id and digest; it never re-resolves
  the active version;
- the database is the authority of the job (polling, `FOR UPDATE SKIP LOCKED`,
  `clock_timestamp()` leases, UUID attempt tokens);
- checkpoints are transactional and enforced by deferred constraint triggers;
- AI steps, domain tools, waits and triggers remain blocked.

See `WORKFLOW_PHASE_2.8D.2_ACCEPTANCE.md`.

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

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 update

- `wait_for_event` is now a durable business wait: `WorkflowWait` is tenant-owned,
  bound to one logical step and one tenant-owned conversation, and capped by the
  execution deadline. It holds no lease, no concurrency slot and no retry budget.
- Events are durable rows in a closed catalogue (`workflow_event_catalog`,
  `workflow_event_inbox`). Transport is never authority: consumption revalidates
  the original principal, tenant, capability, gate, resource and deadline.
- One event is consumed by at most one wait; consumption and the step checkpoint
  commit together. A consumed wait, an expired wait and a consumed event are
  physically immutable.
- Manual resume is a tenant HTTP operation with a new catalogue-only permission
  (`tenant.workflows.execution.resume`). No grant is created and the resuming
  actor never inherits the original principal.
- Autonomous triggers (`inbound_provider`, `automation`, `platform_maintenance`)
  remain blocked, as do bots, private sends, external tools and commercial
  workflow enablement.
- Detail: `WORKFLOW_DURABLE_WAITING.md`,
  `WORKFLOW_EVENT_CORRELATION_AND_RESUME.md`,
  `WORKFLOW_TRIGGER_BOUNDARY_AND_AUTONOMY.md`,
  `WORKFLOW_WAIT_EXPIRATION_AND_RECOVERY.md`,
  `WORKFLOW_PHASE_2.8D.4_ACCEPTANCE.md`.

<!-- phase-2.8d.5.1 -->
## Phase 2.8D.5.1 update

- The fairness cursor is partitioned by work class
  (`(tenant_id, work_class)`), so the workflow and AI claim paths no longer
  interfere with outbox or bulk rotation (migration 97).
- The private consumers now have an **entrypoint behind default-off gates**:
  `WorkflowConsumerRuntime` starts the workflow runner and AI worker only when
  their worker and capability gates are on, with one interval per consumer,
  no overlapping cycles, fail-closed configuration and controlled shutdown.
  `DurableAiExecutionDispatcher` is wired only when the AI worker is declared.
- This is wiring, not deployment. No worker was started, no flag was turned on
  and no tenant, bot, tool or provider was enabled in this checkpoint.
- Detail: `WORKFLOW_PHASE_2.8D.5.1_ACCEPTANCE.md`,
  `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`, `WORKFLOW_OPERATIONAL_READINESS.md`.
