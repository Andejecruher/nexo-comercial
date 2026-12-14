# Workflow Durable Execution (Phase 2.8D.2)

Status: implemented and tested. Execution is tenant-owned, version-pinned and
durable in PostgreSQL. No AI step, domain tool, wait or external tool runs in
this checkpoint.

Related: ADR-007, `WORKFLOW_ENGINE_ARCHITECTURE.md`,
`WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md`,
`WORKFLOW_AUTHORIZATION_AND_TRIGGER_POLICY.md`, `WORKFLOW_STEP_RUNTIME_AND_STATE_MACHINE.md`,
`WORKFLOW_STEP_CLAIM_AND_FENCING.md`, `WORKFLOW_CHECKPOINTS_AND_RECOVERY.md`.

## 1. What an execution is

`WorkflowExecution` is one admitted run of one **published, immutable**
`WorkflowVersion` of one tenant-owned `WorkflowDefinition`. It is not a
conversation, not an `AiRun`, and it never resolves "the active version" again:
the version id and its digest are pinned at admission and are immutable.

Identity fields (all immutable by trigger):

| Field | Meaning |
| --- | --- |
| `id` | Execution UUID, server-generated |
| `tenant_id` | Owner, resolved from TenantContext |
| `definition_id` / `workflow_version_id` / `version_digest` | Pinned published version |
| `principal_kind` | `human_initiated` only (closed enum) |
| `initiated_by_user_id` | The human actor that started it |
| `trigger_identity` | `manual` in this checkpoint |
| `input` / `request_hash` | Validated input and canonical request digest |
| `idempotency_key` | Contextual key, unique per tenant+actor+definition |
| `correlation_id` | Observability identity |
| `deadline_at` / `max_step_attempts` | Budget, never reset by recovery |

No resource binding column exists yet: there is no external resource a
deterministic step can bind to, and adding a nullable field with no consumer
would be speculative. It belongs to the tool-execution checkpoint.

## 2. Ownership and physical integrity

- FK to `tenants(id)` and composite FKs to
  `workflow_definitions(tenant_id, id)` and
  `workflow_versions(tenant_id, definition_id, id)`: a cross-tenant version is
  physically impossible.
- `guard_workflow_execution` verifies on insert that the referenced version is
  published, belongs to the same tenant and definition, and that the pinned
  digest matches. It also freezes identity on update and forbids reviving a
  terminal state.
- Steps and attempts carry their own `tenant_id` and composite FKs to the
  execution, so no child can point at a foreign parent.
- Deletion is refused: executions are durable evidence.

## 3. Principal and authority

The only new commercial principal is `human_initiated`. The worker is
infrastructure: claiming a step grants it no commercial authority. Authority is
rebuilt from persisted rows (tenant status, membership status, user active,
role grants, capability row) before a step runs and again before a checkpoint is
confirmed. A persisted permission snapshot is never the source of current
authority, and the definition creator/publisher is not the execution actor.

`inbound_provider`, `automation` and `platform_maintenance` remain unavailable
as commercial workflow principals.

## 4. Permissions, capability and gates

| Control | Kind | Default |
| --- | --- | --- |
| `tenant.workflows.execution.start` | RBAC permission | catalogue only, no grant |
| `tenant.workflows.execution.read` | RBAC permission | catalogue only, no grant |
| `tenant.workflows.execution.cancel` | RBAC permission | catalogue only, no grant |
| `workflows_execution` | Tenant capability | disabled (no row) |
| `TENANT_WORKFLOW_EXECUTION_ENABLED` | Global gate | `false` |
| `WORKFLOW_EXECUTION_WORKER_ENABLED` | Consumer declaration | `false` |

Configuration permissions never grant execution. A member with only
configuration permissions is refused. Starting requires the global gate AND the
tenant capability AND an active tenant/membership AND the start permission AND
ownership of the version. Reads and cancellation do not require the operational
gate: admitted work must always be inspectable and stoppable.

No tenant is enabled by the migration and no role receives the new permissions.

## 5. Admission chain

```
POST /api/v1/tenant/workflows/:definitionId/executions
JWT -> active session -> TenantContext -> tenant.workflows.execution.start
    -> capability + gate -> consumer available
    -> definition owned and active -> version owned and published
    -> graph revalidated -> every step type executable
    -> input validated against the published input schema
    -> backpressure -> durable insert (execution + all logical steps)
```

The body may provide `input`, `idempotencyKey`, an optional owned `versionId`,
`correlationId` and `deadlineSeconds`. It can never provide a tenant, principal,
permission, scope or credential as authority (`strict` schema).

`202 Accepted` is returned only after the transaction commits and only when a
durable consumer is declared available; otherwise
`503 EXECUTION_CONSUMER_UNAVAILABLE` is returned and nothing is created.
A compatible replay returns `200` with the same execution; an incompatible one
returns `409 WORKFLOW_IDEMPOTENCY_CONFLICT`.

## 6. Durable dispatch

Admission writes the execution and **every** logical step in one transaction.
The start step is `ready`; the rest are `pending`. A worker discovers work by
polling PostgreSQL, so there is no `start -> hand-off` window: a crash after
commit leaves discoverable work, and a crash before commit leaves nothing.
Cloud Tasks or any other transport is not the authority of the job.

The multi-process suite demonstrates this with independent Node processes.

## 7. HTTP surface

| Method | Path | Permission |
| --- | --- | --- |
| POST | `/tenant/workflows/:definitionId/executions` | `execution.start` |
| GET | `/tenant/workflows/executions/:executionId` | `execution.read` |
| GET | `/tenant/workflows/executions/:executionId/steps` | `execution.read` |
| GET | `/tenant/workflows/executions/:executionId/result` | `execution.read` |
| POST | `/tenant/workflows/executions/:executionId/cancel` | `execution.cancel` |

DTOs are allowlisted: attempt tokens, leases, worker ids, raw inputs, request
hashes and idempotency keys are never exposed. A foreign execution is
indistinguishable from a missing one (404). The result endpoint exposes data
only for a succeeded execution (`409` otherwise).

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

- `wait_for_event` steps suspend on a durable `WorkflowWait` instead of holding a claim:
  the wait, the step `waiting` state and the abandoned attempt commit together.
- The execution remains `running`; unrelated DAG branches may continue. The worker
  immediately processes other work.
- An event is consumed once, by one wait, after tenant/resource/schema/authority
  revalidation. Consumption and the step checkpoint are atomic.
- The execution deadline is never extended by a wait or a resume. Waits longer than
  the 60-minute maximum need a later approved extension.
- New HTTP routes: `GET .../executions/:executionId/waits` and
  `POST .../executions/:executionId/waits/:waitId/resume`.
- Detail: `WORKFLOW_DURABLE_WAITING.md`, `WORKFLOW_EVENT_CORRELATION_AND_RESUME.md`.
