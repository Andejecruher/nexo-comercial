# Fairness and Work Selection — Phase 2.7D

**Scope:** fair selection of private outbound work across tenants, workers,
batches and time; durable scheduling cursor; interaction with campaign and
individual messaging; bounded deferral of tenants that cannot run.

**Not in scope:** a fully independent scheduler, a new broker, commercial
weights or plans, RLS, private bulk/export execution.

**Commercial operation:** still disabled. `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

Every claim below was checked against the effective repository (branch
`develop`, HEAD `7226a1d` plus the working tree), not copied from an earlier
report.

---

## 1. SI-07 / C-14 reproduced

The pre-2.7D tenant selection was:

```sql
row_number() OVER (PARTITION BY oe.tenant_id ORDER BY oe.created_at, oe.id) AS tenant_rank
...
ORDER BY tenant_rank, tenant_id, id
LIMIT :batch
```

| Property | Before 2.7D |
| --- | --- |
| Fairness within one batch | Yes: one intent per tenant before a tenant's second |
| Fairness between batches | **No**: every batch restarted from the same ordering |
| Fairness between workers | **No**: each worker ran its own independent batch |
| Global no-starvation | **No** |
| Per-tenant in-flight concurrency | **Unbounded** up to batch size × workers |
| Inbox / realtime relay fairness | None |

The large/small tenant case: a tenant with thousands of pending intents kept
its one slot in every round while a tenant with one intent waited behind the
same round boundaries, and the big tenant could occupy every worker's provider
time through unbounded in-flight work. `SI-07` is the finding; `C-14` is the
campaign-level id.

## 2. Selector inventory (effective code)

| File | Function | Order | Eligibility | Claim | Shared state | Tenant dimension | Concurrency | Starvation risk |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `services/events/outbox-processor.service.ts` | `claimDbBatch` (historical) | `created_at` | tenant NULL, pending / retryable failed / stale sending | `UPDATE ... FROM eligible` | `outbox_events` lease | None (historical partition) | Batch 20 | Bounded by FIFO and lease recovery; no tenant dimension |
| `services/events/outbox-processor.service.ts` | `findTenantBatch` → `selectFairTenantWork` | durable cursor, then per-tenant age | tenant-owned, eligible status, not deferred | `processEventById` conditional claim | `tenant_work_scheduler` + `outbox_events` | Yes | Batch 20, tenant/line/global semaphore | **Addressed in 2.7D** |
| `services/events/inbox-processor.service.ts` | `claimDbBatch` | `created_at` | pending not parked / retryable failed / stale processing | `FOR UPDATE SKIP LOCKED` + status update | `inbox_events` | No (owner on row) | Batch 10 | FIFO + parking backoff; no tenant fairness |
| `services/realtime/realtime-outbox-relay.service.ts` | `claimBatch` | `created_at` | pending/failed due, stale publishing | `UPDATE ... FROM eligible` | `realtime_outbox_events` | No | Batch | FIFO; fan-out path, not provider work |
| `services/campaigns/campaign-worker.service.ts` | global poll | campaign order | historical campaigns | per-campaign claim | `campaign_recipients` | Historical only | Batch 10 | Historical consumer, outside private fairness |
| Cloud Tasks | dispatch | queue order | task payload id | re-read durable row | Cloud Tasks queue | None | Queue-defined | External queue limits are not a tenant quota |
| `BatchWindowClaim` | batch claim | generation | ready window | token + lease | `batch_window_claims` | No | One batch per phone | Predecessor ordering; unrelated to outbound fairness |

Distinction made explicit:

- **Within a batch:** first round one per tenant, second round second, etc.
- **Between batches:** durable `last_served_at` rotates the starting tenant.
- **Between workers:** a PostgreSQL advisory try-lock per tenant means two
  workers never select the same tenant at the same time; a skipped tenant keeps
  its older cursor.
- **Over time:** a tenant that cannot run keeps its cursor and is never pushed
  behind a tenant that ran.

## 3. Formal fairness definition

For a set of tenants `T` that have **eligible** work during a run of rounds
`R`, let `n(t, R)` be the number of intents selected for tenant `t`.

Guarantee demonstrated:

1. **Eligible-work participation.** If `t` has at least one eligible intent and
   is not deferred or locked out for the whole round, `n(t, R) ≥ 1` per round.
2. **Equal-share rotation.** For tenants with at least one intent per round,
   `max_t n(t,R) - min_t n(t,R) ≤ 1` per round, and the starting tenant rotates
   by least-recently-served.
3. **No starvation under asymmetric load (tested).** A small tenant that
   produces continuously is selected in every round while a large tenant has
   a backlog (12/12 rounds in `fair-work-selection.postgres.test.ts`).
4. **Redistribution of spare capacity.** A deferred or capped tenant is
   skipped; its share goes to other eligible tenants. It returns when the
   bounded backoff expires.

Not promised: absolute fairness, a maximum latency for every tenant, or
weighted shares. In-flight share is additionally capped by the distributed
semaphore (§4), but the selector and the semaphore are independent mechanisms:
selection fairness does not rely on a worker-local counter.

The fairness is over **eligible** work, not every pending row: `failed` with a
future `next_retry_at`, a fresh `sending` lease, a deferred tenant, a tenant
without work, a suspended/rate-limited tenant's parked work are not eligible
and do not claim a turn.

## 4. Algorithm comparison and decision

| Option | Shared state | Fairness between batches | Fairness between workers | Cost | Verdict |
| --- | --- | --- | --- | --- | --- |
| Global FIFO | None | No (large tenant dominates) | No | Lowest | Rejected |
| Round robin (in-memory) | None | No | No | Low | Rejected: per process |
| Weighted round robin | Weights | Yes if persisted | Yes if locked | Medium | Rejected: no commercial weights approved |
| Deficit round robin | Persisted deficit | Yes | Yes with locks | Medium-high | Not needed: no weighted class and no demonstrated need |
| SQL partition only (current) | None | No | No | Low | Rejected (SI-07) |
| **Durable cursor + tenant try-lock + semaphore** | `tenant_work_scheduler` + `concurrency_*` | **Yes** | **Yes** | Low-medium | **Chosen** |

Why the minimal choice is sufficient: there are no approved weights, no
commercial priority and no requirement to distribute by subscription. A
persisted least-recently-served cursor gives equal shares and rotation; a
transaction-scoped advisory try-lock removes the worker race without blocking;
and a distributed semaphore bounds in-flight work per tenant and line. Full DRR
would add deficit bookkeeping without a demonstrated guarantee it improves.

## 5. Shared state, persistence and cost

`tenant_work_scheduler` (migration `00000000000085_fairness_concurrency_and_backpressure`):

```sql
tenant_id UUID PRIMARY KEY,
last_served_at TIMESTAMPTZ,
deferred_until TIMESTAMPTZ,
last_defer_reason VARCHAR(100),
created_at, updated_at TIMESTAMPTZ
```

- It is a **cursor**, not a ledger. Losing it only changes the starting order;
  no work is lost because `outbox_events` remains the source of truth.
- `markServed` staggers timestamps by service position (1 ms) so rotation never
  depends on UUID tie-breaking.
- `deferTenant` uses `GREATEST` so two workers cannot shorten each other's
  backoff, bounded to 300 s.

Cost per batch: one selection statement plus one cursor upsert. The per-tenant
window is supported by `outbox_events_tenant_id_created_at_idx`. The selection
sorts only eligible rows per tenant, not the whole table.

Lock order: tenant advisory locks are acquired in cursor order inside one
statement; they are transaction-scoped and released at commit. There is no lock
held during a provider call.

Restart: the cursor and deferrals are durable. A restarted worker resumes from
the persisted order; a stale `deferred_until` expires on its own. No
reinitialization step exists.

## 6. Fairness between messaging and campaigns

Both classes are ordinary tenant outbox intents and share:
`outbox_events` → durable cursor → token bucket (line + tenant) → semaphore
(global + tenant + line) → guard/revalidation → provider.

- The selector does not privilege either class: within a tenant it serves by
  age, one per round. The semaphore and the shared token bucket bound the
  campaign's total in-flight share, so an extensive campaign cannot occupy
  every worker slot indefinitely.
- No strict class priority is introduced; that would starve campaigns instead.
- A functional difference already exists and is preserved: campaign intents
  require `CampaignExecutionGuard`; individual messaging does not.
- Neither class can widen authorization: both re-read the persisted owner,
  actor, line, tenant and capabilities, and campaigns additionally revalidate
  execution/recipient/consent.

The tested evidence is the shared-budget end-to-end test in
`campaign-execution.postgres.test.ts`: one line/tenant budget exhausted by a
campaign intent also denies an individual intent on the same line, with no
provider call, no retry consumption and no uncertain result; both recover once
the budget refills.

## 7. Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `OUTBOUND_CONCURRENCY_GLOBAL` | 50 | Global in-flight slots |
| `OUTBOUND_CONCURRENCY_TENANT` | 10 | In-flight slots per tenant |
| `OUTBOUND_CONCURRENCY_LINE` | 5 | In-flight slots per line |
| `OUTBOUND_CONCURRENCY_LEASE_SECONDS` | 300 | Lease TTL (must exceed provider timeout) |

These are internal technical limits; they are not Meta limits and are not tied
to a subscription plan. The token-bucket values remain those of 2.7C.

## 8. Tests and experiments

| Evidence | Result | Guarantee |
| --- | --- | --- |
| `__tests__/postgres/fair-work-selection.postgres.test.ts` | 9/9 | Equal batch share, rotation, ineligible exclusion, retry/lease eligibility, deferred skip/restore, no starvation under continuous production, advisory lock skip, `maxTenants` rotation |
| `__tests__/postgres/distributed-concurrency.multiprocess.postgres.test.ts` | 3/3 | 4 real Node processes: balanced admission; no tenant absent; no tenant above 50% |
| `campaign-execution.postgres.test.ts` (2.7D block) | 1/1 | Campaign and individual messaging share line/tenant budget end-to-end |

Multiprocess fairness experiment (4 processes × 15 rounds, batch 3, 3 tenants
with 40 intents each; 16 vCPU / 13650 MiB, Linux 7.2.15):

| Metric | Value |
| --- | --- |
| Selections | 57–69 across runs (69 first, 57 in the final run) |
| Per tenant | equal in every run (23/23/23 and 19/19/19) |
| Minimum share | 0.333 |
| Rounds below batch size | 37–41 (expected: try-lock contention, never blocking) |
| p50 / p95 / p99 selection | 2.2–2.3 ms / 50–53 ms / 59–67 ms |

Predeclared success criterion: every tenant > 0, share in [0.2, 0.5] and at
least half a selection per round (liveness under try-lock contention).
Observed: exactly equal shares in every run. This demonstrates absence of
starvation **in this scenario**, not a universal guarantee. Total selections
vary with contention; no tenant was ever absent.

## 9. Guarantees, limitations and 2.7E dependencies

Guaranteed (within the tested scope):

- Eligible tenants rotate across batches and workers; a tenant that cannot run
  does not lose its turn.
- Selection never widens ownership or authorization.
- A deferred/capped tenant does not block others.

Not guaranteed:

- Inbox and realtime relay tenant fairness (unchanged).
- Historical campaign consumers (global poller).
- A hard maximum wait for a tenant that is continuously rate-limited.
- Fairness under a failed PostgreSQL: there is no selection at all (fail
  closed), never a local fallback.

2.7E dependencies: an authorization-invalidation bus would let a parked or
deferred tenant resume immediately instead of waiting for its bounded backoff
or periodic revalidation.

## Phase 2.7H update

- **Bulk claim shares the cursor.** `ConversationBulkRepository.claimTenantItems`
  now orders candidates by `tenant_work_scheduler.last_served_at` (least
  recently served first) and marks the served tenants in the same statement.
  Before: 150/150 claims went to the largest backlog; after: 50/50/50 with first
  service in rounds 1/2/3 (`bulk-fairness.postgres.test.ts`). No parallel
  scheduler and no new table.
- **Class fairness (individual vs campaign vs bulk).** No strict class priority
  is introduced. The outbox selector serves one intent per tenant per round by
  age, so a large campaign backlog can delay newer individual messages of the
  same tenant, but it cannot starve another tenant. The shared token bucket and
  semaphore bound in-flight provider work across classes. Cross-class evidence
  is the shared-budget end-to-end test; no sustained mixed-load experiment was
  executed (see `INFRASTRUCTURE_LOAD_TEST_REPORT.md` §2, scenario C).
- **Evidence of rotation under 4 processes:** 10 repetitions, 39–69 selections,
  minimum tenant share 0.315–0.333, p95 40.94–49.92 ms.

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

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.

<!-- phase-2.8d.5.1 -->
## Phase 2.8D.5.1 update — cursor partitioned by work class

SEC-WF-01 is corrected. `tenant_work_scheduler` is now keyed by
`(tenant_id, work_class)` with the closed catalogue `outbox | bulk | workflow |
ai` (migration 97). Each consumer (`selectFairTenantWork`, outbox deferral,
`ConversationBulkRepository.claimTenantItems`, `WorkflowExecutionRepository.claimNext`,
`AiExecutionDispatchRepository.claimNext`) reads and advances only its own class
row.

- The shared-cursor skew is gone: the mixed outbox/bulk run now matches the
  independent run exactly (outbox 6/7/7, bulk 4/3/3) and all four predeclared
  criteria hold.
- A deferral is class-scoped. A tenant limited in messaging remains eligible for
  bulk, workflow and AI.
- Existing cursor rows become `outbox`. The cursor is not a work ledger, so no
  accepted work is lost; other classes simply start with an empty cursor.
- The advisory lock remains tenant-scoped: it serializes outbox selectors and is
  not the source of the bias. Bulk/workflow/AI use row-level `SKIP LOCKED` and
  attempt tokens.
- No budget or capacity is multiplied: global/tenant/line/destination limits,
  the token bucket and the semaphore are unchanged.
- Suspended tenants are now excluded from outbox and bulk selection too; their
  durable work is preserved for reactivation.
- Mixed-version workers are incompatible: pre-97 `ON CONFLICT (tenant_id)`
  fails closed after the key change. A coordinated consumer upgrade is required.

Design and full evidence: `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`. A finite
experiment still does not prove universal absence of starvation.

## Phase 2.8F.2 update

E6-F04 is fixed: quotation claims are ordered by the durable tenant cursor in
the new `quotation` class, not by global `created_at`. Per-tenant in-flight work
is bounded from the authoritative request rows. See
`QUOTATION_FAIRNESS_AND_BACKPRESSURE.md` for the legacy-query reproduction and
the 8 real-PostgreSQL tests.
