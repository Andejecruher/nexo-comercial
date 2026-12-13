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
