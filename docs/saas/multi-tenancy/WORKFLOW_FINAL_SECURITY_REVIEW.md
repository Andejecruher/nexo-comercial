# Workflow Final Security Review (Phase 2.8D.5E)

**Reviewer stance:** adversarial re-reading of the implemented surfaces, not an
assumption that earlier conclusions are correct. **This is an internal review
by the implementing agent. It is not an independent professional audit and no
external sign-off exists** (`D-REVIEW` remains a commercial blocker).

**Scope:** workflow configuration and execution, AI execution producer and
worker, waits/events/resume, effect receipts, recovery, retention and
operational wiring. Migrations 89–96.

## 1. Execution surface inventory

Every surface that can create, admit, claim, execute, confirm, wait, resume,
cancel, recover, expire or read.

| Surface | Producer | Auth / principal | Owner & permission | Gate / capability | Binding, idempotency, fencing | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| `POST /tenant/workflows/:definitionId/executions` | `WorkflowExecutionController.start` | JWT + active session + TenantContext | Tenant; `tenant.workflows.execution.start` | `workflows_execution` + `TENANT_WORKFLOW_EXECUTION_ENABLED` + consumer | Owned published version, pinned digest; idempotency key + request hash; durable admission | `workflow-execution.postgres` |
| `GET /executions/:id`, `/steps`, `/result`, `/waits` | Controller | JWT + context | Tenant; `...execution.read` | None (inspection always allowed) | Tenant-scoped query; opaque 404 | `hides foreign executions...` |
| `POST /executions/:id/waits/:waitId/resume` | Controller | JWT + context | Tenant; `...execution.resume` | Operational gate of the wait workflow | Wait ∈ execution ∈ tenant; catalogue event; payload schema; idempotency; deferred checkpoint | `workflow-waits.postgres` |
| `POST /executions/:id/cancel` | Controller | JWT + context | Tenant; `...execution.cancel` | None | Tenant-scoped; terminal guard; fences attempts | `stops a concurrent cancellation...` |
| `POST/PATCH/GET /tenant/workflows...` (configuration) | `WorkflowConfigurationController` | JWT + context | Tenant; `configuration.read/manage/publish` | None (configuration never executes) | Tenant-owned; immutable published version + digest | `workflow-configuration.postgres` |
| `POST /tenant/ai/executions`, status/result/cancel | `AiExecutionController` → `AiExecutionProducer` | JWT + context | Tenant; `tenant.ai.execution` | `ai_execution` + `TENANT_PRIVATE_AI_EXECUTION_ENABLED` | Server-resolved selection; strict body; owner predicate; attempt token | `ai-execution-producer.postgres` |
| `AiExecutionWorker.runOnce` | Worker (wired behind default-off gates) | Internal process | Tenant from run | Same gates re-read live | `FOR UPDATE SKIP LOCKED`, lease + heartbeat, fencing | `ai-durable-dispatch.postgres` |
| `WorkflowExecutionRunner` | Runner (wired behind default-off gates) | Internal process | Tenant from execution | Live re-read per step | Claim `SKIP LOCKED`, attempt token, checkpoint | `workflow-claim.multiprocess` |
| `WorkflowExecutionRepository.admit/claimNext/resume/consumeEvent/expire/cancel` | Repository | Branded tenant scope | Tenant | Service-level | Raw SQL + guards | multiple suites |
| `AiExecutionDispatchRepository.claimNext/recoverExpired/expireDeadlines` | Repository | Internal | Tenant from conversation | Live | Fenced lease, no budget reset | `ai-durable-dispatch` |
| `ConversationBulkRepository.claimTenantItems` | Bulk worker | Internal | Tenant via job | n/a | Shared cursor, attempt token | `bulk-fairness` |
| Direct Prisma writes | Repositories only; no workflow writer in scripts | n/a | n/a | n/a | Guard triggers backstop | `enforces ownership... with raw SQL` |
| Historical admin AI routes | Contained platform-only surface | Platform admin | Not tenant execution | Not the private path | Historical classification | `admin-ai-containment.postgres` |

No alternative write path to workflow executions, waits, events or effects was found outside
these services and their repositories. The consumers are wired in `worker.ts` behind default-off
gates (`WorkflowConsumerRuntime`); no process was deployed and no gate was enabled in this
checkpoint (see `WORKFLOW_OPERATIONAL_READINESS.md`).

## 2. Transversal authority audit

| Property | Result | Evidence |
| --- | --- | --- |
| Configuration does not grant execution | Holds | `registers configuration permissions as catalogue-only and grants no execution`; `refuses an owner or configuration-only member without the execution permission` |
| Publication does not grant execution | Holds | Same; start additionally requires capability + gate + consumer |
| Start does not grant arbitrary resource access | Holds | Server-side selection; tool frontier re-reads resource ownership |
| Infrastructure does not grant commercial authority | Holds | Gates default off; no tenant enabled |
| Event ID does not grant authority | Holds | Event is durable transport; resume revalidates tenant, principal and resource |
| Correlation key does not grant authority | Holds | Match is tenant + event type + resource; payload is schema-validated |
| Resume does not change the original principal | Holds | `never transfers authority: a revoked original principal blocks resume` |
| Retry does not widen permissions | Holds | Budget counters never reset; authority re-read |
| Recovery does not inherit obsolete authority | Holds | Live revalidation on every step; heartbeat never restores revoked authority |
| AI child does not widen parent authority | Holds | Child is admitted through the same live frontier; parent-child cancellation |
| Tool result does not grant authority | Holds | `treats tool results as untrusted and blocks a fake model redirect` |
| Owner without operational permission stays blocked | Holds | Execution permission is separate from ownership |
| Authorization is checked before each effect and confirmation | Holds | Frontier before invoke; receipt confirmation is fenced |
| Invalidation delay does not allow new revoked effects | Holds by authoritative re-read | HTTP and step paths re-read live state; the Pub/Sub message is only an accelerator |

## 3. Physical integrity (migrations 89–96)

Verified by the migration suites with raw SQL, not only through Prisma:

- Tenant ownership: `(tenant_id, id)` unique keys and composite FKs on executions,
  steps, attempts, effects, waits and events.
- Version binding: execution → `(tenant, definition, version)`; digest pinned; published only.
- Immutability: definition/version guards, execution identity guard, step identity
  and terminal checkpoint guard, attempt evidence guard, wait identity and terminal guard,
  event consumption guard.
- Deferred constraints: wait consumption and the succeeded-step checkpoint commit together.
- Terminal states: never return to pending; result immutable; evidence cannot be deleted.
- Counters: attempt/failure counters cannot decrease.
- Cross-tenant attempt: rejected physically.

## 4. Data and secret handling

Synthetic sentinels are used by the DTO tests. Projections are allowlists:

- `WorkflowWaitDto`: id, stepId, status, eventType, expiresAt, consumedAt, createdAt.
  Correlation key, expected schema, payload, resource id and resuming actor stay server-side.
- `WorkflowExecutionDto`: no input, request hash, idempotency key, attempt token, lease or worker id.
- AI execution DTOs: summarized result with a maximum length; no prompt, reasoning, token or credential.

Documented functional surfaces that necessarily hold sensitive data: `workflow_executions.input`,
`workflow_waits.payload`, `workflow_event_inbox.payload`, AI prompts/results in `ai_runs`, and
attempt/lease tokens in the database. They are protected by tenant scope and are not exposed
through DTOs. No universal redaction guarantee is claimed from a single sentinel.

## 5. Findings

| ID | Severity | Class | Evidence / location | Impact | Recommendation | State |
| --- | --- | --- | --- | --- | --- | --- |
| SEC-WF-01 | Medium | Confirmed limitation (fairness/liveness) | `tenant-work-scheduler.service.ts`; `work-class-fairness.postgres.test.ts` | A work class could be deferred indefinitely for one tenant while another class served it; no data loss or unauthorized effect | Partition the cursor by work class | **Corrected in 2.8D.5.1** (migration 97, regression inverted) |
| SEC-WF-02 | Low | Operational limitation | `src/worker.ts` | Enabling a worker flag without a consumer would be a false declaration | Deploy a real consumer with its own identity before enabling | **Wired in 2.8D.5.1 behind default-off gates**; not deployed |
| SEC-WF-03 | Medium | Accepted convergence limit | `DISTRIBUTED_AUTHORIZATION_INVALIDATION.md`; local sample p95 1506 ms | Revocation is not instant everywhere; a stale process could attempt an operation | Authoritative re-read before effects (present); accept a documented bound | Open (`RB-INV`) |
| SEC-WF-04 | Medium | Legal/privacy limitation | No retention policy covers workflow/AI evidence | Data kept indefinitely; no approved legal period | Approve periods and a dry-run policy; never purge active/uncertain evidence | Open (`D-RET`) |
| SEC-WF-05 | Medium | Operational limitation | Uncertain effects have no administrative reconciliation | An uncertain effect stays quarantined | Approve a scoped, audited reconciliation contract (not implemented) | Open (`D-REC`) |
| SEC-WF-06 | Low | By design | `workflow_event_catalog`: one enabled manual event, one blocked inbound event | No autonomous trigger can start a workflow | Keep blocked until an approved policy exists | Contained (`RB-WF-AUTONOMY`) |
| SEC-WF-07 | Low | Evidence gap | `WORKFLOW_ADVERSARIAL_TEST_MATRIX.md` ADV-01..03 | Prototype pollution / env access / foreign ticket had no dedicated hostile test | Add targeted tests | Partially closed: ADV-01/02 now DIRECT; ADV-03 open |

### Discarded hypotheses

| Hypothesis | Why discarded |
| --- | --- |
| SQL injection in workflow raw queries | Tagged `Prisma.sql` parameters only; identifiers static |
| Cross-tenant read through UUID probing | Tenant predicate merged in queries; opaque 404 |
| DTO leaks attempt token / prompt / lease | Allowlisted projections with exact-key tests |
| Terminal execution revived via SQL | Guard trigger rejects status change from terminal |
| Duplicate effect after crash | Receipt adopted; `keeps a committed receipt and adopts it...` |

### Insufficient evidence

- Independent external security review: **not performed**. This document cannot
  substitute for it.
- Production-scale contention and capacity: not measured.

## 6. Verdicts of this review

- **A. Authorization and ownership:** APPROVED.
- **B. Adversarial security:** APPROVED WITH EXPLICIT CONDITIONS (3 PARTIAL
  rows and no independent review).
- **C. Data protection:** APPROVED WITH EXPLICIT CONDITIONS (retention pending).
- **D. Independent assurance:** BLOCKED BY INSUFFICIENT EVIDENCE (no external review).

## Phase 2.8D.5.1 update

- SEC-WF-01 corrected: the cursor is partitioned by work class (migration 97)
  and the historical skew regression now asserts the correction.
- SEC-WF-02 wired behind default-off gates (`WorkflowConsumerRuntime`,
  `DurableAiExecutionDispatcher`); not deployed.
- Adversarial matrix: #13/#16/#17/#19/#32 moved from PARTIAL to DIRECT with
  executed tests; remaining PARTIAL are #9, #11, #18.
- No new authorization bypass or duplicate effect was found.
