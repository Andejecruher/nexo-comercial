# Workflow Ownership and Versioning Design (Phase 2.8D.0)

**Status:** design only. No model, column, index, constraint, trigger or migration is created by
this document. The Prisma text below is conceptual and illustrative; it is **not** applied to
`schema.prisma`.

**Companions:** [engine architecture](WORKFLOW_ENGINE_ARCHITECTURE.md),
[execution and recovery](WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md),
[authorization and triggers](WORKFLOW_AUTHORIZATION_AND_TRIGGER_POLICY.md).

---

## 1. Ownership model

Ownership is direct for aggregates and derived for children. Derived ownership still requires the
parent predicate in every query.

| Artifact | Owner | Mutability | Access rule |
| --- | --- | --- | --- |
| `WorkflowDefinition` | Tenant | Mutable draft metadata | `tenant.ai.workflows.read` / `manage` + tenant context |
| `WorkflowVersion` (draft) | Tenant | Mutable until published | `manage` |
| `WorkflowVersion` (published) | Tenant | **Immutable** | `read`; executions pin it |
| `WorkflowExecution` | Tenant + principal + trigger | Identity immutable; state advances only | `read` for results; no configuration permission implied |
| `WorkflowStepExecution` | Derived from execution | State advances | Through execution |
| `WorkflowStepAttempt` | Derived from step | Attempt-scoped | Through step |
| `WorkflowWait` | Derived from execution | Consumed once | Through execution |
| `WorkflowPolicy` (future, blocked) | Tenant + approver | New version; revocable | `manage` + approval evidence |
| Effect receipt | Derived from attempt | Immutable identity; outcome advances | Through attempt |
| Trigger definition (future) | Tenant | Versioned | `manage`; grants no execution authority |

Rules:

- A configuration row never grants execution. `tenant.ai.workflows.manage` does not imply
  `tenant.ai.execution`.
- An execution row never grants configuration rights.
- Evidence is append-only for identity and security-relevant fields.
- Platform catalogues, if any, are read-only templates. A tenant must copy or override them into a
  tenant-owned definition; it cannot mutate a shared definition.
- Cross-tenant references are rejected by composite foreign keys and physical triggers, not only by
  application checks.

---

## 2. Definition and version contract

### 2.1 Lifecycle

```mermaid
stateDiagram-v2
  [*] --> draft: create definition
  draft --> draft: edit metadata
  draft --> published_version: publish version
  published_version --> archived: archive
  published_version --> published_version: executions pin it
  archived --> [*]
```

- Publishing creates a **new** `WorkflowVersion`; it does not mutate the definition's published
  content in place.
- A definition may have many versions; exactly one may be marked `active` for new executions, but
  existing executions keep their pinned version regardless.
- Editing a definition changes only the draft. It never changes `workflow_versions.graph`,
  `definition_hash`, `input_schema` or `output_schema` of a published version.
- Disabling a workflow (`definition.status = disabled` or version `disabled`) prevents **new**
  executions and new steps. It does not retroactively remove confirmed effects.

### 2.2 Required fields per version

| Field | Rule |
| --- | --- |
| `id` | UUID, server-generated |
| `tenant_id` | Immutable, server-derived |
| `definition_id` | Must belong to the same tenant (composite FK) |
| `version` | Positive integer, unique per definition; never reused |
| `graph_schema_version` | Closed integer, starts at `1` |
| `graph` | Validated DAG document (see §4) |
| `input_schema` | Bounded JSON Schema subset |
| `output_schema` | Bounded JSON Schema subset |
| `definition_hash` | `sha256` (64 lowercase hex) over the canonicalized version content |
| `created_by` / `created_at` | Actor + DB timestamp |
| `published_by` / `published_at` | Actor + DB timestamp; null for drafts |
| `status` | `draft` / `published` / `archived` |
| `approval_evidence` | Optional bounded reference; required if a policy requires review |

### 2.3 Immutability

- Content columns are immutable after `published_at` is set: `graph`, `graph_schema_version`,
  `input_schema`, `output_schema`, `definition_hash`, `version`, `definition_id`, `tenant_id`.
- Status transitions after publication are limited to `published → archived` or
  `published → disabled`; never back to `draft`.
- A trigger, not only a service, enforces this. Application discipline is not a guarantee.

---

## 3. Conceptual Prisma model

Illustrative only. Field names are proposals; types assume PostgreSQL and Prisma 5.x conventions
already used by the repository. Actual migration numbering is not assigned.

```prisma
enum WorkflowVersionStatus {
  draft
  published
  archived
  disabled

  @@map("workflow_version_status")
}

enum WorkflowExecutionStatus {
  pending
  running
  waiting
  succeeded
  failed
  cancelled
  blocked
  uncertain

  @@map("workflow_execution_status")
}

enum WorkflowStepStatus {
  pending
  running
  waiting
  succeeded
  failed
  cancelled
  blocked
  uncertain

  @@map("workflow_step_status")
}

enum WorkflowAttemptStatus {
  running
  completed
  failed
  blocked
  abandoned
  quarantined

  @@map("workflow_attempt_status")
}

model WorkflowDefinition {
  id              String   @id @default(uuid()) @db.Uuid
  tenantId        String   @map("tenant_id") @db.Uuid
  slug            String   @db.VarChar(100)
  name            String   @db.VarChar(255)
  description     String?  @db.Text
  status          String   @default("draft") @db.VarChar(20)
  activeVersionId String?  @map("active_version_id") @db.Uuid
  createdBy       String   @map("created_by") @db.Uuid
  createdAt       DateTime @default(now()) @map("created_at") @db.Timestamptz(6)
  updatedAt       DateTime @updatedAt @map("updated_at") @db.Timestamptz(6)

  tenant         Tenant            @relation(fields: [tenantId], references: [id], onDelete: Restrict, onUpdate: NoAction)
  versions       WorkflowVersion[]
  executions     WorkflowExecution[]

  @@unique([tenantId, slug], map: "uq_workflow_definitions_tenant_slug")
  @@unique([tenantId, id], map: "uq_workflow_definitions_tenant_id")
  @@index([tenantId, status])
  @@map("workflow_definitions")
}
```

Notes:

- `activeVersionId` is a convenience pointer. It is validated by a trigger and a composite FK after
  the version table exists; the execution remains pinned to its own `version_id`, so a later
  `activeVersionId` change cannot alter a running execution.
- `status` is a closed application enum. If a Prisma enum is used, it must be a new enum, never a
  reused one.

```prisma
model WorkflowVersion {
  id                 String                @id @default(uuid()) @db.Uuid
  tenantId           String                @map("tenant_id") @db.Uuid
  definitionId       String                @map("definition_id") @db.Uuid
  version            Int
  status             WorkflowVersionStatus @default(draft)
  graphSchemaVersion Int                   @default(1) @map("graph_schema_version")
  graph              Json                  @db.JsonB
  inputSchema        Json                  @map("input_schema") @db.JsonB
  outputSchema       Json                  @map("output_schema") @db.JsonB
  definitionHash     String                @map("definition_hash") @db.Char(64)
  approvalEvidence   Json?                 @map("approval_evidence") @db.JsonB
  createdBy          String                @map("created_by") @db.Uuid
  publishedBy        String?               @map("published_by") @db.Uuid
  createdAt          DateTime              @default(now()) @map("created_at") @db.Timestamptz(6)
  publishedAt        DateTime?             @map("published_at") @db.Timestamptz(6)

  tenant     Tenant              @relation(fields: [tenantId], references: [id], onDelete: Restrict, onUpdate: NoAction)
  definition WorkflowDefinition  @relation(fields: [tenantId, definitionId], references: [tenantId, id], onDelete: Restrict, onUpdate: Restrict)
  executions WorkflowExecution[]

  @@unique([tenantId, definitionId, version], map: "uq_workflow_versions_tenant_definition_version")
  @@unique([tenantId, id], map: "uq_workflow_versions_tenant_id")
  @@unique([tenantId, definitionId, id], map: "uq_workflow_versions_tenant_definition_id")
  @@index([tenantId, status])
  @@index([tenantId, definitionId, status])
  @@map("workflow_versions")
}
```

```prisma
model WorkflowExecution {
  id             String                  @id @default(uuid()) @db.Uuid
  tenantId       String                  @map("tenant_id") @db.Uuid
  definitionId   String                  @map("definition_id") @db.Uuid
  versionId      String                  @map("version_id") @db.Uuid
  definitionHash String                  @map("definition_hash") @db.Char(64)
  principalKind  String                  @map("principal_kind") @db.VarChar(32)
  actorUserId    String?                 @map("actor_user_id") @db.Uuid
  triggerKind    String                  @map("trigger_kind") @db.VarChar(32)
  triggerId      String?                 @map("trigger_id") @db.Uuid
  idempotencyKey String                  @map("idempotency_key") @db.VarChar(200)
  requestHash    String                  @map("request_hash") @db.Char(64)
  correlationId  String?                 @map("correlation_id") @db.VarChar(255)
  status         WorkflowExecutionStatus @default(pending)
  stopReason     String?                 @map("stop_reason") @db.VarChar(40)
  input          Json                    @db.JsonB
  inputHash      String                  @map("input_hash") @db.Char(64)
  output         Json?                   @db.JsonB
  errorClass     String?                 @map("error_class") @db.VarChar(40)
  budgetSteps    Int                     @map("budget_steps")
  stepsUsed      Int                     @default(0) @map("steps_used")
  budgetDepth    Int                     @default(1) @map("budget_depth")
  deadline       DateTime                @db.Timestamptz(6)
  createdAt      DateTime                @default(now()) @map("created_at") @db.Timestamptz(6)
  startedAt      DateTime?               @map("started_at") @db.Timestamptz(6)
  finishedAt     DateTime?               @map("finished_at") @db.Timestamptz(6)

  tenant     Tenant            @relation(fields: [tenantId], references: [id], onDelete: Restrict, onUpdate: NoAction)
  version    WorkflowVersion   @relation(fields: [tenantId, definitionId, versionId], references: [tenantId, definitionId, id], onDelete: Restrict, onUpdate: Restrict)
  actorUser  User?             @relation(fields: [actorUserId], references: [id], onDelete: Restrict, onUpdate: Restrict)
  steps      WorkflowStepExecution[]
  waits      WorkflowWait[]

  @@unique([tenantId, idempotencyKey], map: "uq_workflow_executions_tenant_idempotency")
  @@unique([tenantId, id], map: "uq_workflow_executions_tenant_id")
  @@index([tenantId, status, createdAt])
  @@index([status, deadline])
  @@index([tenantId, versionId])
  @@map("workflow_executions")
}
```

```prisma
model WorkflowStepExecution {
  id           String             @id @default(uuid()) @db.Uuid
  tenantId     String             @map("tenant_id") @db.Uuid
  executionId  String             @map("execution_id") @db.Uuid
  stepId       String             @map("step_id") @db.VarChar(64)
  stepType     String             @map("step_type") @db.VarChar(32)
  status       WorkflowStepStatus @default(pending)
  input        Json               @db.JsonB
  inputHash    String             @map("input_hash") @db.Char(64)
  output       Json?              @db.JsonB
  outputHash   String?            @map("output_hash") @db.Char(64)
  attemptCount Int                @default(0) @map("attempt_count")
  maxAttempts  Int                @default(3) @map("max_attempts")
  terminalReason String?          @map("terminal_reason") @db.VarChar(40)
  createdAt    DateTime           @default(now()) @map("created_at") @db.Timestamptz(6)
  finishedAt   DateTime?          @map("finished_at") @db.Timestamptz(6)

  tenant    Tenant            @relation(fields: [tenantId], references: [id], onDelete: Restrict, onUpdate: NoAction)
  execution WorkflowExecution @relation(fields: [tenantId, executionId], references: [tenantId, id], onDelete: Restrict, onUpdate: Restrict)
  attempts  WorkflowStepAttempt[]

  @@unique([tenantId, executionId, stepId], map: "uq_workflow_steps_tenant_execution_step")
  @@unique([tenantId, id], map: "uq_workflow_steps_tenant_id")
  @@index([tenantId, executionId, status])
  @@index([status])
  @@map("workflow_step_executions")
}
```

```prisma
model WorkflowStepAttempt {
  id                String                @id @default(uuid()) @db.Uuid
  tenantId          String                @map("tenant_id") @db.Uuid
  stepExecutionId   String                @map("step_execution_id") @db.Uuid
  attemptNo         Int                   @map("attempt_no")
  attemptToken      String                @unique @map("attempt_token") @db.Uuid
  status            WorkflowAttemptStatus @default(running)
  requestHash       String                @map("request_hash") @db.Char(64)
  claimedBy         String?               @map("claimed_by") @db.VarChar(120)
  leaseUntil        DateTime              @map("lease_until") @db.Timestamptz(6)
  claimedAt         DateTime              @default(now()) @map("claimed_at") @db.Timestamptz(6)
  result            Json?                 @db.JsonB
  receipt           Json?                 @db.JsonB
  externalReference String?               @map("external_reference") @db.VarChar(255)
  decisionReason    String?               @map("decision_reason") @db.VarChar(40)
  errorClass        String?               @map("error_class") @db.VarChar(40)
  finishedAt        DateTime?             @map("finished_at") @db.Timestamptz(6)

  tenant        Tenant                @relation(fields: [tenantId], references: [id], onDelete: Restrict, onUpdate: NoAction)
  stepExecution WorkflowStepExecution @relation(fields: [tenantId, stepExecutionId], references: [tenantId, id], onDelete: Restrict, onUpdate: Restrict)

  @@unique([stepExecutionId, attemptNo], map: "uq_workflow_attempts_step_attempt")
  @@index([status, leaseUntil])
  @@index([tenantId, stepExecutionId])
  @@map("workflow_step_attempts")
}
```

```prisma
model WorkflowWait {
  id                String   @id @default(uuid()) @db.Uuid
  tenantId          String   @map("tenant_id") @db.Uuid
  executionId       String   @map("execution_id") @db.Uuid
  stepExecutionId   String   @map("step_execution_id") @db.Uuid
  waitKind          String   @map("wait_kind") @db.VarChar(32)
  eventClass        String   @map("event_class") @db.VarChar(64)
  correlationKey    String   @map("correlation_key") @db.VarChar(255)
  status            String   @default("waiting") @db.VarChar(20)
  expiresAt         DateTime @map("expires_at") @db.Timestamptz(6)
  consumedEventId   String?  @map("consumed_event_id") @db.Uuid
  createdAt         DateTime @default(now()) @map("created_at") @db.Timestamptz(6)
  consumedAt        DateTime? @map("consumed_at") @db.Timestamptz(6)

  tenant    Tenant            @relation(fields: [tenantId], references: [id], onDelete: Restrict, onUpdate: NoAction)
  execution WorkflowExecution @relation(fields: [tenantId, executionId], references: [tenantId, id], onDelete: Restrict, onUpdate: Restrict)

  @@unique([tenantId, executionId, stepExecutionId], map: "uq_workflow_waits_step")
  @@index([status, expiresAt])
  @@index([tenantId, eventClass, correlationKey])
  @@map("workflow_waits")
}
```

### 3.1 Why each table exists

- **`workflow_definitions`** separates long-lived identity/metadata from immutable versions and
  prevents "edit the definition, break running executions".
- **`workflow_versions`** is the only unit an execution may pin. A separate row makes immutability,
  hashing and version-scoped execution natural.
- **`workflow_executions`** is the durable aggregate, idempotency anchor and evidence owner.
- **`workflow_step_executions`** is the logical step identity. It contains the checkpoint result
  that survives retries.
- **`workflow_step_attempts`** is the attempt identity, lease, token, request hash and receipt. It
  is the table recovery scans. Separating attempts from steps is what prevents "retry = new
  execution" and "retry repeats a confirmed effect".
- **`workflow_waits`** materializes suspension so no worker or transaction is held during a wait and
  duplicate/late events can be decided deterministically.

No `workflow_ai_runs` join table is proposed: the link can be a nullable
`workflow_step_attempt_id` on `ai_runs` (additive) or a `workflow_ai_step_links` table. The choice
is deferred to 2.8D.3 and must not alter migration 91 semantics.

---

## 4. Graph representation

Initial scope: a declarative DAG. Cycles are forbidden. Waiting and resumption are **not** cycles.

```jsonc
{
  "graphSchemaVersion": 1,
  "entry": "validate",
  "nodes": [
    { "id": "validate", "type": "validate_input", "schema": "input" },
    { "id": "extract", "type": "ai_execution", "agentId": "uuid", "promptRef": "extract_v1" },
    { "id": "check", "type": "condition", "predicate": "all_required_present" },
    { "id": "wait_info", "type": "wait_for_event", "eventClass": "customer_reply", "timeout": "PT24H" },
    { "id": "quote", "type": "domain_tool", "operation": "quotation.request" },
    { "id": "done", "type": "finish", "status": "succeeded" }
  ],
  "edges": [
    { "from": "validate", "to": "extract" },
    { "from": "extract", "to": "check" },
    { "from": "check", "to": "wait_info", "when": "missing" },
    { "from": "check", "to": "quote", "when": "complete" },
    { "from": "wait_info", "to": "check", "on": "event" },
    { "from": "quote", "to": "done" }
  ]
}
```

> Note: `wait_info → check` is a **resumption edge** consumed once per persisted wait. It is not an
> unbounded loop; the validator treats it as a re-entry to a previously completed step with a new
> attempt and a bounded budget, not as a free cycle. If the team prefers a strictly acyclic graph,
> model re-entry as a new node (`check_after_wait`) and forbid the edge. **This choice is a pending
> decision** (see §7).

### 4.1 Validation rules

| Rule | Failure |
| --- | --- |
| Node IDs unique, `^[a-z][a-z0-9_]{0,63}$` | reject |
| Known step type | reject |
| Exactly one `entry`; entry is `validate_input` | reject |
| Every edge references existing nodes | reject |
| No self-loop, no duplicate edge | reject |
| At least one reachable `finish` per branch | reject |
| Acyclic under the chosen representation | reject |
| All nodes reachable from entry | reject |
| ≤ 50 nodes, ≤ 100 edges | reject |
| `condition` predicates from a closed set | reject |
| Output schema of `from` satisfies input schema of `to` (conservative) | reject |
| No raw code/URL/SQL/env/module path in any config | reject |
| Agent/tool references are tenant-owned and referentially resolvable at publish time | reject |

### 4.2 Explicit loops vs event resumption

- **Explicit cycles** (a `loop` node or back-edge) are out of scope. An unbounded loop is a
  denial-of-service primitive.
- **Event resumption** is a persisted wait consumed once. It resumes a step, not the whole
  execution, and it does not reset budgets.
- A future bounded loop (`maxIterations` persisted, budget enforced) requires a new ADR.

### 4.3 Versioning the graph format

`graph_schema_version` is stored per version. A validator upgrade never reinterprets an old graph
under new semantics; old versions remain executable with their recorded schema version, or are
explicitly disabled by an operator with evidence.

---

## 5. Variables, inputs and outputs

### 5.1 Namespaces (closed)

| Namespace | Read | Write | Rule |
| --- | --- | --- | --- |
| `inputs.*` | Yes | Only at creation | Validated by `input_schema` |
| `steps.<id>.output.*` | Only if the step is an ancestor | No | Resolved from persisted checkpoints |
| `execution.id` / `tenant.id` | Read-only | No | Opaque identifiers |
| `env.*`, `secrets.*`, `process.*` | **Forbidden** | No | Not resolvable |
| Other executions / tenants | **Forbidden** | No | Never resolvable |

### 5.2 Rules

- References use a bounded JSON-Pointer-like syntax, validated at publish time and re-validated at
  runtime. No string interpolation of arbitrary paths.
- A reference to a non-ancestor step is a publish-time error.
- Missing values are `undefined`/absent, never a silent default. A step declares which fields are
  required; a missing required field produces a typed validation failure, not a fallback.
- Size and depth limits apply to input, per-step output and accumulated execution data.
- Secrets are never ordinary variables. Credentials are resolved server-side by the adapter at the
  moment of use and never enter the model context, the graph, the variables or the logs.
- Model/document/tool outputs are untrusted data. They cannot be used as a tenant, actor, permission,
  tool name, handler key, URL or SQL fragment.

### 5.3 Transformations

Allowlisted, deterministic operations only: `pick`, `rename`, `map`, `filter` (with a closed
predicate), `coalesce`, `concat`, `template` with literal placeholders, `parse_date` with a fixed
format set. No `eval`, `Function`, regex compiled from user input, dynamic import or free handler
resolution.

---

## 6. Migration proposal (not created)

- One additive migration, numbered only after design approval. It would add the six tables, their
  enums, composite FKs, indexes, `CHECK`s and immutability/binding triggers.
- No existing table is altered except the optional additive link from `ai_runs` to a workflow step
  attempt (deferred to 2.8D.3). Migration 90/91 are not modified.
- The migration must be exercised through **both** a fresh deploy and an upgrade from the previous
  schema, with fixtures for legacy `ai_runs` and no workflow rows. Fresh is not upgrade.
- Rollback is a forward migration that drops only the new objects; it must not touch existing
  tables or data. The production rollback plan is "disable the feature flags", not a destructive
  down-migration.

---

## 7. Pending decisions

1. Whether the graph is strictly acyclic with duplicated post-wait nodes, or allows a persisted
   single-consumption resumption edge.
2. Whether `active_version_id` is a real FK pointer or derived by query.
3. Whether AI step linkage is a nullable FK on `ai_runs` or a link table.
4. Whether the fairness cursor is shared or partitioned by work class.
5. Retention periods for execution, step and attempt evidence (`D-RET`).

---

## 8. Verdict

**Ownership and versioning design:** APPROVED AS A DESIGN, WITH CONDITIONS. The model separates
definition, immutable version, execution, logical step and attempt, which is the minimum needed to
guarantee "editing a definition never changes a running execution" and "retry never becomes a new
execution". It is not approved for implementation until the decisions in §7 and
`WORKFLOW_SECURITY_AND_TEST_MATRIX.md` §9 are resolved.
