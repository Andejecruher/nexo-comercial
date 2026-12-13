# Distributed Infrastructure Plan

**Phase:** 2.7 design (to be implemented in 2.7B–2.7H)
**Predecessor:** `SHARED_INFRASTRUCTURE_AUDIT.md`
**Status:** Design only. Nothing here is implemented, no migration exists and no
tenant is enabled.

This plan consolidates the transversal guarantees still missing after CRM,
messaging, tickets and campaigns. It deliberately avoids per-module
reimplementation: every mechanism below reuses PostgreSQL, the existing
Pub/Sub realtime path or the existing Cloud Tasks dispatcher.

---

## 1. Principles

1. **Reuse before adding.** PostgreSQL is already the coordination store for
   claims, leases, fences and fixed-window limits. No Redis, Kafka, RabbitMQ or
   new broker is introduced without a demonstrated need and an explicit ADR.
2. **Persisted ownership beats payload.** A job's tenant, actor and resource are
   written once by an authorized server context and re-read before effects.
3. **Revalidate before effect.** Authorization is checked at enqueue and again
   immediately before an external side effect, accepting that a TOCTOU window
   can be narrowed but never eliminated.
4. **Fail closed for authorization, degrade gracefully for convenience.**
   Invalidation loss must never grant access; it may only delay revocation.
5. **No silent loss of authorized work.** Backpressure parks or rejects with an
   observable state; it never discards a durable intent.
6. **Uncertain external results are quarantined.** No automatic resend and no
   arbitrary "mark delivered" tool.
7. **Every distributed claim has an owner, a lease and a fence.**
8. **Observability is part of the contract**, with bounded metric labels.

## 2. Target architecture

```mermaid
flowchart TB
  subgraph Producers
    H[Tenant HTTP]
    P[Authenticated provider webhook]
    I[Internal infrastructure]
    AI[Future AI / workflow]
  end

  subgraph Context["Durable job context (2.7B)"]
    C1[Owner: tenant / historical / infrastructure]
    C2[Actor + authorization snapshot]
    C3[Resource + idempotency + correlation]
  end

  subgraph Coordination["Coordination (2.7C/2.7D)"]
    L[Rate and concurrency leases in PostgreSQL]
    F[Fair tenant selection]
    B[Backpressure / admission]
  end

  subgraph Execution["Durable execution"]
    O[Outbox / Inbox / Realtime outbox / Bulk / Campaign]
    G[Pre-effect revalidation]
  end

  subgraph Invalidation["Invalidation (2.7E)"]
    E[Authorization events via existing realtime transport]
    V[Periodic revalidation fallback]
  end

  subgraph Evidence["Evidence (2.7G)"]
    M[Metrics and logs]
    R[Auditable recovery]
    T[Retention and quarantine]
  end

  Producers --> Context --> Coordination --> Execution --> G
  Invalidation -. revoke .-> Execution
  Execution --> Evidence
```

## 3. Technology evaluation

| Option | Consistency | Atomicity | Latency | Contention | Durability | Ops cost | Restart | Partition | Local tests | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PostgreSQL atomic ops | Strong (single row) | Yes (`UPDATE ... RETURNING`, `ON CONFLICT`) | ~1 ms local, network RTT | Row-level; hot keys serialize | WAL durable | Already operated | Survives | Fails closed without DB | Excellent (disposable harness) | **Recommended** |
| Redis | Strong per key, weaker durability by default | Lua / INCR | Sub-ms | Single-threaded per shard | Depends on AOF/RDB | New service, auth, HA | Needs persistence config | Split-brain risk | Adds container | **Not justified now** |
| Cloud Tasks | At-least-once enqueue | Enqueue only | 10–100 ms | Queue-level | Managed | Already used | Managed | Managed | Emulator not in repo | Good for dispatch/pacing, **not a limiter** |
| Pub/Sub broker mechanisms | At-least-once | None | Low | Subscription-level | Managed | Already used | Managed | Managed | Emulator available | Good for fan-out, **not a work queue or limiter** |
| Hybrid PG + Cloud Tasks | Strong state + managed dispatch | Yes at PG | Low | Same as PG | Both | Moderate | Good | Good | Emulator + PG | **Recommended for pacing** |

Decision: keep PostgreSQL as the authority for limits, leases, fairness and
invalidation state. Cloud Tasks may schedule work; it must not be treated as a
per-tenant quota. Pub/Sub remains fan-out only.

**Proposed ADR:** `ADR-003-postgresql-coordination-for-distributed-limits`
(no Redis; single atomic statement per acquisition; fail-closed for sends).

## 4. Distributed rate limiting requirements (2.7C)

### Dimensions

- `tenantId` (mandatory for tenant work)
- `communicationLineId`
- `wabaId` / provider phone number id (when applicable)
- operation type (`send`, `media`, `campaign`, `bulk`, `auth`, `ai`)
- provider
- global ceiling

### Distinct concepts

| Concept | Meaning | Mechanism |
| --- | --- | --- |
| Rate | Events per unit time | Token bucket |
| Concurrency | In-flight operations | Lease/semaphore rows |
| Quota | Total per period (future commercial) | Counted usage, not pricing |
| Pending work | Queue depth | Count + admission rule |
| Backpressure | Slow or reject new work | Park / 429 / defer |
| Commercial limit | Plan-based ceiling | **Out of scope; requires approval** |

### Algorithm comparison

| Algorithm | Burst control | Boundary issue | Distributed cost | Fit |
| --- | --- | --- | --- | --- |
| Fixed window (current) | Allows 2× burst at boundary | Yes | One upsert | Adequate for coarse quotas, weak for provider pacing |
| Sliding window log | Exact | None | Many rows or Redis-like sorted set | Too heavy in PG |
| Sliding window counter | Approximate | Small | Two counters | Good compromise |
| Leaky bucket | Smooth output | None | Queue semantics | Good for pacing a line |
| Token bucket | Controlled burst | None | One atomic row update | **Best balance** for provider/line limits |
| Distributed semaphore | Concurrency, not speed | N/A | Lease rows with expiry | **Required** alongside rate |

Recommendation: **token bucket for rate + leased semaphore for concurrency**,
both in PostgreSQL. Use `clock_timestamp()` from the database, never the
application clock. One acquisition is a single `UPDATE ... RETURNING` on a
`(scope, key)` row; refill is computed from `now - updated_at` and `rate`.

### Dimensions to enforce

- Per line: conservative provider pacing (campaign already uses 5/s default;
  individual messaging has none).
- Per tenant: aggregate ceiling across lines (prevents one tenant with many
  lines from monopolizing a shared provider).
- Per WABA: only where the provider exposes it.
- Global: protect the process and the provider integration.
- Concurrency: per tenant and per line, independent from rate.

### Failure policy

- External send: **fail closed** (park with a retry time, never send unaccounted).
- Non-security convenience limits: may fail open with a logged reason.
- PostgreSQL unavailable: no send.

## 5. Fairness, concurrency and backpressure (2.7D)

### Fairness policy

Minimum policy, in order:

1. **Per-tenant in-flight cap** (semaphore lease) so one tenant cannot occupy all workers.
2. **Deficit round-robin selection** across tenants with eligible work: a tenant that was served receives a deficit penalty; ordering uses persisted `last_served_at` / deficit, not a random or insertion order.
3. **Per-tenant queue cap** with observable backpressure (`parked` / `429` / deferred), never silent drop.
4. **Same policy for inbox, outbox and realtime relay**, parameterised per domain.
5. **No commercial priority** until plans are approved.

Distinguish explicitly: within-batch fairness (today), between-batch fairness,
between-worker fairness and global no-starvation. Only the first is proven today.

### Backpressure states

`eligible` → `leased` → `in_flight` → `done` / `failed_retryable` →
`dead_lettered` / `uncertain` / `parked`. Admission exposes counts per tenant
and a reason for parking. A parked intent retains its owner and payload.

## 6. Durable job context contract (2.7B)

Design a branded discriminated union, runtime-validated like the existing
repository scopes, but for **work** rather than a repository call:

```ts
type DurableJobContext =
  | { kind: 'user';          tenantId: string; actorUserId: string; membershipId: string;
      authorizationVersion: string; correlationId: string; idempotencyKey: string }
  | { kind: 'provider';      provider: string; tenantId?: string; lineId?: string;
      externalEventId: string; correlationId: string }
  | { kind: 'infrastructure'; operation: string; correlationId: string }
  | { kind: 'historical';    operation: string; correlationId: string }
  | { kind: 'ai';            tenantId: string; actorUserId?: string; runId: string;
      toolCallId?: string; correlationId: string };
```

Rules:

- Private symbol brand + `assertDurableJobContext`; a JSON payload cannot impersonate it.
- `tenantId` is persisted at enqueue from an authorized server context; a broker-supplied tenant id is never trusted alone.
- No JWT, refresh token, provider access token or secret is stored in a payload.
- Actor authorization is re-resolved from rows before an effect.
- `authorizationVersion` is a snapshot for invalidation, not a substitute for a DB check.
- The existing domain scopes remain and are used inside the job; the job context answers "who owns this work", not "what may this domain operation do".

Adoption order: bulk jobs, export jobs, inbox/outbox work items, campaign
intents, then future AI runs.

## 7. Distributed invalidation contract (2.7E)

Reuse the existing realtime Pub/Sub transport with a bounded event type:

```ts
type AuthorizationInvalidation = {
  eventId: string;            // idempotency
  kind: 'authorization.invalidated';
  subject: 'session' | 'user' | 'membership' | 'role' | 'permission'
         | 'capability' | 'tenant' | 'line' | 'credential';
  subjectId: string;
  tenantId?: string;
  version: string;            // monotonic or timestamp
  occurredAt: string;
  correlationId: string;
};
```

Consumers: WebSocket gateway (drop rooms / disconnect), line cache (drop keys),
API request caches (none authoritative today), workers (revalidate before the
next effect).

Rules:

- The event carries no credential or sensitive payload.
- Consumers are idempotent; out-of-order events are handled by comparing
  `version` (an older version never resurrects state).
- Delivery failure degrades to periodic revalidation (the 60 s heartbeat), never
  to permanent authorization.
- The event is never the sole authorization source: every effect still checks
  persisted state.
- Session revocation: keep the 15 min access-token ceiling, add a per-request
  session check on sensitive routes (refresh session by `jti`), and push an
  invalidation to sockets. Do not promise instant revocation across failures.
- Line/credential changes publish an invalidation so every instance drops the
  in-memory cache entry.

## 8. Revocation of asynchronous work

States: `pending`, `claimed`, `preparing`, `external_in_flight`, `accepted`,
`uncertain`, `terminal`.

Rules:

- Pending/claimed work re-reads tenant, membership, actor, capability, line and
  consent before an effect.
- A revocation marks the work `cancelled` with a reason and an audit entry.
- An external call already in flight cannot be undone; its result is recorded as
  accepted or uncertain.
- Uncertain results require an auditable, authorized recovery workflow with
  evidence; no tool may mark them delivered arbitrarily.
- The campaign guard's final revalidation is the reference implementation; its
  domain rules stay in the campaign domain.

## 9. Tenant-aware bulk actions (2.7F)

Incremental design:

1. Persist `tenantId`, `actorUserId`, `membershipId` and an authorization
   snapshot on the job; persist `tenantId` and the target resource owner on each
   item.
2. Validate every target at enqueue (same tenant, resource visible to the actor)
   and again at execution.
3. Execute through existing domain services with a tenant scope, never a
   historical fallback and never by raw UUID.
4. Keep partial results explicit per item (`succeeded`, `failed`, `uncertain`,
   `cancelled`) with a reason.
5. Keep the global advisory lock temporarily, then replace it with per-tenant
   leases so one tenant cannot monopolize the queue.
6. Keep the legacy route blocked for tenant users until the tenant-aware worker
   exists.

The current structures are insufficient: they have no owner, no tenant, no
capability check and no target ownership check.

## 10. Recovery, retention and observability (2.7G)

### Recovery

- A single recovery service with an explicit operation scope, an authorized
  actor, the original job context, evidence, and an audit entry.
- It may re-dispatch, cancel or quarantine; it may not fabricate a provider result.
- Terminal states are immutable except through the audited workflow.

### Retention (technical defaults to be approved)

| Data | Proposed technical default | Notes |
| --- | --- | --- |
| Outbox / realtime outbox terminal | 30 days | Keep dead-letter longer |
| Notification | 90 days | User-visible history |
| Template status events | 90 days | Provider audit |
| Campaign execution/recipient | 180 days after terminal | Commercial/legal period pending |
| Bulk jobs/items | 90 days after terminal | |
| Webhook event log | 30 days processed | |
| Rate-limit counters | 24 hours | Prune scheduled |
| Audit log | Indefinite (append-only) | Legal review required |

These are proposals, not contractual periods. No real data is deleted.

### Observability

- Structured fields: `correlationId`, `tenantId`, `jobId`, `actorId`, `resourceId`,
  `eventType`, `attempt`, `durationMs`, `status`, `blockReason`.
- Metrics: queue depth, oldest pending age, lease expiry, uncertain results,
  backpressure parks, rate-limit rejections, invalidation lag.
- Labels: bounded only (`tenantId`, `eventType`, `status`, `operation`). Never
  phone numbers, message bodies, tokens or unbounded resource ids.
- No Prometheus/OTel exists today; adding one is a separate decision. A minimal
  structured-log + counter contract can ship first.

## 11. Checkpoints

### 2.7B — Durable Job Context & Ownership

| Field | Content |
| --- | --- |
| Objective | One validated job context and persisted ownership for all durable work |
| Dependencies | This audit; existing domain scopes |
| Files | New `backend/src/services/jobs/*`; bulk, export, inbox, outbox, campaign consumers |
| Models | `ConversationBulkJob/Item` (tenant/actor), `ExportJob` (tenant/actor) or documented platform scope |
| Changes | Context type, assertions, enqueue/execute wiring, revalidation helper |
| Migrations | Additive owner/actor columns + indexes; no backfill of private rows |
| Infrastructure | None |
| Risks | Scope creep, duplicated domain rules |
| Tests | Unit contract, PG ownership, two-tenant bulk denial, payload impersonation |
| Acceptance | No durable consumer trusts a broker tenant id; legacy rows stay explicit historical |
| Blockers | Legacy route containment |
| Containment | Keep tenant bulk route blocked |

### 2.7C — Distributed Rate Limiting & Technical Quotas

| Field | Content |
| --- | --- |
| Objective | Shared per-line/per-tenant/global rate + concurrency limits |
| Dependencies | 2.7B context |
| Files | `postgres-rate-limiter.service.ts`, provider, campaign guard/worker, worker wiring |
| Models | New `rate_limit_buckets` (or evolve `rate_limit_counters`), `concurrency_leases` |
| Changes | Token bucket SQL with DB clock, dimensions, prune job, fail-closed sends |
| Migrations | Additive tables/indexes |
| Infrastructure | None (PostgreSQL) |
| Risks | Hot-row contention, clock correctness, double counting |
| Tests | Two-instance aggregate limit, boundary burst, denied attempts, DB clock, failure |
| Acceptance | Two processes never exceed the configured line limit; tenant aggregate enforced |
| Blockers | Provider limits are external and unverified |

### 2.7D — Fairness, Concurrency & Backpressure

| Field | Content |
| --- | --- |
| Objective | Per-tenant in-flight cap, fair selection, observable backpressure |
| Dependencies | 2.7B/2.7C |
| Files | Outbox/inbox/realtime selection, worker wiring, metrics |
| Models | Tenant lease/deficit table or columns |
| Changes | Deficit round-robin, per-tenant semaphore, admission limits |
| Migrations | Additive |
| Infrastructure | None |
| Risks | Throughput loss, starvation inversion, lock contention |
| Tests | Two tenants with 1 vs 1000 jobs, two workers, starvation bound, parking |
| Acceptance | Small tenant's oldest job age is bounded under a large tenant's load |
| Blockers | Load harness (§13) |

### 2.7E — Distributed Authorization Invalidation

| Field | Content |
| --- | --- |
| Objective | Fast invalidation plus periodic revalidation for sessions, membership, permissions, capabilities, lines |
| Dependencies | 2.7B |
| Files | Auth/session, websocket gateway, line cache, pubsub contracts, controllers |
| Models | None required; optional `authorization_versions` |
| Changes | Invalidation event, consumers, sensitive-route session check, cache drops |
| Migrations | Optional |
| Infrastructure | Existing Pub/Sub |
| Risks | Event loss, ordering, over-trusting the event |
| Tests | Two API instances, revoked session, suspended user/membership, capability off, line rotated, lost event fallback |
| Acceptance | Revocation converges within the heartbeat bound; no effect without a DB check |
| Blockers | None |

### 2.7F — Tenant-aware Bulk Actions

| Field | Content |
| --- | --- |
| Objective | Owned, per-item-authorized bulk execution |
| Dependencies | 2.7B/2.7D |
| Files | Bulk schema/queue/worker/controller/routes, Prisma models |
| Models | `ConversationBulkJob`, `ConversationBulkItem` |
| Changes | Tenant/actor/ownership columns, enqueue and execute validation, per-tenant leases |
| Migrations | Additive; legacy rows stay unowned and blocked |
| Infrastructure | None |
| Risks | Cross-tenant execution, duplicated business rules |
| Tests | Tenant A/B, dual user, foreign conversation UUID, revoked permission mid-job, partial results |
| Acceptance | No item executes outside its persisted tenant; no historical fallback |
| Blockers | Legacy route exposure |

### 2.7G — Recovery, Retention & Observability

| Field | Content |
| --- | --- |
| Objective | Auditable recovery, retention, quarantine, metrics |
| Dependencies | 2.7B–2.7F |
| Files | Recovery service, retention jobs, logging/metrics |
| Models | Retention indexes/columns, recovery audit |
| Changes | Bounded purges, dead-letter policies, uncertain workflow |
| Migrations | Additive |
| Infrastructure | None mandatory |
| Risks | Data loss, over-broad recovery |
| Tests | Retention eligibility, parked never deleted, recovery authorization, no fabricated results |
| Acceptance | No unbounded table remains; uncertain results cannot be marked sent without evidence |
| Blockers | Legal/commercial retention approval |

### 2.7H — Security Verification & Final Acceptance

| Field | Content |
| --- | --- |
| Objective | Adversarial, concurrency, load, multi-instance and regression proof |
| Dependencies | 2.7B–2.7G |
| Files | Tests and matrices only |
| Models | None |
| Changes | None functional |
| Migrations | None |
| Infrastructure | Existing emulators + disposable PG |
| Risks | False confidence from single-process tests |
| Tests | Full matrix (§12), load scenarios (§13) |
| Acceptance | Every 2.7 criterion has executable evidence; residual risks are explicit |
| Blockers | Independent review |

Checkpoints may be merged only when their tests can be written together without
weakening a guarantee (for example 2.7C + the concurrency part of 2.7D).

## 12. Test matrix

| Scenario | Tenant A | Tenant B | Dual user | Owner w/o perms | Authorized actor | Suspended user | Suspended membership | Suspended tenant | Capability off | 2 APIs | 2 workers | 2 gateways | Shared line same tenant | Different tenant lines | Needs real PG | Needs multi-process | Needs emulator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Job ownership / payload tamper | ✓ | ✓ | ✓ | | ✓ | | | | | | ✓ | | | | ✓ | | |
| Bulk action isolation | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | | | | ✓ | | | ✓ | ✓ | | |
| Rate limit aggregate | ✓ | ✓ | | | | | | | | ✓ | ✓ | | ✓ | ✓ | ✓ | ✓ | |
| Fairness / starvation | ✓ | ✓ | | | | | | | | | ✓ | | | | ✓ | ✓ | |
| Backpressure | ✓ | ✓ | | | | | | | | | ✓ | | | | ✓ | | |
| Revocation: session | ✓ | | ✓ | | | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ | | | ✓ | ✓ | ✓ |
| Revocation: line / credential | ✓ | | | | | | | | | ✓ | ✓ | | | ✓ | ✓ | | |
| Invalidation lost / out of order | ✓ | ✓ | | | | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ | | | ✓ | ✓ | ✓ |
| Lease recovery / fencing | ✓ | ✓ | | | | | | | | | ✓ | | | | ✓ | ✓ | |
| Duplicate / out-of-order events | ✓ | ✓ | | | | | | | | ✓ | | ✓ | | | ✓ | | ✓ |
| Bulk partial results | ✓ | ✓ | | | ✓ | | | | | | ✓ | | | ✓ | ✓ | | |
| Recovery authorization | ✓ | ✓ | | ✓ | ✓ | | | | | | | | | | ✓ | | |
| Retention | ✓ | ✓ | | | | | | | | | | | | | ✓ | | |
| Observability fields | ✓ | ✓ | | | | | | | | | | | | | | | |
| Load | ✓ | ✓ | | | | | | | | | ✓ | | | | ✓ | ✓ | |

## 13. Load testing plan

No load harness exists in the repository (no k6, artillery or autocannon
dependency). Installing one requires authorization.

Proposed synthetic scenarios (local disposable PG + emulator + fake provider):

1. Two tenants, one with 1 000 pending intents, one with 10; measure oldest-age.
2. Four workers claiming concurrently; measure duplicates and lease steals.
3. Outbox saturation with provider latency 100 / 500 / 2 000 ms.
4. Simultaneous campaign executions across tenants.
5. Individual messaging concurrency against one line.
6. Inbound burst with batch windows.
7. Realtime event burst to two gateway replicas.
8. Rate-limit rejection and recovery.
9. Revocation during in-flight sends; count accepted vs uncertain.
10. Worker kill/restart mid-batch; measure recovery time.

Metrics: throughput, p50/p95/p99 latency, queue depth, oldest pending age,
starvation ratio, error rate, duplicate sends, provider calls, DB connections,
lease expiry count, uncertain count, recovery time.

No production targets are defined: they require evidence and business approval.
Record hardware, configuration and limitations for every experiment.

## 14. AI and workflow dependencies (Phase 2.8, not implemented)

A future AI run needs the same contracts plus:

- durable context (`kind: 'ai'`) with tenant, actor, run, tool call and correlation;
- per-tenant quotas and concurrency, separate from messaging limits;
- authorization revalidation before every tool effect;
- revocation of a run and of its pending tool calls;
- audit of prompts, tool calls and external effects with redaction;
- no credential in the run payload;
- document processing as a bounded job with retention.

Blocked consumers remain blocked until they use the shared context and
revalidation.

## 15. Proposed ADRs

- `ADR-003-postgresql-coordination-for-distributed-limits`
- `ADR-004-durable-job-context`
- `ADR-005-authorization-invalidation-contract`
- `ADR-006-uncertain-external-results-and-recovery`

## 16. Acceptance criteria for Phase 2.7

- A durable job cannot execute outside its persisted owner.
- Two process instances never exceed a configured shared limit.
- A small tenant is not starved by a large tenant.
- Revocation converges within a documented bound and never grants access.
- Bulk actions are tenant-aware with explicit partial results.
- Every high-volume table has an approved retention/quarantine policy.
- Uncertain external results have an auditable recovery path.
- Metrics identify a tenant incident without unbounded labels.
- Every criterion has executable evidence and residual risks are stated.

## Phase 2.7B update

2.7B delivered the ownership/context prerequisites only; it did not implement distributed limits.

- Durable job context contract and runtime validation are in place.
- Bulk jobs persist an explicit owner; export jobs persist an authorization class.
- Inbox transports share one execution boundary.
- PostgreSQL coordination is recorded in `ADR-003-postgresql-coordination-for-distributed-limits.md` as proposed and accepted for development.
- Still pending for 2.7C+: token buckets, distributed semaphores, fairness, backpressure, invalidation bus, retention policy, and contention/latency experiments.

## Phase 2.7C status

Token buckets over PostgreSQL are implemented for shared outbound line/tenant
budgets, with authoritative DB clock, atomic multidimensional acquisition and
durable deferral. Not implemented here: global fairness, concurrency
semaphores, backpressure, invalidation bus, private bulk/export execution.
Evidence and limits: `DISTRIBUTED_RATE_LIMITING.md`.

## Phase 2.7D status

Implemented on PostgreSQL:
- Fair tenant selection driven by a durable cursor plus a per-tenant advisory
  try-lock; in-batch rounds remain one intent per tenant per round.
- Leased distributed semaphore (global, tenant, line) with atomic
  multidimensional acquisition, token-fenced renewal/release and expiry
  recovery.
- Bounded deferral for rate limit/concurrency and bounded parking backoff for
  Inbox events (no provider retry consumption).
- Atomic per-tenant outbound queue admission at the two private producers.

Not implemented here: distributed invalidation bus (2.7E), tenant-aware bulk and
private exports (2.7F), general retention/recovery platform (2.7G), full load
harness. Evidence: `FAIRNESS_AND_WORK_SELECTION.md`,
`DISTRIBUTED_CONCURRENCY_CONTROL.md`, `BACKPRESSURE_AND_QUEUE_ADMISSION.md`.

## Phase 2.7E status

Implemented:
- Durable authorization invalidation intent (`authorization_invalidation_events`)
  written in the same transaction as the mutation, relayed to the existing
  Pub/Sub infrastructure and consumed idempotently.
- Per-instance PostgreSQL catch-up, so fan-out does not depend on a single push
  subscription; duplicates/delays/out-of-order events re-read authoritative state.
- Shared HTTP session policy (SI-03), WebSocket invalidation and fail-closed
  staleness bound (SI-08), cross-instance line-cache invalidation (SI-09).
- Bounded parked Inbox reactivation after persisted revalidation.
- Rate-limit bucket capacity is persisted and can only decrease; a stale larger
  configuration cannot increase shared budget.

Not implemented here: retention of invalidation rows, administrative recovery of
revoked campaign executions, private bulk/exports (2.7F), general observability
(2.7G). Evidence: `DISTRIBUTED_AUTHORIZATION_INVALIDATION.md`.

## Phase 2.7G update

Recovery, retention and observability checkpoint:

- durable effect identity and per-domain recovery policies (`JOB_RECOVERY_AND_RECONCILIATION.md`);
- state-specific retention with dry-run and reference protection (`DATA_RETENTION_AND_MAINTENANCE.md`);
- maintenance handlers verified locally; production Scheduler invocation documented, not deployed;
- orphan storage inventory/cleanup with a fake adapter only (`STORAGE_ORPHAN_DETECTION_AND_CLEANUP.md`);
- minimal transversal observability contract on the existing structured logger (`OPERATIONAL_OBSERVABILITY.md`);
- attempt-token fencing for bulk (migration 88).

Not closed: administrative recovery of uncertain work, campaign operator revoke,
bulk per-tenant fairness (needs the 2.7H load evidence), realtime bulk progress.

## Phase 2.7H update (final for Phase 2.7)

Infrastructure stabilization and final acceptance checkpoint:

- Multiprocess suites stabilized: 40/40 repetitions green after correcting two
  harness assumptions (crashed-holder lease vs child startup; lease-window CHECK).
- Two integral PostgreSQL runs green (57 and 58 suites; 697 and 699 passed,
  1 skipped each).
- Bulk claim fairness corrected by reusing the durable tenant cursor:
  150/0/0 → 50/50/50 (`bulk-fairness.postgres.test.ts`).
- Bounded load experiments executed for semaphore, fair selection, rate limiter,
  invalidation and bulk; no sustained mixed-workload or crash-under-load
  campaign was executed (`INFRASTRUCTURE_LOAD_TEST_REPORT.md`).
- ADR-003 revalidated from 2.7C–H evidence: PostgreSQL retained, Redis not
  introduced.
- Handoff contracts for AI workflows documented, not implemented
  (`AI_WORKFLOW_INFRASTRUCTURE_HANDOFF.md`).
- Commercial rollout blockers consolidated (`COMMERCIAL_ROLLOUT_BLOCKERS.md`).

Phase 2.8 is not started. No tenant is enabled. Commercial authorization remains
blocked pending independent review and the policy decisions in the blocker
register. Final verdicts: `INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.
