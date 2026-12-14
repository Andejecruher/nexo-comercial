# Workflow Authorization and Trigger Policy (Phase 2.8D.0)

**Status:** design only. No authority, policy, trigger or grant is implemented. Autonomous
principals remain blocked by design.

**Companions:** [engine architecture](WORKFLOW_ENGINE_ARCHITECTURE.md),
[ownership and versioning](WORKFLOW_OWNERSHIP_AND_VERSIONING_DESIGN.md),
[execution and recovery](WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md),
[security and test matrix](WORKFLOW_SECURITY_AND_TEST_MATRIX.md).

---

## 1. Seven authorities, seven decisions

A workflow touches several distinct decisions. Collapsing them into one "workflow permission" is
the most common source of privilege escalation.

| Authority | Decision | Identity | May **not** do |
| --- | --- | --- | --- |
| **Creator** | Create a definition | `tenant_id`, `actor_user_id`, `tenant.ai.workflows.manage` | Publish, execute, grant authority |
| **Publisher** | Publish an immutable version | `tenant_id`, `actor_user_id`, `tenant.ai.workflows.manage` + review evidence if required | Execute, grant runtime permissions |
| **Starter** | Start one execution | `tenant_id`, `actor_user_id`, `tenant.ai.execution`, capability, gate, resource | Choose another tenant, exceed own permissions |
| **Agent** | Request an execution or a tool within it | Agent identity + owning tenant; no personal permissions | Act as a human, self-grant, outlive revocation |
| **Automation** | Start an execution from a trigger | Persisted policy + verified trigger row | Use a fake human actor, exceed the policy |
| **Infrastructure** | Claim a step, recover, reconcile | Closed operation catalog | Any commercial effect |
| **Recovery actor** | Decide on `uncertain`/`blocked` work | Explicit recovery permission + evidence | Arbitrary "mark succeeded", resume revoked work |

Rules:

- **Configuration is not execution.** `tenant.ai.workflows.manage` creates and publishes; it does
  not start an execution and does not grant a tool.
- **The creator's permissions are not inherited indefinitely.** A manual execution re-reads the
  *starter's* live permissions. If the starter is revoked, the execution stops at the next
  boundary. The creator/publisher is not the execution authority.
- **No fake humans.** An automation is never represented by a synthetic user or a shared service
  account with human permissions.
- **No infrastructure super-scope.** `infrastructure` claims and recovers; it never authorizes a
  commercial effect.
- **No implicit authority from transport.** A Cloud Tasks identity, a signed request, an mTLS
  certificate or a provider webhook authenticates the transport; it does not authorize the
  commercial operation.

---

## 2. Authority for a manual execution

A manual execution is authorized by the intersection of:

1. an authenticated user with an active session;
2. an active `TenantContext` membership in the tenant;
3. live `tenant.ai.execution` permission;
4. `ai_execution` capability enabled;
5. the global execution gate on;
6. the tenant active;
7. a tenant-owned, active agent/topic/prompt;
8. a tenant-owned target resource (conversation, message, line);
9. the domain operation's specific permission;
10. the workflow/version published and enabled;
11. a valid, non-expired idempotency record;
12. no revocation event.

None of these is persisted as a permanent grant. All are re-read at admission and at every step.

---

## 3. Autonomous policy model (conceptual, blocked)

A future persisted policy for `inbound_provider` and `automation` must be an explicit, versioned,
revocable artifact. It is not an RBAC role and not a snapshot of a user's permissions.

### 3.1 Fields

| Field | Rule |
| --- | --- |
| `id` | UUID |
| `tenant_id` | Immutable owner |
| `policy_kind` | `inbound_provider` / `automation` (closed) |
| `workflow_definition_id` / `version_id` | Exact pinned version |
| `agent_id` | Tenant-owned agent, optional |
| `trigger_kind` | From the closed catalog (`inbound_message`, `scheduled`, `domain_event`, `workflow_requested`) |
| `trigger_selector` | Bounded, typed: line id, schedule id, event class + filter |
| `allowed_operations` | Closed operation names, never a wildcard |
| `allowed_resources` | Typed predicates on tenant-owned resources; no "any" |
| `limits` | Steps, duration, concurrency, frequency, tool calls |
| `state` | `draft` / `published` / `suspended` / `revoked` |
| `valid_from` / `valid_until` | Absolute timestamps |
| `version` | Monotonic; published versions immutable |
| `approved_by` | Actor who approved |
| `approval_evidence` | Bounded reference/hash; no secrets |
| `created_by` / `published_by` | Distinct facts |
| `revoked_by` / `revoked_at` / `revocation_reason` | Revocation evidence |

### 3.2 Non-escalation invariant

> A policy may not grant an operation, resource or scope that its approver could not grant at the
> moment of approval.

This requires checking the approver's authority against every allowed operation and resource at
approval time, and re-checking the approver's authority at runtime? No — the policy is durable
authority, but it must be **revocable** and bounded. The correct rule:

- **Approval-time:** the approver must hold the authority to grant each operation/resource.
- **Runtime:** the tenant, policy state, trigger, resource and operation are re-read. The policy does
  not need the approver's live permissions, because the approval is an explicit, audited,
  revocable delegation.
- **Revocation:** if the approver loses authority, the policy is reviewed/suspended by an
  administrative process; it is not silently invalidated by a background job. This is a product
  decision and must be approved.

### 3.3 Published policy ≠ effective authorization

A published policy is a **maximum envelope**. Effective authorization for a specific execution is
the intersection of:

`policy envelope ∩ tenant state ∩ workflow version state ∩ resource state ∩ capability ∩ gate ∩
operation-specific permission for the principal`

A policy never bypasses a capability, a gate, resource ownership or domain state.

### 3.4 Administration

- `tenant.ai.policies.manage` (proposed, catalogue only) creates drafts.
- Publication requires a second, explicit approval step with evidence. Separation of duties is a
  product decision; the design supports it.
- Revocation is immediate for new steps; in-flight steps abort at the next boundary.
- No tenant administrator can approve a policy for an operation they cannot grant.
- Platform administrators configure the catalogue, not a tenant's commercial authority.

### 3.5 What must never be persisted

- A snapshot of a user's permissions as permanent authority.
- A wildcard operation, resource or tenant.
- A credential, token or secret in the policy.
- A fake `approved_by` user.
- A policy without an expiry or review date.

### 3.6 Blocking condition

`inbound_provider`, `automation` and `platform_maintenance` remain **blocked** until:

1. the policy model is approved;
2. the approval workflow and separation of duties are approved;
3. revocation semantics are approved;
4. the two-tenant test matrix for autonomous triggers passes;
5. a product decision defines which triggers are commercially allowed.

No policy row is created in 2.8D.0.

---

## 4. Trigger catalog (closed)

| Trigger | Producer (real) | Transport auth | Execution identity | Owner | Principal | Policy | Resource | Idempotency | Frequency | Retries | Revocation | MVP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `manual` | Authenticated tenant HTTP request | JWT + active session + tenant context | `human_initiated` | Tenant + actor | Human | None (live delegation) | Conversation/message | `(tenant, idempotency_key)` / source message | User-driven | No auto-retry of the request | Permission/capability/gate revocation | **Yes (design)** |
| `inbound_message` | Verified provider webhook → inbox | Provider signature + line ownership | `inbound_provider` | Tenant of line | Provider | Required | Line + conversation | `(tenant, line, provider_event_id)` | Provider-driven | Bounded, no duplicate execution | Line/policy revocation | **No (blocked)** |
| `scheduled` | Scheduler job | Service identity + OIDC | `automation` | Tenant + schedule | Automation | Required | Schedule + resources | `(tenant, schedule_id, slot)` | Fixed cadence | Missed slot not replayed as new | Schedule/policy revocation | **No (blocked)** |
| `domain_event` | Durable outbox/inbox event | Internal durable event | `automation` | Tenant of event | Automation | Required | Event + resource | `(tenant, event_id, subscription_id)` | Event-driven | Idempotent consumption | Subscription/policy revocation | **No (blocked)** |
| `workflow_requested` | Authorized parent workflow step | Parent execution authority | `automation` or `human_initiated` | Tenant | Parent | Required for automation | Parent execution + child version | `(tenant, parent_execution, parent_step, child_index)` | Bounded depth ≤ 2 | Child failure does not loop | Parent/policy revocation | **No (blocked)** |

Rules:

- Transport authentication is not commercial authority.
- A trigger is data, not a grant. A verified webhook only proves the event came from the provider.
- A scheduled job does not acquire authority by running on time.
- A workflow cannot trigger itself recursively; cycle and depth guards are mandatory.
- The MVP admits only `manual` / `human_initiated`, and even that requires the producer design and
  its prerequisites.

---

## 5. Shared tool authorization for workflows

A workflow invokes tools through the **same** boundary as an AI run. There is no second privileged
runner.

### 5.1 Requirements per invocation

| Requirement | Enforcement |
| --- | --- |
| Execution identity | Persisted `workflow_execution_id` + `step_execution_id` + `attempt_id` |
| Principal | Persisted principal + actor; never model/payload |
| Policy | Live for manual; persisted envelope for autonomous (future) |
| Binding | Exact published version + closed operation catalog |
| Schema | Bounded JSON Schema subset |
| Resource binding | Tenant and resource re-read and matched |
| Specific permission | Per-operation permission set |
| Capability | Live capability check |
| Domain state | FSM/ticket/consent/quota |
| Gate | Live global gate |
| Idempotency | Persisted request hash + attempt |
| Fencing | `attempt_token`, lease, deadline |

### 5.2 Adaptation of the current frontier

The current `AiExecutionAuthorization.invoke` is coupled to `AiRun` and to
`AiToolCall` receipts. The adaptation must be explicit and limited:

- **AI steps** reuse it unchanged.
- **Domain steps** call a facade that performs the same checks and writes the workflow attempt
  receipt, then delegates to the same tenant/domain adapter. It must not duplicate the checks with
  different logic.
- The facade must not accept a model-supplied tool name, tenant, actor or resource.
- The facade must not exist for conversational AI runs; those keep the existing path.

### 5.3 Forbidden

- A workflow-only operation catalog that includes operations forbidden to the same principal
  elsewhere.
- A broader timeout, quota or retry policy for workflows.
- Skipping the receipt because "the workflow already has a receipt".
- Reusing `AiToolCall` for non-AI operations without an explicit contract review.

---

## 6. Revocation matrix

| Source | New executions | New steps | In-flight step | Confirmed effects |
| --- | --- | --- | --- | --- |
| Tenant suspended | Denied | Blocked | Aborts | Preserved |
| Membership suspended | Denied | Blocked | Aborts | Preserved |
| User deactivated | Denied | Blocked | Aborts | Preserved |
| Permission removed | Denied | Blocked | Aborts | Preserved |
| Capability disabled | Denied | Blocked | Aborts | Preserved |
| Agent disabled | Denied | Blocked | Aborts | Preserved |
| Tool binding removed | Denied | Blocked | Denied | Preserved |
| Workflow/version disabled | Denied | Blocked | Aborts | Preserved |
| Policy revoked (future) | Denied | Blocked | Aborts | Preserved |
| Gate off | Denied | Blocked | Aborts | Preserved |
| Deadline exhausted | — | Blocked | Aborts | Preserved |
| User cancel | — | Blocked | Aborts if not committed | Preserved |

Reuse `AuthorizationInvalidationEvent` and the per-request authoritative check. A published policy
or a cached decision is never the final word at the effect boundary.

---

## 7. Decisions that require approval

| ID | Decision | Alternatives | Proposal |
| --- | --- | --- | --- |
| A-1 | Autonomous policy schema | (a) reuse RBAC roles, (b) dedicated policy table, (c) per-workflow grants | (b) dedicated, versioned, revocable policy; (a) rejected because roles are not execution authority |
| A-2 | Separation of duties for publication | (a) one actor creates and publishes, (b) two actors | (b) if a tenant so requires; configurable, with evidence |
| A-3 | Approver revocation semantics | (a) auto-suspend policies when approver loses authority, (b) administrative review | (b) explicit review; (a) risks unexpected mass suspension |
| A-4 | Which triggers are commercially allowed | manual only / + scheduled / + inbound | manual only for the MVP |
| A-5 | Whether `tenant.ai.policies.manage` is a new permission | reuse `tenant.ai.configuration.manage` / new | new, catalogue-only; configuration is not policy authority |

No approval is assumed. These are recorded as pending in
`WORKFLOW_SECURITY_AND_TEST_MATRIX.md` §9.

---

## 8. Verdict

**Authority and trigger policy:** APPROVED AS A DESIGN, WITH CONDITIONS. The separation of seven
authorities and the non-escalation rule prevent the two classic failures: configuration-as-execution
and creator-as-permanent-authority. Autonomous triggers remain **blocked** until the policy model,
approval workflow and revocation semantics are approved and tested.

## Phase 2.8D.2 execution policy

The only new commercial principal is `human_initiated`; the worker gains no
authority by claiming work. Starting requires the `workflows_execution`
capability (global gate `TENANT_WORKFLOW_EXECUTION_ENABLED`, default false), an
active tenant/membership and `tenant.workflows.execution.start`. Reads and
cancellation do not depend on the operational gate. Configuration permissions
never grant execution, no grant is created automatically, and the three
execution permissions exist catalogue-only. Autonomous triggers remain blocked.
See `WORKFLOW_DURABLE_EXECUTION.md`.

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 resume policy

Resuming a wait is not a new trigger. The original execution principal is re-read
(tenant, user, membership, start permission, capability, definition, gate, deadline);
the event grants nothing. Manual delivery additionally requires the catalogue-only
`tenant.workflows.execution.resume` permission and records the resuming actor as
evidence only. `inbound_provider`, `automation` and `platform_maintenance` remain
blocked, as do scheduled/inbound/domain-event producers. The persisted autonomous
policy model is still design-only (`WORKFLOW_TRIGGER_BOUNDARY_AND_AUTONOMY.md`).
