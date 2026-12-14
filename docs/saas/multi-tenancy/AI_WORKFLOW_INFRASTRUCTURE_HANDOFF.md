# AI Workflow Infrastructure Handoff (Phase 2.8 input)

**Phase produced:** 2.7H (documentation only).
**Status:** contracts identified; no AI feature, tool or workflow is implemented or enabled.
**Rule:** this document does not authorize Phase 2.8 work. It lists what the
existing infrastructure already provides and what must be designed.

No tenant is enabled. `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. No AI tool may
reach a private tenant resource until Phase 2.8 defines and verifies its own
authorization contract.

## 1. Principle: the agent is not a privileged user

An AI agent, workflow or tool run is a **principal with a persisted owner**, not
a global actor. It must never inherit `platform_admin`, `infrastructure` or
"verified tenant" as commercial authority. Every effect is authorized from
persisted rows (tenant, actor, membership, permission, capability, resource
ownership) exactly like a human request.

The reserved durable context kind is `ai` (`backend/src/services/jobs/durable-job-context.ts`).
It is a **label for who runs**, not a grant. A structurally valid context never
confers authority.

## 2. Contract areas and current state

Legend: **E** = existing and verified in 2.7; **F** = future, must be designed in 2.8.

| Area | Contract | State | Evidence / owner |
| --- | --- | --- | --- |
| Tenant owner | Every private resource carries or derives `tenant_id`; repositories merge the scope tenant last | E | `TENANT_WORKSPACE_CONTEXT.md`, scoped repositories |
| Actor / principal | `TenantContext` (user, membership, roles, permissions, capabilities, tenant status) | E | `backend/src/services/tenants/tenant-context.service.ts` |
| Durable job | `DurableJobContext` kinds `user/provider/infrastructure/historical`, `ai` reserved | E (kinds) / F (AI run model) | `DURABLE_JOB_CONTEXT_AND_OWNERSHIP.md` |
| Correlation ID | Per-event correlation persisted on inbox/outbox/invalidation rows | E | `OPERATIONAL_OBSERVABILITY.md` |
| Target resource | Resolved through a verified scope, never from a payload snapshot | E | `BULK_AND_EXPORT_OWNERSHIP.md` |
| Execution identity | Random per-attempt token (`attempt_token`), lease holder | E for bulk/outbox; F for AI runs | migration 88, `outbox_events.send_attempt_token` |
| Idempotency | Tenant-scoped key anchored on a persisted domain row | E for messaging/campaign/bulk; F for tool calls | `TenantOutboundMessagingService`, `CampaignExecution` |
| Specific authorization | Domain permission + capability + resource ownership re-read before the effect | E | `CAPABILITY_AUTHORIZATION.md`, `TENANT_BULK_ACTIONS_AND_EXECUTION.md` |
| Technical quotas | Token buckets per line/tenant/destination; semaphores global/tenant/line | E | `DISTRIBUTED_RATE_LIMITING.md`, `DISTRIBUTED_CONCURRENCY_CONTROL.md` |
| Rate limiting | Shared PostgreSQL token bucket, DB clock, atomic multidimensional acquire | E | `rate_limit_buckets`, `DistributedRateLimiter` |
| Concurrency | Leased slots with token-fenced renew/release, fail closed | E | `DistributedSemaphore` |
| Fairness | Durable round-robin tenant cursor shared by outbox and bulk claims | E | `tenant_work_scheduler` |
| Revocation | Session policy per request; durable invalidation events; WS revalidation | E | `SESSION_REVOCATION_AND_HTTP_AUTHORIZATION.md` |
| Recovery | Uncertain results quarantined, never auto-resent; no generic admin replay | E (guarantee) / F (policy) | `JOB_RECOVERY_AND_RECONCILIATION.md` |
| Evidence | Attempt token, intent identity, terminal states, append-only campaign milestones | E | migrations 82/88 |
| Audit | Structured logs with bounded labels; no private payload | E | `OPERATIONAL_OBSERVABILITY.md` |
| External effects | Provider call fenced by a pre-call attempt; uncertain result quarantined | E | `WORKERS_AND_EVENTS.md` §send-attempt fence |

## 3. Per-workflow contract requirements

Each future capability must answer every row below before it can execute on a
private resource. "Existing" means it can reuse a 2.7 mechanism; "future" means
2.8 must add a contract and a test.

### 3.1 AI agents

| Requirement | Reuse | Must be defined in 2.8 |
| --- | --- | --- |
| Tenant owner | Scoped repository | Agent run ownership row (tenant, membership, actor) |
| Principal | `TenantContext` + `DurableJobContext(kind: 'ai')` | What an agent may do on behalf of its actor |
| Authorization | Permission/capability re-read | Per-tool-call authorization, not per-run only |
| Quotas | Token bucket / semaphore | AI-specific budget dimensions (model calls, documents, browser minutes) |
| Revocation | Session policy + invalidation | Stopping a run and its pending tool calls |
| Recovery | Uncertain quarantine | Which agent effects are replayable and which are not |
| External effect | Outbox pattern | Provider/model calls are not exactly-once; evidence policy |

### 3.2 Tools

A tool call is an effect. It needs: owner, principal, target resource, specific
authorization, idempotency identity, quota, attempt fencing, terminal state and
audit. Reusing `infrastructure` scope would make every tool universal: **forbidden**.

### 3.3 Workflows and automations

Reuse the durable job + outbox + fairness + admission chain. A workflow step is a
job item with persisted intent, never an in-memory chain that can silently resume
in another owner's context.

### 3.4 Handover

Handover changes who is responsible. It must be a domain operation (tickets
handover), authorized by the current and target membership, with an audit trail;
the AI cannot assign itself an owner.

### 3.5 Document processing

Documents are private media: tenant-owned storage, signed access, no public
bucket, no cross-tenant cache key. Processing output inherits the input owner.

### 3.6 Browser executions

A browser session is an external effect with credentials. It must run under a
tenant-scoped identity, never a shared browser profile, with bounded lifetime,
revocation and evidence. No browser tool may act on a private resource in 2.7H.

### 3.7 Multicotizador

Commercial quotation data is tenant-private. Any provider integration must be
keyed by persisted tenant/line credentials, never a global fallback.

### 3.8 Communicating results through WhatsApp

Reuse `TenantOutboundMessagingService` + outbox + token bucket + semaphore. The
AI result is a message body; it does not get a bypass, a higher quota or a
different consent rule. Campaign exclusions and consent apply to AI-originated
sends exactly as to human ones.

## 4. What Phase 2.8 must NOT assume

- That `kind: 'ai'` in a durable context grants any permission.
- That an internal authenticated caller (Cloud Tasks, Scheduler, another service)
  may choose arbitrary operations or tenants.
- That `verified-tenant` replaces a permission check.
- That a rate-limit bucket is an authorization boundary (it is a budget).
- That a lease expiry proves an external call finished.
- That a signed URL is single use.
- That the infrastructure scope is a commercial super-scope.

## 5. Suggested first Phase 2.8A deliverable

A design-only checkpoint: AI run ownership model, tool authorization matrix,
quota dimensions, revocation semantics and recovery policy, with the existing
contracts above mapped to each requirement and explicit open decisions. No tool
enabled on private resources until that matrix has tests equivalent to
`tenant-bulk-actions.postgres.test.ts`.

## Phase 2.8C handoff

A workflow producer must reconstruct its own persistent trigger, policy, tenant and resource grant before requesting AI execution. It must not reuse `historical_compat`, configuration actor permissions, or the worker's infrastructure scope. The runtime can reuse exact binding, argument validation and invocation fencing once an authorized producer and appropriate domain adapters exist. No workflow or automation implementation was started.

Phase 2.8C.1 supplies the reusable pieces: the default-off `human_initiated` admission, live
delegation, transaction-bound tenant adapters and recovery/fencing. A 2.8D producer still must not
reuse `human_initiated` for automation, must not treat a trigger or configuration permission as
execution authority, and must define its own persisted policy and resume contract. See
[delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).
