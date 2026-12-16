# Workflow Security and Test Matrix (Phase 2.8D.0)

**Status:** design only. No security control, test, migration or feature is implemented by this
document. All tests described below are **proposed**.

**Companions:** [producer design](AI_AUTHENTICATED_EXECUTION_PRODUCER_DESIGN.md),
[engine architecture](WORKFLOW_ENGINE_ARCHITECTURE.md),
[ownership and versioning](WORKFLOW_OWNERSHIP_AND_VERSIONING_DESIGN.md),
[execution and recovery](WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md),
[authorization and triggers](WORKFLOW_AUTHORIZATION_AND_TRIGGER_POLICY.md),
[ADR-007](ADR-007-bounded-postgresql-workflow-engine.md).

Classification legend for the threat model:

- **CD** — confirmed defect in current code with evidence.
- **CSR** — confirmed structural risk: reachable code shape that does not grant authority today
  but could if wired incorrectly.
- **PR** — potential risk introduced by the proposed design; mitigated by a requirement.
- **FR** — future requirement; not applicable until a blocked feature exists.
- **PG** — process/evidence gap in the current verification, not a code defect.

---

## 1. Threat model (expanded)

| ID | Threat | Class | Evidence / rationale | Required mitigation | Verified by |
| --- | --- | --- | --- | --- | --- |
| W-T01 | Cross-tenant definition read/write | PR | Composite owner + tenant predicate | `(tenant_id, id)` FKs, tenant-leading queries, two-tenant tests | PG-WF-01, HTTP-WF-01 |
| W-T02 | Cross-tenant version binding | PR | Version must belong to the same tenant and definition | Composite FK `(tenant, definition, version)`; binding trigger | PG-WF-02 |
| W-T03 | Forged trigger | PR | A payload cannot select an execution principal | Persisted trigger row + server-resolved identity; no trigger from body | PG-WF-03, HTTP-WF-02 |
| W-T04 | Unauthorized automation | PR | Autonomous principals are blocked | No policy row; principal denied at admission | PG-WF-04 |
| W-T05 | Privilege escalation via step | PR | A step could request an operation the principal lacks | Per-step permission/capability/resource re-read | PG-WF-05 |
| W-T06 | Policy bypass | PR | A published policy could be treated as a grant | Envelope ∩ live state; no snapshot authority | PG-WF-06 |
| W-T07 | Version mutation | PR | Editing a definition could change a running execution | Immutable published version + hash pin + trigger | PG-WF-07 |
| W-T08 | Variable injection | PR | A model/document output could be interpreted as a path/permission | Untrusted-data labeling, closed reference syntax, allowlist | U-WF-08 |
| W-T09 | Arbitrary code execution | PR | Definitions could embed code/handlers | Closed step types, no `eval`/`Function`/import/SQL/shell | U-WF-09, PG-WF-09 |
| W-T10 | Prompt injection into a step | PR | Tool/document output could instruct the engine | Output as untrusted data; no authority from content | PG-WF-10 |
| W-T11 | Replay creates duplicate execution | PR | A retried request or event could create a second run | Persisted idempotency + request hash | PG-WF-11 |
| W-T12 | Duplicate external effects | FR | External calls are not exactly-once | Receipt before call, external reference, quarantine | PG-WF-12 (fake adapter) |
| W-T13 | Stale lease writer | PR | A late worker could commit after recovery | `attempt_token` + lease check + immutable receipt | PG-WF-13, MP-WF-13 |
| W-T14 | Unbounded execution | PR | A loop or long wait could consume resources | Node/step/depth limits, deadline, no cycles | PG-WF-14 |
| W-T15 | Recursive triggers | FR | A workflow could trigger itself | Depth ≤ 2, child blocked, cycle guard | PG-WF-15 (blocked path) |
| W-T16 | Resume hijacking | PR | A resume could attach to the wrong execution | Tenant + execution + correlation; never phone/name | PG-WF-16 |
| W-T17 | Event correlation collision | PR | Two waits could match one event | Unique wait identity + event id consumption | PG-WF-17 |
| W-T18 | Secret leakage | PR | Credentials could enter graph/logs/DTOs | Closed credential catalog, redaction, no secret variables | U-WF-18, HTTP-WF-18 |
| W-T19 | Unauthorized cancellation | PR | A foreign actor could cancel another execution | Tenant + permission + ownership | HTTP-WF-19 |
| W-T20 | Unsafe compensation | FR | A generic undo could create unauthorized effects | No generic compensation; per-domain contract | Design review |
| W-T21 | Legacy `AiRun` writer bypass | CSR | `AILogger.startRun` still inserts unclassified rows; migration 91 preserves the shape. No authority is granted today. | Remove/fence the fallback for admitted paths; assert principal on every new run | PG-WF-21 |
| W-T22 | Single-source AI uniqueness blocks multi-step AI | PG / design | `ai_runs.source_message_id` is `UNIQUE`; two AI steps on one message cannot both create a run | MVP: one AI step per execution or an approved extension | PG-WF-22 |
| W-T23 | Missing 90 → 91 upgrade proof | PG | Only fresh deploy is recorded; no upgrade suite exists | Add `ai-execution-upgrade` with legacy fixtures | PG-WF-23 |
| W-T24 | Ticket effects without durable events | CSR | `emitTicketEvent` writes nothing without a notifier; the AI adapter omits it | Per-operation decision; durable outbox event when required | PG-WF-24 |

Nothing above is presented as a production vulnerability. W-T21, W-T22, W-T23 and W-T24 are the
only rows anchored in current code; the rest are design risks or future requirements.

---

## 2. Security requirements

| ID | Requirement |
| --- | --- |
| R-WF-01 | Every definition, version, execution, step and attempt is tenant-owned and physically constrained. |
| R-WF-02 | An execution pins an immutable published version and hash; no live edit affects it. |
| R-WF-03 | Every step re-reads tenant, principal, permission, capability, gate, policy, binding, resource and domain state at the effect boundary. |
| R-WF-04 | No definition can embed code, shell, SQL, `eval`, dynamic import, env access or free handler names. |
| R-WF-05 | Step and variable references are closed, bounded and ancestor-only. |
| R-WF-06 | Model/document/tool outputs are untrusted and cannot select authority, tenant, actor, tool or resource. |
| R-WF-07 | Idempotency is persisted per tenant and per trigger identity; replay never duplicates effects. |
| R-WF-08 | Attempt tokens fence late writers; terminal states never return to `pending`. |
| R-WF-09 | Recovery never repeats a confirmed effect and never resets budgets or deadlines. |
| R-WF-10 | `uncertain` is terminal until an audited operator decision. |
| R-WF-11 | Cancellation/revocation stop new steps only; no retroactive reversal is claimed. |
| R-WF-12 | No generic compensation; a compensating action is a new authorized operation. |
| R-WF-13 | Waits release workers/transactions and resume only from persisted state. |
| R-WF-14 | Waits and resumes match tenant + execution + correlation, never phone/name. |
| R-WF-15 | Autonomous principals remain blocked until an approved policy producer exists. |
| R-WF-16 | No secret, prompt, reasoning, credential or fencing token appears in logs, DTOs or results. |
| R-WF-17 | The workflow cannot execute an operation forbidden to the same principal elsewhere. |
| R-WF-18 | Deck gates, capabilities and permissions remain off/unassigned by this phase. |

---

## 3. Fixtures

| Fixture | Purpose |
| --- | --- |
| Tenant A / Tenant B | Isolation |
| Dual-membership user (A and B) | Context confusion |
| Owner in A without `tenant.ai.execution` | Configuration ≠ execution |
| Owner in A with execution but no domain permission | Intersection |
| Agent A / Agent B (tenant-owned) | Cross-agent denial |
| Workflow A / Workflow B | Cross-definition denial |
| Version A1 / A2 (both published) | Pin and immutability |
| Version B1 | Foreign version binding |
| Conversation A / B, message A / B | Resource binding |
| Two worker processes | Claim/lease races |
| Fake AI provider | No real model call |
| Fake domain adapter | Deterministic effects |
| Fake multicotizador | No real API |
| Disposable PostgreSQL 16 | Every PostgreSQL/HTTP test |
| Synthetic document reference | No real PDF |

No real credential, tenant, document, message, provider or multicotizador is used.

---

## 4. Test matrix

Layers: **U** unit, **PG** PostgreSQL, **HTTP** HTTP + PostgreSQL, **MP** multiprocess.

### 4.1 Ownership, versioning and graph

| ID | Scenario | Layer | Expected |
| --- | --- | --- | --- |
| PG-WF-01 | Tenant A reads/updates Tenant B definition/version by UUID | PG | `404`/deny, no mutation |
| PG-WF-02 | Execution with Tenant B version under Tenant A definition | PG | FK/trigger rejects |
| PG-WF-03 | Trigger row forged or from another tenant | PG | Admission denies |
| PG-WF-04 | `inbound_provider` / `automation` admission | PG | Denied, no row |
| PG-WF-05 | Step requests an operation the principal lacks | PG | No effect, reason `permission_denied` |
| PG-WF-06 | Policy envelope smaller than requested operation | PG | Denied |
| PG-WF-07 | Edit definition after publish; running execution continues | PG | Version/graph unchanged; execution stable |
| PG-WF-08 | Foreign/invalid variable reference | U | Validator rejects |
| PG-WF-09 | Graph with unknown type / code / URL | U | Validator rejects |
| PG-WF-10 | Document/tool output contains instructions | PG | Treated as data; no authority change |
| PG-WF-11 | Same idempotency key + same hash | PG | One execution, replay |
| PG-WF-11b | Same idempotency key + different hash | PG | `409`, no new execution |
| PG-WF-12 | Fake external adapter duplicates on retry | PG | Receipt prevents duplicate |
| PG-WF-13 | Stale attempt commits after recovery | PG/MP | Fenced, no effect |
| PG-WF-14 | 1,000-node graph / 10,000-step request | U/PG | Rejected by limits |
| PG-WF-15 | Workflow requests itself | PG | Depth guard blocks |
| PG-WF-16 | Resume attempt with a foreign execution/correlation | PG | Denied, no resume |
| PG-WF-17 | Two waits, one event id | PG | Exactly one consumes |
| PG-WF-18 | Credential-shaped value in graph/log/DTO | U/HTTP | Rejected/redacted |
| PG-WF-19 | Foreign actor cancels | HTTP | `404`/deny |
| PG-WF-20 | Invalid graph: cycle, unreachable node, missing entry, duplicate id | U | Rejected |
| PG-WF-21 | Direct `AiRun`/`AILogger` creation on admitted path | PG | Denied or unclassified row cannot authorize |
| PG-WF-22 | Two AI steps on one source message | PG | Second blocked by MVP rule/constraint |
| PG-WF-23 | Upgrade from pre-2.8D schema with legacy rows | PG | Preserved; new constraints active |
| PG-WF-24 | Ticket effect with/without durable event policy | PG | Documented per-operation outcome |

### 4.2 State machine, recovery and cancellation

| ID | Scenario | Layer | Expected |
| --- | --- | --- | --- |
| PG-WF-30 | Valid and invalid transitions | U/PG | Only listed transitions accepted |
| PG-WF-31 | Terminal → pending/running | PG | Rejected |
| PG-WF-32 | Expired lease, no receipt | PG | Reclaimed, new token |
| PG-WF-33 | Confirmed step + expired worker | PG | Result reused, no repeat |
| PG-WF-34 | Receipt exists, step not terminal | PG | Reconciled, no repeat |
| PG-WF-35 | External without reference | PG | `uncertain`, no auto-resume |
| PG-WF-36 | Cancel while running | PG | No new steps; committed effects preserved |
| PG-WF-37 | Revoke permission mid-execution | PG | Next step blocked (`authority_changed`) |
| PG-WF-38 | Disable version mid-execution | PG | New steps blocked; pinned execution evidence intact |
| PG-WF-39 | Deadline exhausted during wait | PG | `failed`, no resume |
| PG-WF-40 | Recovery on two workers | MP | Exactly one claims |
| PG-WF-41 | Wait duplicate/late/early event | PG | Idempotent or expired; never twice |
| PG-WF-42 | Resume rebuilds authority | PG | Revoked state prevents resume |
| PG-WF-43 | Budget/deadline after recovery | PG | Unchanged |

### 4.3 HTTP producer

| ID | Scenario | Layer | Expected |
| --- | --- | --- | --- |
| HTTP-WF-01 | Valid manual request | HTTP | `202`, execution exists, no result yet |
| HTTP-WF-02 | `tenantId`/`actorId`/`permissions` in body | HTTP | `400`, no effect |
| HTTP-WF-03 | Foreign conversation/message | HTTP | `404`, indistinguishable |
| HTTP-WF-04 | Missing `tenant.ai.execution` | HTTP | `403`, no effect |
| HTTP-WF-05 | `ai_execution` disabled / gate off | HTTP | `403`, no effect |
| HTTP-WF-06 | Replay same idempotency key | HTTP | `202`, same id, no new run |
| HTTP-WF-07 | Idempotency conflict | HTTP | `409` |
| HTTP-WF-08 | Agent from another tenant / platform | HTTP | Deny |
| HTTP-WF-09 | Result before terminal | HTTP | Status only, no fabricated output |
| HTTP-WF-10 | Result projection | HTTP | No prompt/output/token/credential |
| HTTP-WF-11 | Foreign result/cancel | HTTP | `404` |
| HTTP-WF-12 | Rate/concurrency exhausted | HTTP | `429`/`503`, no effect |
| HTTP-WF-13 | Revoked session | HTTP | `401`/`403` |
| HTTP-WF-14 | Cancel terminal execution | HTTP | `409` |

### 4.4 Multiprocess and fairness

| ID | Scenario | Layer | Expected |
| --- | --- | --- | --- |
| MP-WF-01 | Two workers claim the same step | MP | One claim |
| MP-WF-02 | Lease lost during effect | MP | Loser fenced, no duplicate |
| MP-WF-03 | Tenant A 1 execution vs Tenant B 1,000 | MP | Both progress; fairness proven |
| MP-WF-04 | One tenant exhausts concurrency | MP | Deferred, not starved |
| MP-WF-05 | Backpressure saturation | MP | Fail closed, no unbounded growth |
| MP-WF-06 | Two workers recover the same execution | MP | One recovery |

### 4.5 Unit tests (no database)

- Graph validator: IDs, types, edges, cycles, reachability, schema compatibility, limits.
- Variable resolver: ancestor-only, missing values, depth/size limits, no env.
- Transform allowlist: accepted/rejected operations.
- Condition predicates: closed set, no expression evaluation.
- State transition tables.
- Redaction projections.
- Denial reason mapping.

---

## 5. Test infrastructure

- Disposable PostgreSQL 16 per suite, fresh database name, `migrate deploy`.
- An upgrade suite that migrates to the pre-2.8D schema, seeds legacy `ai_runs`/`ai_tool_calls`
  and asserts preservation after the new migration.
- Fake AI provider and fake domain/multicotizador adapters; no network.
- Two worker processes sharing the same database for claim/fence tests.
- HTTP tests through the real Express app with a synthetic JWT and tenant context.
- Every test asserts the negative path and "no effect" (row counts, receipts, audit).

---

## 6. Acceptance criteria

1. No tenant can read or mutate another tenant's definition, version, execution, step or attempt.
2. A running execution is unaffected by editing its definition or publishing a new version.
3. Every step effect passes one authorization frontier; a denied step produces no effect.
4. Replay and retry never duplicate a confirmed effect.
5. A stale attempt cannot commit.
6. Recovery resumes from a confirmed checkpoint and never resets budgets/deadlines.
7. `uncertain` never auto-resumes.
8. Cancellation/revocation stop new steps; no retroactive claim.
9. Waits release resources and resume only with matching tenant/execution/correlation.
10. Autonomous triggers are denied without an approved policy.
11. No secret, prompt, reasoning or fencing token leaks.
12. All controls are default-off; no tenant, capability, permission or workflow is enabled.

---

## 7. Incremental implementation plan for Phase 2.8D

### 2.8D.1 — Authenticated producer, workflow ownership and versioning

| Field | Content |
| --- | --- |
| Scope | HTTP producer for manual `human_initiated` executions; definition/version tables and API; publish immutability; upgrade test |
| Models | `workflow_definitions`, `workflow_versions`; optional `ai_runs` link deferred |
| Migration | One additive migration (number assigned after approval) |
| Files | `backend/src/{routes,controllers,services}/tenant-ai*`, new `workflow` services/repositories, `schema.prisma` |
| Dependencies | 2.8C.1; PRE-1/PRE-2 from the producer design |
| Permissions | `tenant.ai.workflows.read|manage` (catalogue only); `tenant.ai.execution` still unassigned |
| Capabilities | `ai_execution` remains off; no new enablement |
| Gates | `TENANT_PRIVATE_AI_EXECUTION_ENABLED=false`; workflow execution gate absent/off |
| Tests | PG-WF-01/02/07/21/22/23; HTTP-WF-01…14; upgrade suite |
| Criteria | Producer only calls the existing admission; no `AiRun` insert; no workflow executes |
| Risks | Route surface, denial-message leakage, `AiRun` shape |
| Blockers | PRE-1, PRE-2, non-conversational decision |

### 2.8D.2 — Durable execution and step runtime

| Field | Content |
| --- | --- |
| Scope | Execution/step/attempt tables, state machines, claim/lease/token, closed step types `validate_input`, `transform_data`, `condition`, `finish` |
| Models | `workflow_executions`, `workflow_step_executions`, `workflow_step_attempts` |
| Migration | Additive |
| Files | Workflow execution service, scheduler, runtime, repositories, tests |
| Dependencies | 2.8D.1 |
| Permissions | None new |
| Capabilities | None enabled |
| Gates | Workflow execution off |
| Tests | PG-WF-20/30/31/32/33/40; MP-WF-01/02/06; unit graph/variables |
| Criteria | Deterministic DAG executes in tests; no AI/domain effect |
| Risks | Claim races, limit tuning |
| Blockers | Graph decision (acyclic vs resumption edge) |

### 2.8D.3 — Shared tool authorization, checkpoints and recovery

| Field | Content |
| --- | --- |
| Scope | `domain_tool` and `ai_execution` steps through the shared frontier; receipts; recovery/reconciliation; durable events |
| Models | Attempt receipt fields; optional `ai_runs` link |
| Migration | Additive only; no change to migration 91 semantics |
| Files | Authorization facade, adapter binding, recovery service |
| Dependencies | 2.8D.1/2, 2.8C.1 |
| Permissions | Per-operation permissions already existing |
| Capabilities | `ai_execution` still off |
| Gates | All off |
| Tests | PG-WF-05/06/10/12/13/21/22/24/34/35/41/42; MP-WF-02 |
| Criteria | One AI step per execution; no duplicate effect; quarantine |
| Risks | Coupling to `AiRun`; event divergence |
| Blockers | AI-step decision, event policy |

### 2.8D.4 — Trigger, waiting and resume foundations

| Field | Content |
| --- | --- |
| Scope | `wait_for_event`, resume, cancellation/revocation; trigger catalog rows stay disabled |
| Models | `workflow_waits`; future trigger tables not created |
| Migration | Additive |
| Files | Wait service, resume service, cancellation service |
| Dependencies | 2.8D.2/3 |
| Permissions | None new |
| Capabilities | None |
| Gates | Autonomous triggers off |
| Tests | PG-WF-14/15/16/17/36/37/38/39/41/42/43 |
| Criteria | No worker held during wait; no resume hijack; no autonomous trigger |
| Risks | Early/duplicate events |
| Blockers | Trigger policy approval |

### 2.8D.5 — Security verification and final acceptance

| Field | Content |
| --- | --- |
| Scope | Adversarial verification, full matrix, docs, acceptance |
| Models | None |
| Migration | None unless a verified defect requires an additive fix |
| Files | Tests, docs |
| Dependencies | All |
| Permissions | No new grants |
| Capabilities | No enablement |
| Gates | Stay off |
| Tests | Entire matrix, two processes, fake providers |
| Criteria | No open High/Critical; every claim has executable evidence |
| Risks | Environment limits |
| Blockers | Independent review (`D-REVIEW`), commercial decisions |

### 7.1 Combining checkpoints

2.8D.1 and 2.8D.2 may be combined only if the producer remains unable to start an execution until
the scheduler and recovery tests pass, and the combined migration is still additive. 2.8D.3 must
not be combined with 2.8D.2, because the authorization facade and the AI-step decision need their own
review. 2.8D.5 is never combined.

---

## 8. Residual risks

- PostgreSQL remains the coordination authority; capacity and contention are not proven at
  production scale (`RB-LIMITS`, `RB-CAPACITY`).
- No independent security review covers this design (`D-REVIEW`).
- No retention period is approved (`D-RET`).
- No consent/opt-out workflow for AI-originated sends (`D-CONSENT`, `D-OPTOUT`).
- The `AiRun` single-source constraint limits the MVP to one AI step per execution.
- Ticket effects may lack durable downstream events unless the event policy is approved.
- The producer does not exist, so "commercial AI execution" remains unavailable.

---

## 9. Decisions requiring approval

For each: alternatives, proposal, motives, risks, consequences.

| # | Decision | Alternatives | Proposal | Motives | Risks | Consequences |
| --- | --- | --- | --- | --- | --- | --- |
| D-1 | Engine | own/PostgreSQL; Temporal; n8n; BullMQ | **Own bounded engine on PostgreSQL** | Reuses proven claims/fencing/authz; no new dependency | Engine code is ours; less feature-rich | ADR-007; no new infrastructure |
| D-2 | HTTP producer contract | sync execute; async `202`; internal only | **Async `POST` + status/result/cancel** | No long request; replay-safe | Polling UX needed | Producer is transport, admission stays authoritative |
| D-3 | Non-conversational execution | reuse `AiRun`; new aggregate; forbid | **New `WorkflowExecution`; `AiRun` only for conversational steps** | Does not weaken migration 91; no fake messages | Two execution concepts | AI steps need a real context or an approved extension |
| D-4 | Immutable versions | mutable definitions; snapshots; hash only | **Immutable published version + hash pin** | Running executions unaffected by edits | Storage growth | Publishing creates rows; archiving only |
| D-5 | Autonomous policy | reuse RBAC; dedicated policy; per-workflow grant | **Dedicated versioned, revocable policy** | No fake users; non-escalation | Approval UX | Principals stay blocked until approved |
| D-6 | Step types | all seven; minimal three; external first | **Closed seven, `external_tool` blocked** | Covers reference case without unsafe surface | Some flows need more types | New types require ADR |
| D-7 | Graph | arbitrary DAG; acyclic-only; loops | **Declarative DAG; cycles forbidden; event resumption once** | Prevents unbounded loops | Post-wait re-entry modelling | Validator decision needed |
| D-8 | Wait/resume | in-memory; DB wait; external queue | **Persisted wait + durable event** | Releases workers; safe resume | Event ordering | No inbound private event in MVP |
| D-9 | `AiRun`/`ToolRunner` reuse | parallel runtime; reuse; fork | **Reuse; one AI step in MVP** | No duplicated ReAct/authz | Single-step limit | Extension needs ADR |
| D-10 | Persistence | five tables; JSON-only; reuse jobs | **Six tables with composite FKs + triggers** | Physical guarantees | Migration size | Additive migration |
| D-11 | Coordination | own scheduler; reuse fairness; shared cursor | **Reuse semaphores/limiter; dedicated claim; fairness test first** | No parallel scheduler | Cursor decision pending | Work-class partition may need a migration |
| D-12 | MVP scope | full automation; manual first; docs only | **Manual first; autonomous blocked** | Smallest safe increment | Slower commercial path | 2.8D.1–5 plan |

No approval is assumed by this document.

---

## 10. Verdicts

| Verdict | Result |
| --- | --- |
| **A. Authenticated producer design** | **APPROVED AS A DESIGN, WITH CONDITIONS.** The frontier is coherent and does not duplicate authority. It is not implementable for non-conversational cases without an extension, and 2.8D.1 must close the 90 → 91 upgrade gap and the legacy writer path. |
| **B. Workflow architecture** | **APPROVED AS A DESIGN, WITH CONDITIONS.** The bounded PostgreSQL engine is the only option that preserves existing guarantees without a second state authority. The AI-step single-run constraint, graph resumption decision, event divergence and fairness partition remain open. |
| **C. Readiness for 2.8D.1** | **BLOCKED BY PRE-REQUISITES.** PRE-1 (upgrade test), PRE-2 (legacy writer), PRE-3 (non-conversational semantics) and the graph decision must close first. |
| **D. Commercial authorization** | **BLOCKED BY INSUFFICIENT EVIDENCE.** No producer, no enabled capability, no assigned permission, no quota/capacity approval, no independent review, no consent/opt-out workflow. |

No implementation, migration, runtime, trigger, workflow, bot, external tool or commercial message
is authorized by this checkpoint.

## 11. Phase 2.8D.1 evidence update

| Verdict | Result |
| --- | --- |
| **A. Authenticated producer** | **ACCEPTED AS IMPLEMENTED AND CONTAINED.** Admission is authority-delegated, denials are closed and opaque, DTOs are allowlisted, and no row is created without a durable consumer (`503`). The consumer is the explicit remaining dependency. |
| **B. Workflow architecture** | **CONFIGURATION LAYER ACCEPTED.** Tenant-owned definitions/versions with immutable publications and closed DAG validation are implemented (migration 92). No execution runtime exists. |
| **C. Readiness for 2.8D.2** | **READY WITH CONDITIONS.** The consumer, `pending`/claim lifecycle, step workers, waits/resume, non-conversational semantics and runtime revalidation must be built. |
| **D. Commercial authorization** | **BLOCKED BY INSUFFICIENT EVIDENCE.** Nothing is enabled or granted; independent review, capacity/quota approval, consent/opt-out and secrets remain open. |

Evidence: `ai-private-execution-upgrade`, `ai-writer-containment`,
`ai-execution-producer`, `workflow-configuration`, `workflow-concurrency` and
`workflow-configuration-upgrade` PostgreSQL suites; `ai-execution-denials`,
`ai-execution-dto`, `workflow-graph.validator` and `orchestrator-admission` unit suites.

Phase 2.8D.2 evidence adds `workflow-execution`, `workflow-execution-upgrade`
and `workflow-claim.multiprocess` PostgreSQL suites plus
`workflow-step.executors` and `workflow-dag.runtime` unit suites. Covered:
tenant ownership, default-off, denied owner/configuration-only members, foreign
workflow/version, draft version, pinned version, immutable identity, replay and
incompatible replay, concurrent admission, exclusive claim, lost lease,
obsolete token, confirmed checkpoint, recovery without duplicate successors,
branch selection, join, missing output, revocation, concurrent cancellation,
deadline, preserved budget, fairness, backpressure, foreign invisibility,
blocked step types, fresh/upgrade and no automatic grants.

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
## Phase 2.8D.4 coverage

| Guarantee | Evidence |
| --- | --- |
| Wait tenant ownership and resource binding | composite FKs + guard triggers; `workflow-waits.postgres` |
| One active wait per logical step | partial unique index, direct SQL test |
| No event of another conversation/tenant | matching tests, foreign resource insert rejected |
| Closed catalogue / default blocked | blocked event rejected at admission and ingestion |
| Event before wait | claim -> record -> suspend -> consume |
| Historical event never consumed | `occurred_at` before first claim |
| Idempotent replay / incompatible replay | inbox external id + `payload_hash` |
| Atomic consumption + checkpoint | deferred triggers; killed multiprocess consumer |
| No fanout | two waits, one event, one consumed |
| Expiration / late event | timeout 1 s, expire, late event cannot revive |
| Cancellation / revocation / gate off | cancel, capability removal, `gateEnabled=false` |
| Deadline and retry budget preserved | deadline/attempt/failure equality |
| Foreign wait opaque | 404 on read and resume |
| Resume authorization | resume permission, original principal revocation |
| DTO without secrets | allowlisted keys, no resource/payload/correlation |
| Fresh and upgrade 95 -> 96 | main suite + `workflow-waits-upgrade.postgres` |
| Autonomous triggers blocked | no trigger producer; blocked catalogue entry |

Not covered by this checkpoint: a full adversarial model matrix, fairness across
work classes, and administrative reconciliation of uncertain effects.

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.
