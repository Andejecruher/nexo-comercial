# Cross-Domain Dependency Register

**Phase:** 2.7A
**Purpose:** Formal register of pending guarantees accumulated from Phase 2.1 to 2.6H and their destination.
**Rule:** No dependency is carried without an owner phase, an acceptance test and a rollout condition.

Each row is a durable commitment, not a wish. `Phase` names where it is expected
to be closed; `frontend`, `AI` or `production prep` marks work that does not belong
to the backend 2.7 checkpoints.

| ID | Origin | Domain | Risk | Containment today | Depends on | Proposed phase | Test | Rollout condition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C-14 | Campaigns 2.6A/2.6H | Coordination | One tenant can monopolize shared workers; no global fairness | One intent per tenant per batch | 2.7B context | 2.7D | Two tenants (1 vs 1000), two workers, bounded oldest-age | Fairness test green; no regression in throughput |
| P-006 | Campaigns 2.6A/2.6H | Coordination | Rate-limit counter growth and DB pressure | Short windows | None | 2.7C | Insert old windows, prune, bounded delete | Prune scheduled in worker |
| D-RL | Messaging 2.4 / Campaigns 2.6 | Coordination | No tenant/line aggregate rate or concurrency limit | Per-destination and campaign-only per-WABA fixed window | 2.7B | 2.7C | Two instances exceed one line limit? Must not | Aggregate limit proven on disposable PG |
| D-FAIR-INBOX | Messaging 2.4 | Coordination | Inbox has no tenant fairness | FIFO `SKIP LOCKED` | 2.7D | 2.7D | Large/small tenant inbox load | Same policy as outbox |
| D-INV | 2.4H / 2.5G / 2.6H | Authorization | Distributed invalidation and guaranteed revocation missing | 60 s WS heartbeat; per-request tenant DB read; 15 m access token | 2.7B | 2.7E | Revoked session on second API instance; lost event fallback | Convergence bound documented; no access without DB check |
| D-WS-REV | 2.5F / 2.6H | Realtime | WebSocket revocation bounded, presence per process | Heartbeat revalidation | 2.7E | 2.7E | Two gateways, membership revoke, measure convergence | Bound accepted by review |
| D-SSE | Campaigns 2.6D | Realtime | SSE invalidation/tenant stream not durable | Private template stream blocked | 2.7E | 2.7E | Tenant stream denial; status change delivery | Private stream stays blocked until proven |
| D-LINE-CACHE | Messaging 2.6D | Authorization | Line cache not invalidated across instances | `bypassCache` on sensitive paths | 2.7E | 2.7E | Rotate credential on instance A, read on B | All instances reload |
| D-BULK | Conversations legacy | Bulk actions | Jobs/items have no tenant owner; per-item authorization missing | No tenant bulk route | 2.7B | 2.7F | Tenant A/B, foreign UUID, revoked actor | No item outside persisted tenant |
| D-WORKERS | 2.4–2.6 | Coordination | Generic worker contracts and recovery duplicated per module | Domain-specific leases | 2.7B | 2.7B–2.7D | Shared context tests across consumers | One contract, domain rules preserved |
| D-RET | 2.4–2.6 | Data lifecycle | No retention for outbox, realtime outbox, notifications, template events, campaigns, bulk, webhook logs | Unbounded tables | Legal/commercial approval | 2.7G | Eligibility, parked/uncertain preserved | Approved periods |
| D-REC | Campaigns 2.6G/2.6H | Recovery | No audited recovery of uncertain/revoked execution | Quarantine, no auto resend | 2.7G | 2.7G | Unauthorized actor denied; evidence required | No arbitrary "mark delivered" |
| D-NOTIF | Tickets 2.5F | Notifications | Recipient mutability after reassignment | Projection-time resolution; read-path revalidation to confirm | 2.7E | 2.7E/2.7G | Reassign after projection; old recipient denied | Confirm read path |
| D-MEDIA-ORPHAN | 2.6D / 2.6H | Storage | Orphan media objects; historical public files; `Attachment` ownership | Exact-deletion compensation; private tenant store | 2.7G | 2.7G | Orphan inventory dry-run; no real cleanup | Inventory approved before cleanup |
| D-OBS | All | Observability | No metrics backend, no queue/lease/uncertain alerts, no tenant incident query | Structured logs + realtime counters | 2.7B fields | 2.7G | Label cardinality; incident query by tenant/correlation | Bounded labels |
| D-REVIEW | 2.6H | Assurance | Independent security review pending | Internal matrices only | All 2.7 evidence | 2.7H | External review | Required for commercial authorization |
| D-HIST | 2.1–2.6 | Data migration | Historical backfill not executed | Explicit historical partition scopes | Production prep | Production prep | Dry-run reports, counts, rollback | Separate approval |
| D-PUBLIC | 2.6D | Storage | Historical public media objects | Private store for new tenant media | Production prep | Production prep | Inventory and policy | Bucket policy approval |
| D-CONSENT | Campaigns 2.6F | Operations | Operational consent/opt-out and reconciliation workflow incomplete | Stored consent + eligibility at send | 2.7G | 2.7G / production prep | Opt-out mid-campaign; reconciliation evidence | Operational process approved |
| D-ACCESS-TOKEN | Auth legacy | Authorization | Access token not checked against session per request | 15 m TTL, tenant membership re-read | 2.7E | 2.7E | Revoked session request | Sensitive-route check |
| D-INBOX-CAP | Messaging 2.4 | Capability | Polling inbox bypasses capability parking | Prod disables internal polling | 2.7B | 2.7B | Parked event with polling enabled | Single policy in both paths |
| D-EXPORT | Exports legacy | Ownership | `ExportJob` has no tenant owner | User/token download; validated path | 2.7B | 2.7B | Snapshot impersonation | Explicit platform classification or tenant owner |
| D-WF-PRODUCER | 2.8D.0 | AI execution | No authenticated producer; legacy `AiRun` writer | Gate/capability/permission off | 2.8C.1 admission | 2.8D.1 | Two-tenant HTTP + 90→91 upgrade | Admission service is the only admitted writer |
| D-WF-VERSION | 2.8D.0 | Workflows | No immutable version or pinning | Design only | ADR-007 | 2.8D.1–2.8D.2 | Edit during run; foreign version | Running execution unaffected |
| D-WF-STEP | 2.8D.0 | Workflows | No durable step/attempt identity | Design only | 2.8D.1 | 2.8D.2 | Retry vs new execution; stale lease | Confirmed effect never repeats |
| D-WF-AUTHZ | 2.8D.0 | Authorization | Workflow could bypass AI frontier | Design only | 2.8D.2 | 2.8D.3 | Step denied where principal denied elsewhere | One frontier; no second runner |
| D-WF-AI-STEP | 2.8D.0 | AI execution | `source_message_id` uniqueness blocks multiple AI steps | One AI step in MVP | 2.8D.3 | 2.8D.3 | Two AI steps on one message | Approved extension or explicit limit |
| D-WF-AUTONOMY | 2.8D.0 | Authorization | No autonomous policy producer | Principals blocked | 2.8D.2 | 2.8D.4+ | Forged trigger; policy escalation | Approved policy + revocation proof |
| D-WF-EVENTS | 2.8D.0 | Domain events | AI ticket effects omit durable events | AI disabled | 2.8D.3 | 2.8D.3 | Ticket close via workflow | Effect + event atomic; no pre-commit publish |
| D-WF-WAIT | 2.8D.0 | Recovery | No durable wait/resume | Design only | 2.8D.2 | 2.8D.4 | Duplicate/late/early event; hijack | One consumption; persisted authority rebuild |

## Classification outside Phase 2.7

| Area | Items | Destination |
| --- | --- | --- |
| Frontend | Tenant workspace UX for revocation feedback, bulk results, export ownership | Frontend track |
| AI / workflows | Durable AI context, quotas, tool authorization, run revocation, document processing | Phase 2.8 design (`DISTRIBUTED_INFRASTRUCTURE_PLAN.md` §14) |
| Production preparation | Historical backfill, public objects, consent operations, independent review, commercial authorization | Production readiness program |

## Acceptance rule

A dependency is closed only when:

1. its test exists and passes on the real infrastructure it needs (disposable PostgreSQL, emulator or multiple processes);
2. its containment is either removed or explicitly re-documented;
3. its rollout condition is recorded in `odd/acceptance-report.md`;
4. no new unbounded state or unattributed background work is introduced.

## Phase 2.7B

- Messaging/Inbox → Tenants: `resolveInboundExecution` reads tenant status and `messaging_inbound` capability.
- Messaging/Inbox → CommunicationLine: persisted line is the only owner source.
- Bulk → Conversations: item ownership trigger compares `conversation_tenant_id` with the job owner.
- Bulk/Export → Auth: `requireActiveSession` reads `refresh_sessions` on private-work producers.
- Export → Citizens: global export is pinned to `tenantId = null`.
- All coordination dependencies remain PostgreSQL (ADR-003).

## Phase 2.7C update

The outbound line budget is a shared dependency between messaging and campaign
execution. Both acquire the same `outbound_message` policy keyed by persisted
tenant and line. Coordination failure is fail-closed and defers the durable
intent. No other domain depends on the bucket table. See
`DISTRIBUTED_RATE_LIMITING.md`.

## Phase 2.7D additions

| Dependency | Consumer | Contract | Failure behavior |
| --- | --- | --- | --- |
| `tenant_work_scheduler` | Outbox tenant selection | Durable round-robin cursor + bounded deferral | Missing/lost cursor only changes order; work stays |
| `concurrency_resources` / `concurrency_leases` | Outbox private send, campaign guard path | Capacity per global/tenant/line; token-fenced leases | No slot → defer; DB failure → fail closed |
| Outbox admission (derived count) | Tenant outbound messaging, campaign preparation | Atomic limit under per-tenant advisory lock | Saturation → 429 or resumable 503 |
| `inbox_events.parked_until/park_count` | Inbox processor | Bounded parking backoff, no retry consumption | Poll skips until due; event never discarded |

These are PostgreSQL-only; no new broker, cache or external service is added.

## Phase 2.7E additions

| Dependency | Consumers | Contract | Failure behavior |
| --- | --- | --- | --- |
| `authorization_invalidation_events` | API poller, worker poller, relay | Durable intent in the mutation transaction; closed payload | Retried by relay; PostgreSQL catch-up |
| `refresh_sessions` | HTTP session policy, WS revalidation | sid must belong to the token subject and be active | Fail closed (503/401) |
| Pub/Sub `authorization-events` | API push endpoint | Internal metadata only | Accelerator; never the sole boundary |
| `rate_limit_buckets.capacity_milli/refill_milli_per_second` | Distributed rate limiter | Persisted effective config, `LEAST` only | Stale larger config cannot raise budget |

No credentials, tokens or effective permissions travel through these dependencies.

## Phase 2.7G dependencies

| Dependency | Consumer | Contract | Failure behavior |
| --- | --- | --- | --- |
| `conversation_bulk_items.attempt_token` | Bulk worker | Random per-attempt fence; terminal writes require it | A late writer gets 0 rows; the item becomes uncertain on lease expiry |
| `conversation_bulk_items.result.intent` | Bulk recovery | Exact target identity persisted before the effect | Missing intent → no dynamic target resolution |
| `campaign_exclusions` | Bulk send | Tenant-scoped normalized destination | The send is blocked; recovery cannot bypass it |
| `export_jobs.requestedByUserId` → user roles | Export worker and token issuance | Current admin scope re-read | No file and no credential for a revoked actor |
| `outbox_events` / `realtime_outbox_events` / `authorization_invalidation_events` | Retention maintenance | State-specific eligibility, references preserved | A failed policy is reported; nothing protected is deleted |
| Worker cron endpoints | Cloud Scheduler (external) | Private ingress + OIDC | Without a Scheduler job, maintenance does not run automatically |

## Phase 2.7H additions

| Dependency | Consumer | Contract | Failure behavior |
| --- | --- | --- | --- |
| `tenant_work_scheduler` (shared) | Outbox fair selection **and** tenant bulk claim | One durable round-robin cursor; bulk upserts it in the claim statement | A lost cursor only changes order; no work is lost |
| Disposable PostgreSQL teardown | Test harness | Terminate only the disposable DB's backends, `DROP ... WITH (FORCE)`, bounded retry | Never hangs `afterAll`; never touches another database |
| Multiprocess child fixtures | Concurrency evidence | Deterministic barriers / DB-clock state instead of sleeps | Test failure is a real assertion, not startup latency |

Dependencies still open after 2.7H: production Scheduler invocation (P-006),
service identities, production limits and capacity, independent review,
consent/opt-out policy, administrative recovery policy, retention periods,
private exports and bot operations. See `COMMERCIAL_ROLLOUT_BLOCKERS.md`.

## Phase 2.8A additions (AI domain)

Phase 2.8A audited agents, tools, workflows, automation, memory, knowledge,
external integrations, handover and effect execution. No AI capability is
enabled and no tenant AI execution is possible: tenant-owned inbound is blocked
before the AI engine. These dependencies are design commitments, not closed
guarantees. Full evidence: `AI_DOMAIN_AUDIT.md`, `AI_SECURITY_MATRIX.md` and
`AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md`.

| ID | Origin | Domain | Risk | Containment today | Depends on | Proposed phase | Test | Rollout condition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D-AI-TENANCY | 2.8A | AI configuration | Agents, topics, prompts, tools and bindings have no tenant owner; one agent can serve lines of different tenants | Tenant AI execution blocked; AI admin is platform-only | 2.8B design | 2.8B | Two-tenant config read/update, dual user, Owner denial, credential redaction | Ownership decision recorded; PostgreSQL matrix green |
| D-AI-EXEC | 2.8A | AI execution | No principal, execution ID, attempt fence, budget or cancellation | Historical partition; `ai_runs` evidence only | 2.8B | 2.8C | Manipulated tool call, late writer, revocation between steps | Per-call authorization proven; no cross-owner effect |
| D-AI-TOOL | 2.8A | Tool authorization | Tools trust model-supplied conversation/ticket/citizen IDs; external tools can read arbitrary env credentials and follow redirects | Historical scopes; tenant AI blocked | 2.8C | 2.8C / 2.8F | Foreign UUID/phone, unbound tool, env credential, private-host redirect | Tool bound to execution context; no credential or SSRF escape |
| D-AI-OUTBOUND | 2.8A | AI messaging | AI replies bypass the tenant outbound gate, capability, permission, admission, rate limit and semaphore and write tenant-null outbox events | Tenant AI blocked; `TENANT_OUTBOUND_MESSAGING_ENABLED=false` | 2.8C | 2.8E | Blocked send, consent, outbox owner, two-tenant line | Every AI send uses the tenant outbound chain |
| D-AI-QUOTA | 2.8A | AI quotas | No token/cost accounting, AI rate limit, semaphore or fairness | Per-run iteration/tool caps only | 2.8C | 2.8F | Two tenants exhaust budgets independently; concurrency | Budgets enforced; one tenant cannot starve another |
| D-AI-SECRETS | 2.8A | AI credentials | Global provider keys; plaintext verify/webhook secrets in metadata; auth headers in tool rows; credential material in admin DTOs | Platform-only admin; WhatsApp tokens encrypted | 2.8B | 2.8B / 2.8F | DTO redaction, rotation invalidation, tenant provider key | No secret in prompt, log or DTO; tenant credential isolation |
| D-AI-DOC | 2.8A | Document processing | Document text is not integrated in the agent turn; OCR exists only in the internal test surface; no structured extraction or validation | Private media; role-gated test surface | 2.8E | 2.8E | Malicious/oversized document, cross-owner attachment, injection, hallucinated fields | Document ownership, validation and evidence; document never grants authority |
| D-AI-WORKFLOW | 2.8A | Workflows and automation | No workflow engine, no definition/version ownership, no automation trigger registry; tenant bot actions blocked | FSM V2 only; `RB-BOT` | 2.8C | 2.8D | Version pinning, trigger spoof, recursive trigger, bot authorization | Immutable versions; trigger grants no authority; bot operation authorized |

The AI dependency register does not change any Phase 2.7 guarantee and does not
enable a tenant. `RB-BOT`, `D-REVIEW`, `D-CONSENT`, `D-OPTOUT` and `D-RET` remain
open.

---

## Phase 2.8B update

- AI configuration now depends on `Tenant` (`tenant_id`, `ON DELETE RESTRICT`) for agents,
  topics, prompts and tools.
- `CommunicationLine` ↔ AI agent binding is owner-consistent at the database level.
- The tenant AI administration depends on `TenantContext`, the two AI configuration
  permissions and the existing audit service. It does not depend on an AI capability or on
  the outbound messaging gate.
- AI execution still depends on the future execution context (2.8C) and the tenant outbound
  chain (2.8E); neither dependency is satisfied here.

## Phase 2.8C boundary dependencies

- Historical CRM profile changes reuse the scoped CRM repository inside the invocation transaction.
- Ticket mutations, handover, tags, external HTTP and private outbound have no admitted AI adapter. They require authorization on a pinned resource and their existing domain constraints.
- Tenant execution requires an authorized producer, current membership/permissions/capabilities or an explicit autonomous delegation policy. Infrastructure processing alone cannot supply any of them.

## Phase 2.8C.1 boundary dependencies

- `human_initiated` execution depends on the tenant execution gate, the catalogue-only
  `tenant.ai.execution` permission and the `ai_execution` capability; all three are default-off and
  none is granted.
- Delegation depends on live membership, roles, permissions, tenant status and capability in the
  executing transaction. No delegated authority is persisted.
- CRM, ticket, department and handover adapters depend on the conversation/citizen/line binding and
  on the same transaction; they open no nested transaction or external effect.
- Recovery depends on PostgreSQL `FOR UPDATE SKIP LOCKED`, immutable invocation identity and the
  lease/deadline columns. It never depends on a model response.
- Workflows (2.8D) still need their own producer, trigger, persisted policy and resume contract;
  a workflow trigger or AI configuration grant is not execution authority. See
  [delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).

## Phase 2.8D.1 update

- The authenticated producer depends on the default-off execution gate, the catalogue-only
  `tenant.ai.execution` permission, the `ai_execution` capability, live membership and a durable
  consumer port. No consumer implementation exists, so admission is denied with `503`.
- Workflow configuration depends on tenant ownership of the referenced agent, topic, prompt and
  internal tool. A published version is a declaration: it creates no execution authority and the
  runtime must revalidate every reference.
- Publishing depends on the distinct `tenant.workflows.configuration.publish` permission; no role
  or Owner receives it.
- No new external infrastructure or third-party dependency was introduced.

## Phase 2.8D.2 dependencies

- Execution admission depends on an owned, active definition with a published
  immutable version and on `tenant.workflows.execution.start`.
- The `workflows_execution` capability ANDs the global
  `TENANT_WORKFLOW_EXECUTION_ENABLED` gate; the API also requires a declared
  durable consumer (`WORKFLOW_EXECUTION_WORKER_ENABLED`).
- The runtime revalidates tenant status, membership, permission, capability,
  definition and gate before each step and again under lock at checkpoint.
- `ai_execution` depends on ADR-006 tool authorization integration and a durable
  AI dispatcher (2.8D.3); `domain_tool` depends on 2.8D.3; `wait_for_event`
  depends on 2.8D.4.
- No Redis, Temporal, n8n, BullMQ or new dependency was installed.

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
## Phase 2.8D.4 dependencies

- Workflow waits depend on `workflow_executions` / `workflow_step_executions`
  (2.8D.2), the tenant/membership/permission model (2.8D.2), and the conversation
  binding through `messages`/`conversations`.
- Event ingress depends on the closed catalogue; ticket realtime events are not
  consumed as workflow triggers. A future inbound provider integration (2.8E)
  must add a producer explicitly.
- No dependency on Redis, Temporal, n8n, BullMQ or an external orchestration service
  was introduced.

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.

<!-- phase-2.8d.5.1 -->
## Phase 2.8D.5.1 corrective checkpoint

- The cursor partition adds **no** new infrastructure dependency: still
  PostgreSQL only, no Redis, broker or orchestrator.
- The private consumers are wired in-process behind default-off gates; no new
  service identity or external dependency is created.
- Dependent blockers (capacity, identity, retention, reconciliation,
  independent review, deployed consumers) remain registered and open.
- Evidence: `WORKFLOW_PHASE_2.8D.5.1_ACCEPTANCE.md`,
  `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`.

<!-- phase-2.8e.0 -->
## Phase 2.8E.0 architecture checkpoint

No dependency was added, removed or satisfied. The conversational/document
design set introduces no new infrastructure: it reuses PostgreSQL, the existing
inbox/outbox, the bounded workflow engine, private GCS media, the existing AI
execution boundary and the tenant capability/RBAC catalogues. New dependencies
that would require approval are a bounded native-document parser, an OCR
provider decision and a multicotizador contract; none is installed or selected.
See `AI_PHASE_2.8E_IMPLEMENTATION_PLAN.md` and
`AI_PHASE_2.8E.0_ARCHITECTURE_ACCEPTANCE.md`.

<!-- phase-2.8e.1 -->
## Phase 2.8E.1 checkpoint

No dependency was added, removed or satisfied. The producer reuses PostgreSQL,
the migration-96 event inbox, the bounded workflow engine, the existing inbound
webhook/ingestion path and the existing tenant capability service. A new
default-off environment gate was added; it is configuration, not a new
dependency. Parser, OCR, multicotizador and AI-provider decisions remain for
later checkpoints. Evidence: `AI_PHASE_2.8E.1_ACCEPTANCE.md`.

## 2.8E.2 dependency

Conversational handover now depends on the existing Conversation /
ConversationMeta / Ticket rows, the WorkflowWait event inbox and the realtime
outbox. It introduces no new external dependency and no new service. The
approval aggregate remains a future dependency (`AI_HUMAN_APPROVAL_CONTRACT_DESIGN.md`).

## Phase 2.8E.3 dependencies (2026-12-14)

The document pipeline depends on Attachment/Message/Conversation/Citizen/
CommunicationLine ownership, private object storage, the existing tenant
context/permission/capability services, `TenantWorkScheduler` and the existing
worker lifecycle. It adds no external service and no AI/OCR provider. Future
dependencies: an authorized PDF parser, an OCR engine and the 2.8E.4 structured
extraction consumer.

## Phase 2.8E.4 dependencies (2026-12-14)

| Dependency | Direction | State |
| --- | --- | --- |
| Document processing result/pages | extraction depends on document | Available |
| Parser/OCR authorization and sandbox | document extraction depends on security/infra | Blocked |
| Semantic AI provider | extraction depends on an approved provider | Not integrated |
| Schema/catalogue product requirements | extraction depends on product | Synthetic reference only |
| `WorkflowWait` field-question binding | quotation workflow depends on extraction | Designed, not implemented |
| Retention decision (`D-RET`) | extraction depends on legal/policy | Open |
| Independent review (`D-REVIEW`) | all AI/document work | Open |

## Phase 2.8E.5 quotations

| From | To | Contract |
| --- | --- | --- |
| quotation case | documents | verified attachment/processing references |
| quotation case | structured extraction | pinned schema + field evidence references |
| quotation case | workflows | linked execution, domain operations, `WorkflowWait` |
| workflow domain tool | quotations | read/update/request operations with live authority |
| quotations | conversations | conversational control and citizen/conversation binding |

No dependency points back into electoral features.


## Phase 2.8E.6

Pending external dependencies are inventoried in `AI_PHASE_2.8F_HANDOFF.md`; none was implemented.


## Phase 2.8F.0 (2026-12-14)

External dependencies identified by the 2.8F.0 audit, none contracted or enabled:

| Dependency | Direction | State |
| --- | --- | --- |
| Secret manager (candidate GCP Secret Manager) | provider → Nexo | not provisioned |
| Workload identities / IAM | infra → Nexo | not implemented (`RB-IDENTITY`) |
| LLM provider for tenant documents | Nexo → provider | not approved |
| OCR provider (remote) | Nexo → provider | not approved for tenant documents |
| Native PDF parser / self-hosted OCR | local dependency | not installed or approved |
| Multicotizador | Nexo → provider | no contract, endpoint or auth |
| Browser automation target | Nexo → provider | architecture only |
| External tool providers | Nexo → provider | blocked; empty credential catalogue |
| Provider data-processing terms | legal | not approved (`D-RET`) |

Internal dependencies: credential resolver → budget service → effect intent →
provider catalogue → reconciliation. Their order is fixed by
`AI_PHASE_2.8F_IMPLEMENTATION_PLAN.md`.

## Phase 2.8F.1

| Dependency | Direction | State |
| --- | --- | --- |
| Credential metadata → tenant/line ownership | PostgreSQL composite FK | implemented |
| Credential resolver → authorization port | internal | fail-closed default |
| Credential resolver → SecretStore port | internal | fake only; GCP unavailable |
| Credential lifecycle → external secret backend | external | not atomic; documented |
| Legacy line ciphertext → new resolver | internal | no fallback; migration not authorized |

| Budget authority → PostgreSQL coordination | internal | implemented; reuses row locks |
| Budget settlement → provider usage adapter | internal | pending; fake/synthetic only |
| Quotation fairness → tenant work scheduler | internal | shares the durable cursor; no new bucket |
| Usage ledger → retention/maintenance | internal | `D-RET` still open; no purge authorized |
| Credential resolution → revocation revalidation | internal | fixed after the store await |

## Phase 2.8F.5.0 dependencies (2026-12-15)

| Dependency | Direction | State |
| --- | --- | --- |
| Parser runtime → kernel namespaces/cgroups | infra → Nexo | Tier 1 (`bwrap`/`unshare`/`prlimit`) verified in this dev host; Tier 2 container not provisioned |
| `pdfjs-dist` → local CMaps/standard fonts | internal asset | not installed |
| OCR engine → PDF rasterizer | local | not selected; Tesseract cannot read PDF |
| OCR engine → traineddata (`spa`, `eng`) | data | not installed; checksums required |
| Secret Manager adapter → workload identity and IAM | infra → Nexo | not provisioned (`RB-IDENTITY`) |
| AI adapter → credential resolver / budget ledger / external gateway | internal | **not wired**; adapters read env keys |
| Multicotizador adapter → provider contract | Nexo → provider | absent (no endpoint, auth or terms) |
| Budget hold → document worker | internal | not wired (`document_pages` has no consumer) |
| Budget hold → AI, extraction, OCR, quotation, outbox | internal | not wired (six bypass paths) |
| Provider data policy → legal/DPA | legal | not approved (`D-RET`) |
| Independent review → all AI/document work | assurance | not performed (`D-REVIEW`) |

No dependency above is satisfied. The readiness gate records them; it does not
close them. Evidence: `AI_PHASE_2.8F.5.0_READINESS_ACCEPTANCE.md`.

## Phase 2.8F.5.1 update (2026-12-15)

Document processing now depends on: `pdfjs-dist@6.5.438` (parser),
Bubblewrap/systemd cgroup (local isolation, host-provided), and the resource
budget service (`document_pages`). Cabinet/identity dependencies are unchanged.
No new external provider dependency was introduced.

## Update · Phase 2.8F.5.2 (2026-12-15)

Additional local dependencies of the document runtime: `@napi-rs/canvas@1.2.1`
(MIT, rasterization only) and the contained native Tesseract `5.5.0` OS package
plus `tessdata_fast` pinned models. They are not external providers and add no
credential or egress dependency. `document.ocr` joins `document.process` as a
resource-budget operation on the existing `document_pages` unit. Cabinet and
identity dependencies are unchanged.

## Phase 2.8F.5.3 / 5.3.1

`@google-cloud/secret-manager@8.1.0` is a direct backend dependency (Phase
2.8F.5.3.1), with `google-gax@6.18.0` and `google-auth-library@11.4.0` pinned
for its subtree only. The application runtime is Node.js 24.24.0 LTS; the
document runtime stays independent. The adapter introduces no AI provider, no
egress in tests and no new credential flow. IAM/project dependencies remain
external and unprovisioned.

## Phase 2.8F.5.4.0 — extraction provider dependencies (2026-12-15)

Design-only dependencies; **none is closed or enabled by provider selection**.
Recommended provider/model pending approval: OpenAI
`gpt-5.4-mini-2026-03-17`; secondary Anthropic `claude-sonnet-5-5`.

| ID | Dependency / owner | Acceptance test | Rollout condition |
| --- | --- | --- | --- |
| D-EXTRACT-EFFECT | Extraction → existing external gateway; Architecture/DBA | Owned structured-job kind/attempt binding, wrong-tenant/source rejection, atomic dispatch | Future additive catalogue/effect-kind migration approved; never fabricate another effect kind |
| D-EXTRACT-CRED | Gateway → CredentialResolver/Secret Manager; Security/Infrastructure | Exact tenant/provider/purpose/version, concurrent revocation, no env/platform/legacy fallback | Dedicated tenant-only operation + workload identity; RB-IDENTITY open |
| D-EXTRACT-METER | Gateway → resource ledger; Product/SRE | Atomic tokens+requests reserve; missing policy denial; actual usage/overage; invalid output still accounted | Approved finite provider policies; no duplicate worker reservation; RB-LIMITS open |
| D-EXTRACT-CODEC | Provider → controlled HTTPS; Backend/Security | Fixed envelope/endpoint/headers; DNS pin/TLS/redirect/byte/time/cancel tests | Closed operation codec, no SDK network bypass; deployed egress still separate |
| D-EXTRACT-RECEIPT | Remote response → durable job checkpoint; Architecture | Crash after response/before semantic completion, compatible replay, stale worker, no resend | Atomic usage/result receipt and local adoption; insufficient provider evidence keeps D-REC open |
| D-EXTRACT-EVIDENCE | Provider → E.4 schema/evidence → QuotationCase; Document/Quotation domains | Unknown/fabricated/contradictory/type/Unicode evidence, human confirmation, owned case link | Existing closed schemas preserved; no model business authority or real quote request |
| D-EXTRACT-PRIVACY | Minimization → Legal/Product/tenant authority | PII/A-B sentinel, projection/span/hash mapping, partial-source denial | Signed data-class/terms/region/subprocessor/retention/deletion approval; no real data; D-RET open |
| D-EXTRACT-EVAL | Synthetic corpus → AI/Product | 60 proposed invented fixtures, locked split, predeclared field/evidence/usage/latency metrics | Separate real synthetic-only call/spend approval; no real-document quality claim |

Runtime/package dependencies are unchanged: Node 24.24.0, independent document
sandbox (768 MiB), Secret Manager 8.1.0 and scoped overrides. **Zero new npm
dependencies recommended** for the first adapter; use existing transport.
F.5.4.1 requires explicit owner decisions A–L plus future additive DB scope.
No implementation, shared migration, backfill, grant, provider call or
deployment here. Evidence: `AI_PHASE_2.8F.5.4.0_READINESS_ACCEPTANCE.md`.

## Phase 2.8F.5.4.1 update (2026-12-15)
New dependency edges: structured extraction → external-effect gateway →
credential resolver and resource budgets; adapter → OpenAI Responses API
(blocked, no real call). The OpenAI dependency is not approved for real data or
commercial use. See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.1.1 update (2026-12-15)
New edge: structured extraction lease recovery → external-effect binding and
attempt receipts → resource-budget state. Adoption additionally depends on the
persisted StructuredExtractionResult and its evidence. No new provider edge was
enabled. See [F.5.4.1.1 acceptance](AI_PHASE_2.8F.5.4.1.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.2 update (2026-12-15)
New edges: structured extraction evidence → document-processing page text and
page hash (read-only); structured extraction result → QuotationCase field
consolidation → quotation readiness → FakeQuotationAdapter only. No new
provider edge was enabled and no real quotation dependency was added. The
extraction and quotation schemas remain only partially name-compatible; a
versioned mapping is a pending product dependency, not an implicit one.
