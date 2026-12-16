# Cross-Workload Fairness Partition (Phase 2.8D.5.1)

**Defect closed:** SEC-WF-01 / ADV-04. A single durable cursor row per tenant
was advanced by every work class, so a service by one class moved that tenant to
the back of every other class.

**Scope:** scheduling identity only. No commercial priority, no new scheduler,
no new broker, no new dependency, no change to sending capacity.

## 1. Reproduced defect (before the change)

Real PostgreSQL, two real consumers and the real cursor
(`work-class-fairness.postgres.test.ts`, historical run):

| Run | outbox A/B/C | bulk A/B/C |
| --- | --- | --- |
| Independent cursors | 7 / 6 / 7 | 4 / 3 / 3 |
| Shared cursor | 5 / 5 / **10** | 5 / 5 / **0** |

Predeclared criteria 2 (share bounds) and 4 (shared ≈ independent) failed. The
system settled into a stable two-cycle: outbox served {A, C} while bulk served
{B}. The tenant with 0 bulk services was still served by outbox, so there was no
aggregate starvation, but a class could be deferred indefinitely for a tenant.
The test asserted the defect during 2.8D.5; it now asserts the correction.

## 2. Effective consumers and classes

The catalogue was recovered from the code, not assumed. `markServed` /
`deferTenant` / raw cursor writes had exactly these callers:

| Consumer | Code | Class | Shares with |
| --- | --- | --- | --- |
| Outbox fair selector | `selectFairTenantWork` → `markServed` | `outbox` | individual messaging + campaigns |
| Outbox deferral | `OutboxProcessorService.deferTenantFor{RateLimit,Capacity}` | `outbox` | same |
| Bulk claim | `ConversationBulkRepository.claimTenantItems` (raw upsert) | `bulk` | none |
| Workflow claim | `WorkflowExecutionRepository.claimNext` → `markServed` | `workflow` | none |
| AI dispatch | `AiExecutionDispatchRepository.claimNext` → `markServed` | `ai` | none |

Campaigns are deliberately **not** a separate class: they are ordinary tenant
outbox intents and share the selector, the token bucket, the semaphore and the
campaign guard with individual messaging. Splitting them would change their
common budget contract, which this checkpoint must preserve.

## 3. Decision: composite identity, closed catalogue

`tenant_work_scheduler` is now keyed by `(tenant_id, work_class)`.

- The catalogue is `outbox | bulk | workflow | ai`
  (`backend/src/services/concurrency/work-class.ts`) and is enforced by a
  database CHECK constraint. It is not read from a payload, header or tenant
  input.
- Each consumer joins and upserts **its own** class row.
- `deferTenant` is class-scoped: a rate-limit/capacity deferral in messaging no
  longer pauses workflows or AI for that tenant.
- Existing rows became `outbox`, the class that historically owned the shared
  cursor.
- No work is stored in the cursor. Accepted work remains in `outbox_events`,
  `conversation_bulk_items`, `workflow_step_executions` and `ai_runs`, so a
  reordered or missing cursor can only change the starting order.

## 4. Concurrency and limits

- **Advisory lock:** kept keyed by tenant only (`tenant-schedule:<tenant>`). It
  serializes outbox selectors for the same tenant; it is not cursor ownership
  across classes. Bulk, workflow and AI claims already use row-level
  `FOR UPDATE SKIP LOCKED` plus attempt tokens and never took this lock, so
  partitioning it would not add exclusion and would weaken the documented
  outbox guarantee.
- **Duplicate selection:** each class has its own claim path and its own fence
  (`FOR UPDATE OF ... SKIP LOCKED`, attempt token, conditional update).
- **Suspended tenant:** excluded from every selection, including outbox and bulk
  (workflow and AI already filtered `tenants.status = 'active'`). Its durable
  work stays and resumes when the tenant is reactivated.
- **Deferred tenant:** the deferral is recoverable (bounded backoff, `GREATEST`,
  expires by itself) and only affects the class that deferred it.
- **Budgets are not multiplied:** the cursor is not a budget. Global, tenant,
  line and destination limits, the token bucket and the semaphore are unchanged
  and still arbitrate every send across classes.

## 5. Migration 97

`00000000000097_work_class_fairness_partition`:

1. `ADD COLUMN work_class VARCHAR(32) NOT NULL DEFAULT 'outbox'` (existing rows
   are preserved as the outbox cursor; no backfill script).
2. Replace the primary key `(tenant_id)` with `(tenant_id, work_class)`.
3. Add the closed-catalogue CHECK constraint.
4. Replace the two superseded single-column indexes with
   `(work_class, last_served_at)` and `(work_class, deferred_until)`.

**Consumer compatibility:** this is a coordinated-upgrade migration. Pre-97
workers use `ON CONFLICT (tenant_id)` and join the cursor by tenant alone. After
97 the old conflict target has no matching unique constraint and fails closed;
the old join would see several class rows. Drain old outbox/bulk/workflow/AI
consumers before deploying the partitioned code. This is documented in the
migration header and asserted by `work-class-fairness-upgrade.postgres.test.ts`
(real 96 → 97 upgrade: row preserved, second class insertable, arbitrary class
rejected, old conflict target rejected, indexes replaced).

## 6. Evidence after the change

`work-class-fairness.postgres.test.ts` (real PostgreSQL, real consumers):

- Mixed run per class equals the independent run exactly:
  outbox 6/7/7 and bulk 4/3/3 in both. Criteria 1, 2, 3 and 4 hold.
- Direct partition isolation: marking outbox/workflow/bulk/AI creates separate
  rows and never moves another class's timestamp.
- A deferral in outbox does not defer bulk.
- A suspended tenant is excluded and restored.
- A restarted scheduler reads the durable cursor and serves the least recently
  served tenant first.
- An asymmetric backlog (180 vs 5 vs 5) still serves every tenant with the
  large tenant at ≤50% and each small tenant ≥20%.

`fair-work-selection`, `bulk-fairness`, `workflow-execution`,
`workflow-claim.multiprocess`, `ai-durable-dispatch`, `campaign-execution` and
`fairness-upgrade` remain green (93 tests in the targeted run before the final
full regression).

## 7. What is and is not guaranteed

Guaranteed in the tested scope:

- Rotation is independent per class and survives restarts.
- A class cannot move a tenant in another class's queue.
- No new capacity or authority is created by the partition.
- A finite experiment shows no starvation in these scenarios.

Not guaranteed:

- A universal absence of starvation or a maximum latency bound.
- Production-scale contention percentiles.
- Any commercial priority between classes.
- That a declared worker flag proves deployed infrastructure.

## Phase 2.8F.2 update

A sixth class, `quotation`, now uses the same `(tenant_id, work_class)` cursor.
Migration 103 extends the closed CHECK; no bucket or semaphore is added. The
real-PostgreSQL suite shows that serving a tenant in `quotation` leaves the
`outbox` cursor unchanged, reproduces the old global FIFO, and balances claims
with asymmetric backlogs. A finite experiment still does not prove universal
absence of starvation.
