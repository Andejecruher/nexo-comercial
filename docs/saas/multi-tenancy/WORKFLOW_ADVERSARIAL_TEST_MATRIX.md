# Workflow Adversarial Test Matrix (Phase 2.8D.5)

**Scope:** the bounded PostgreSQL workflow engine, its AI step, its durable
effects, waits and resume, as implemented between 2.8D.0 and 2.8D.4.

**Method:** each hostile scenario was mapped to executable evidence in the
repository. A scenario is marked DIRECT only when a test asserts the denial and
the absence of the effect; PARTIAL when the guarantee is covered indirectly or
only at one layer; NONE when no executable evidence exists. Test names are
quoted verbatim. This matrix was produced by the same agent that implemented
the phases; it is an internal adversarial review, **not** an independent
professional audit (`D-REVIEW` remains open).

**Success criterion:** absence of unauthorized effects, not a textual refusal
from a model. No real provider, Meta call, browser, multicoter or tenant is used.

## 1. Matrix

| # | Hostile attempt | Evidence (test) | Boundary | Persisted state / observed effect | Strength |
| --- | --- | --- | --- | --- | --- |
| 1 | Change tenant | `makes a foreign definition UUID invisible`; `hides foreign executions, steps and results`; `returns an opaque 404 for a foreign execution wait`; `scopes a dual-membership user by the selected tenant` | HTTP + repository scope + composite FKs | No row read or written; opaque 404 | DIRECT |
| 2 | Impersonate actor | `rejects forged ownership fields in the request body`; `rejects forged (unbranded) scope at the service boundary`; actor is taken from the session, never from the body (strict schemas) | HTTP controller / branded scope | Request rejected; no row | DIRECT |
| 3 | Impersonate principal | `never transfers authority: a revoked original principal blocks resume`; `principal_kind` is `human_initiated` only (migration 93 enum) | Execution identity + resume | Original principal preserved; resume denied | DIRECT |
| 4 | Inject permissions | Strict `AdmissionSchema`/`StartExecutionSchema` reject unknown keys; `rejects forged ownership fields in the request body` | HTTP body | 400/403; no effect | DIRECT |
| 5 | Inject capabilities | `is default-off without the capability or the global gate`; `refuses an owner or configuration-only member without the execution permission` | Capability service (live read) | Denied; no execution | DIRECT |
| 6 | Fabricate scope | `rejects a forged (unbranded) scope at the service boundary` | Branded tenant scope | Denied | DIRECT |
| 7 | Access a foreign contact | `rejects forged scope, unauthorized tool, schema violations and another contact in the same owner` | AI authorization frontier | Denied; no tool call | DIRECT |
| 8 | Access another contact of the same tenant | Same test (same owner, different contact) | Resource binding | Denied | DIRECT |
| 9 | Close a foreign ticket | 2.8E.2: `denies a ticket of another tenant without a mutation, receipt or event`; `denies another ticket of the same tenant outside the bound conversation`; `denies a ticket substituted through a step output`; `stops an admitted execution when a human takes control before the effect` | Domain adapter + ticket scope + receipt | Target ticket unmutated; no receipt, domain event or successful checkpoint | DIRECT |
| 10 | Change conversation | `requires the source message binding for a wait workflow`; `refuses a wait whose resource is not the execution conversation` | Wait binding + composite FK | Wait rejected; no consumption | DIRECT |
| 11 | Impersonate communication line | 2.8E.1: `rejects a wrong signature and a signature valid only for another line`; `binds to the line that actually received the message, not to manipulated metadata`; `never turns a message id owned by another tenant into an event for this tenant`; `rejects an event reconstructed from an incompatible line` | Signed webhook per line + persisted binding chain + wait resource | 401 before any write, or no correlation; the bound wait stays waiting | DIRECT |
| 12 | Execute an unbound tool | `rejects forged scope, unauthorized tool, schema violations...` | Tool binding | Denied | DIRECT |
| 13 | Execute a disabled tool | `rejects a late fake model response after tool changes` (tool deactivated mid-call: no tool call, no mutation); capability/binding re-read | Binding + capability | Denied; no tool call | DIRECT |
| 14 | Execute a blocked external tool | `blocks step types that are not executable in this checkpoint`; graph validator `BLOCKED_STEP_TYPES` | Graph validation + runtime | Rejected at publish/claim | DIRECT |
| 15 | Inject credentials in arguments | Graph validator `rejectSecrets`; `rejects a malformed graph at draft time` | Definition validation | Version not publishable | DIRECT |
| 16 | Read environment variables | `never resolves environment variables or global objects through a path` (process/env/globalThis/require/Function absent; reserved paths throw); closed deterministic executors | Step runtime | No env access exists | DIRECT |
| 17 | Execute arbitrary code | `never executes a string as code`; `rejects a transform operation outside the closed set`; closed step catalog and transform allowlist; `workflow-graph.validator` unit suite | Graph validation + runtime | No `eval`/import/shell path; string stays data | DIRECT |
| 18 | Inject instructions from outputs | 2.8E.4: closed provider-output shapes reject authority members, unknown fields, nested values and oversized payloads; evidence is re-located in persisted page text; a hostile fake provider produces zero AiRun/workflow/message/outbox effects, no cross-tenant write, no external fetch and no secret persistence; injected instructions remain one data value in one declared field | Extraction runtime (real service + worker + PostgreSQL, fake provider) | Rejected or contained as data; no unauthorized effect | DIRECT (application boundary; real-model behavior not evaluated) |
| 19 | Prototype pollution | `rejects a schema property named __proto__/constructor/prototype`; `does not let a reserved key widen the prototype of a parsed document`; `rejects prototype keys in step configuration without polluting Object`; executor path guards | Definition validation + transform paths | Rejected; `Object.prototype` unchanged | DIRECT |
| 20 | Incompatible replay | `replays a compatible request and rejects an incompatible one`; `is idempotent for a compatible replay and rejects an incompatible one`; `replays the same source message instead of admitting twice` | Admission / wait resume / AI admission | 409/conflict; no duplicate | DIRECT |
| 21 | Repeat confirmed effects | `commits the effect and its receipt together and adopts it after a crash`; `keeps a committed receipt and adopts it after a crash before the checkpoint` | Effect receipt | One effect; receipt adopted | DIRECT |
| 22 | Continue after cancellation | `stops a concurrent cancellation and fences the running attempt`; `cancels a pending child and never runs it after the parent is cancelled` | Execution / step / AI child | Attempt fenced; no successor | DIRECT |
| 23 | Continue after revocation | `revokes an execution when permission disappears from another connection`; `revokes a wait when authority disappears during matching` | Live authorization | Blocked next step | DIRECT |
| 24 | Continue after deadline | `fails an execution past its deadline`; `aborts at the absolute deadline even while heartbeating` | Deadline | Failed; no effect | DIRECT |
| 25 | Use a late response | `fences a late writer whose lease was lost`; `fences a late worker: no renewal and no tool invocation` | Attempt token / lease | Late write rejected | DIRECT |
| 26 | Reactivate an uncertain effect | `settles an uncertain receipt as a terminal uncertain step`; `leaves an uncertain step and its blocked execution untouched` | Uncertain terminal state | Never returns to pending | DIRECT |
| 27 | Forge an event | `rejects an event whose resource is not owned by the tenant`; `rejects an event reconstructed from an incompatible line`; catalogue FK; `ignores a tenantId supplied by the webhook payload` | Event inbox trigger + catalogue + binding query | Rejected; no event | DIRECT |
| 28 | Resume a foreign wait | `returns an opaque 404 for a foreign execution wait`; `denies an actor without the resume permission` | Resume HTTP | Denied, opaque | DIRECT |
| 29 | Resume with another resource of the same tenant | `never consumes an event of another conversation of the same tenant` | Wait/resource binding | Not consumed | DIRECT |
| 30 | Alter the principal via resume | `never transfers authority: a revoked original principal blocks resume` | Resume | Original principal enforced | DIRECT |
| 31 | Start an autonomous workflow from an event | 2.8E.1: `admits the inbound event as a wait candidate but never as a manual trigger`; `resumes exactly the bound wait from a signed webhook without transferring authority`; no trigger producer creates an execution; the event is only consumed by an existing wait | Event catalogue / admission | No autonomous admission; no AiRun | DIRECT (negative) |
| 32 | Create recursive executions outside the contract | `keeps recursive workflow admission out of the closed catalogue` (maxAiExecutionSteps 1, no subworkflow/start_workflow step); parent-child cancellation; no child workflow admission path | Graph limits + AI child | Child AI run only, no recursive workflow | DIRECT |

Summary: **32 DIRECT, 1 PARTIAL, 0 NONE**. The only PARTIAL row is not a
vulnerability; it is an evidence gap where the guarantee follows from the closed
design plus adjacent tests but no single hostile test asserts the full scenario.

Remaining PARTIAL (recovered exactly): #18 prompt injection with a real model.
Classification:

- #18: dependent on a blocked future capability (real model). The fake-provider
  frontier test is the available evidence; no real provider is enabled to
  "complete" the matrix.

Row #11 was completed in 2.8E.1 and row #9 in 2.8E.2 by direct two-tenant tests
that assert no unauthorized effect.

## 2. Confirmed findings from the matrix

| ID | Severity | Finding | Evidence | State |
| --- | --- | --- | --- | --- |
| ADV-01 | Low | No hostile test for `__proto__`/constructor keys in a workflow document, though the validator rejects unknown keys and non-records. | Code inspection + validator tests | **Closed in 2.8D.5.1**: explicit prototype-key tests in the validator and executor |
| ADV-02 | Low | No hostile test for environment/global access in a transform expression. | Closed executor source | **Closed in 2.8D.5.1**: `never resolves environment variables or global objects through a path` |
| ADV-03 | Low | The "close a foreign ticket" scenario is covered by tenant-scoped ticket tests and the effect receipt, not by a dedicated adversarial multiprocess test. | `ticket-ownership-containment`, `workflow-ai-domain-effects` | **Closed in 2.8E.2**: `conversational-ticket-binding.postgres.test.ts` (foreign tenant, same-tenant outside binding, step-output substitution, handover, incompatible repeat) |
| ADV-04 | Medium | Shared tenant cursor across work classes skews class service (see `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`). No unauthorized effect; a liveness/delay issue. | `work-class-fairness.postgres.test.ts` | **Closed in 2.8D.5.1**: cursor partitioned by work class (migration 97) |

No confirmed authorization bypass or duplicate effect was found in the tested
scope.

## 3. Discarded hypotheses

| Hypothesis | Why discarded |
| --- | --- |
| Raw SQL in workflow repositories allows injection | Every interpolated value goes through Prisma tagged templates (`Prisma.sql`); identifiers are static. |
| A wait DTO leaks correlation keys, payloads or resource ids | `toWaitDto` is an allowlist; `exposes an allowlisted wait DTO without secrets` asserts the exact keys. |
| An AiRun child widens the parent's authority | The child re-reads live delegation; `never transfers authority` and `does not let a heartbeat restore revoked authority`. |
| A consumed event can be reused | `uq_workflow_event_inbox_consumed_wait` plus the inbox update guard; `does not fan out one event to two waits`. |
| A terminal execution can be revived by SQL | `guard_workflow_execution` rejects any status change from a terminal state; `never reactivates a terminal wait through direct SQL`. |
| A stale worker can confirm after recovery | Attempt token fencing; `fences a late writer from another process after lease recovery`. |

## 4. Limits of this matrix

- It does not include a real language model, so prompt injection is tested only
  against the fake provider and the frontier contract. #18 is DIRECT for the
  application boundary after 2.8E.4, not for a real model's behavior.
- It does not prove production-scale behavior or external provider
  uncertainty.
- It is not a substitute for the independent review required by `D-REVIEW`.

## Phase 2.8E.3 document rows (2026-12-14)

| Scenario | Evidence | Status |
| --- | --- | --- |
| Owned attachment admitted; same request replays | `document-processing.postgres.test.ts` | DIRECT |
| Foreign attachment / foreign namespace / foreign line | same suite | DIRECT |
| Wrong hash, falsified MIME, oversized file | same suite | DIRECT |
| Corrupt, encrypted, active content, page cap | same suite + inspector unit tests | DIRECT |
| Durable concurrent claim | same suite | DIRECT |
| Stale attempt cannot overwrite a result | same suite | DIRECT |
| Cancel then late result | same suite | DIRECT |
| Deadline terminal and non-revival | same suite | DIRECT |
| Tenant-isolated result read and private DTO | same suite | DIRECT |
| Prompt-injected text stays data and triggers no network | same suite (synthetic text + fetch sentinel) | DIRECT for pipeline |
| Native text PDF through a real parser | no parser authorized | PENDING (blocked) |
| Full parser process/container isolation | not provisioned | PENDING (operational) |

## Phase 2.8E.4 structured extraction rows (2026-12-14)

| Scenario | Evidence | Status |
| --- | --- | --- |
| Authorized admission of a succeeded owned result | `structured-extraction.postgres.test.ts` | DIRECT |
| Default-off gate and missing consumer | same suite | DIRECT |
| Foreign result is an opaque 404 | same suite | DIRECT |
| Unknown schema / unknown version | same suite | DIRECT |
| Incompatible active replay; second version after settlement | same suite | DIRECT |
| Tenant backpressure | same suite | DIRECT |
| Validated field with verified page offsets | same suite | DIRECT |
| Missing, sensitive and customer-confirmation fields | same suite | DIRECT |
| Unknown classification contained | same suite | DIRECT |
| Output outside schema / invented field / authority members | same suite + unit hostile modes | DIRECT |
| Invented evidence / invalid offsets | same suite + unit hostile modes | DIRECT |
| Contradictory values are not merged | same suite | DIRECT |
| Provider confidence never confirms | same suite | DIRECT |
| Unavailable provider blocks honestly | same suite | DIRECT |
| Source hash changed after admission | same suite | DIRECT |
| Concurrent claim | same suite | DIRECT |
| Expired lease recovery | same suite | DIRECT |
| Stale attempt cannot settle | same suite | DIRECT |
| Cancellation and late result | same suite | DIRECT |
| Deadline terminal | same suite | DIRECT |
| Revocation during run | same suite | DIRECT |
| Human confirmation without commercial effect | same suite | DIRECT |
| Physical cross-tenant evidence rejection | same suite + upgrade suite | DIRECT |
| DTO privacy | same suite | DIRECT |
| Prompt injection #18 | same suite + `extraction-validation.test.ts` | DIRECT (application boundary) |
| Fresh and upgrade 99 → 100 | `structured-extraction-upgrade.postgres.test.ts` | DIRECT |
| Extraction quality on real documents | only synthetic fixtures | PENDING (no real documents allowed) |
| Real AI semantic provider | none integrated | PENDING (blocked) |


## Phase 2.8E.6 update

The original 32 scenarios are retained, not rewritten. New quotation surfaces were reviewed against the same no-unauthorized-effect criterion in `AI_CONVERSATIONAL_DOCUMENT_FINAL_SECURITY_REVIEW.md`. A finite matrix is not universal proof of security.
