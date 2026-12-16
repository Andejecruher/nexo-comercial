# Workflow Cross-Workload Fairness Report (Phase 2.8D.5C)

**Scope:** interference between work classes that share the durable tenant
cursor `tenant_work_scheduler`: individual outbox messaging, campaigns, bulk,
workflow steps and AI dispatch.

**Environment:** disposable PostgreSQL 16 (Docker), Node on the host, fake
providers and synthetic tenants. Local experiment only; **not** a production
SLA and not a formal proof of absence of starvation.

## 1. The cursor under test

`TenantWorkScheduler` persists one row per tenant:

```sql
tenant_id UUID PRIMARY KEY, last_served_at TIMESTAMPTZ,
deferred_until TIMESTAMPTZ, last_defer_reason VARCHAR(100)
```

Every consumer advances the **same** `last_served_at`:

| Consumer | Code | Class |
| --- | --- | --- |
| Outbox selector | `selectFairTenantWork` → `markServed` | individual + campaigns |
| Workflow claim | `WorkflowExecutionRepository.claimNext` → `markServed` | workflows |
| AI dispatch | `AiExecutionDispatchRepository.claimNext` → `markServed` | AI worker |
| Bulk claim | `ConversationBulkRepository.claimTenantItems` (raw SQL upsert) | bulk |

There is no per-class partition: a service by one class moves that tenant to
the back for every other class.

## 2. Predeclared criteria

Written before running the mixed experiment
(`work-class-fairness.postgres.test.ts`): 3 tenants, 10 rounds, batch 2,
outbox selector and bulk claim alternating order.

1. Every tenant is served by both classes under a shared cursor.
2. No tenant holds <20% or >50% of either class's services.
3. The longest gap without service for any tenant is ≤4 rounds.
4. Sharing the cursor changes each class count by ≤1 versus independent
   cursors.

## 3. Results

### 3.1 Tenant-level fairness (existing suites, this run)

| Experiment | Result |
| --- | --- |
| `fair-work-selection.postgres` | 9/9 passed (equal batch share, rotation, deferred skip/restore, 12/12 rounds without starvation under continuous production, advisory-lock skip, `maxTenants`) |
| `bulk-fairness.postgres` | 150 claims across 30 rounds: **50/50/50**; first service in rounds 1/2/3; shares 0.333 each |
| `workflow-execution.postgres` | `serves two tenants in round-robin order (fairness cursor shared)` passed |
| `workflow-claim.multiprocess` | `serves asymmetric tenant demand across two draining processes` passed |

### 3.2 Cross-class experiment (new, this run)

Independent cursors (each class alone, cursor reset between runs):

| Class | Tenant A | Tenant B | Tenant C |
| --- | --- | --- | --- |
| outbox | 7 | 6 | 7 |
| bulk | 4 | 3 | 3 |

Shared cursor (both classes, alternating who runs first):

| Class | Tenant A | Tenant B | Tenant C |
| --- | --- | --- | --- |
| outbox | 5 | 5 | **10** |
| bulk | 5 | 5 | **0** |

A second run inside the full PostgreSQL regression reproduced the same
structure with a different tenant: outbox 5/10/5 and bulk 5/0/5. The skew is
therefore structural (tie/cursor feedback), not tied to a tenant id.

Per-round trace (first run): after round 2 the system settled into a two-cycle:
outbox always served {A, C}, bulk always served {B}; one class served one tenant
while the other class served the remaining ones.

**Criteria outcome:** 1 and 3 held; **2 and 4 failed**. Criteria were not
rewritten after the run; the test now asserts the confirmed defect so a future
fix must invert it.

## 4. Interference analysis

Observed effect: with a shared cursor, two classes can settle into **disjoint
tenant subsets**. Every tenant is still served every round *in aggregate*, so
there is no aggregate starvation, but a tenant's backlog in one class can be
deferred indefinitely while the other class keeps serving it. Under continuous
production this is a head-of-line delay for a class, not data loss and not an
unauthorized effect.

Root cause: `markServed` is a single scalar per tenant. Class X marks a tenant
"just served", so class Y sees it as the least urgent; class Y then marks the
others, restoring the same order. The cycle is stable, not random.

No strict commercial priority exists, so the report does not claim one class is
more important. Campaigns and individual messaging in fact share the outbox
class; bulk, workflow and AI are separate claim paths.

## 5. Correction options

| Option | Change | Cost / risk | Verdict |
| --- | --- | --- | --- |
| **Partition the cursor per class** | `tenant_work_scheduler (tenant_id, work_class)` composite PK; each consumer joins and upserts its own class row; migration 97 | Migration + 4 consumers + many tests that address the cursor by `tenant_id`; broad blast radius | **Recommended, not implemented here** |
| Round-robin inside the bulk batch | Claim at most one item per tenant per statement | Removes within-batch skew but not the cross-class cursor cycle | Insufficient alone |
| In-memory per-class cursor | No persistence | Loses rotation across workers/restarts | Rejected |
| Weighted priorities | Commercial weights | No approved priority; would starve others | Rejected |
| A second scheduler | New component | Duplicates coordination authority | Rejected |

Why the partition was not applied in this acceptance: it requires a new
migration and changes to every consumer and to tests that address
`tenant_work_scheduler` by `tenant_id`. It is a fairness improvement, not a
confirmed **physical** defect, and the phase constraints forbid a new migration
unless a confirmed physical defect requires one. The measured interference is
documented as an explicit pre-rollout condition (`RB-LIMITS` family) instead of
being silently shipped.

Design sketch if approved: add `work_class VARCHAR(32) NOT NULL DEFAULT
'outbox'`, replace the PK with `(tenant_id, work_class)`, keep a single row per
tenant for deferred backoff or replicate it per class, and make each claim
statement filter `work_class = '<its class>'`. Upgrade must preserve existing
cursor rows as `outbox` (the class that historically owned the cursor).

## 6. What is not measured

- Workflow and AI claim paths were not instantiated in the mixed experiment;
  their cursor use is established by code inspection and by their own suites.
- Selection latency percentiles per class, slot occupancy, PostgreSQL
  contention and deferral rates under sustained mixed load.
- Campaigns as a distinct class (they share the outbox path).
- Any production capacity claim (`RB-CAPACITY`).

A finite experiment demonstrates absence of starvation **in this scenario**; it
does not prove it universally.

<!-- phase-2.8d.5.1 -->
## 7. Phase 2.8D.5.1 correction (SEC-WF-01 closed)

The recommended cursor partition was implemented in the 2.8D.5.1 corrective
checkpoint (migration 97). The historical measurements above are kept unchanged
as the reproduction record; they are no longer the current behavior.

- Identity: `(tenant_id, work_class)` with the closed catalogue
  `outbox | bulk | workflow | ai`.
- Consumers adapted: outbox selector and deferral, bulk claim, workflow claim,
  AI dispatch.
- After the change, the same mixed experiment gives **identical per-class
  counts** to the independent run: outbox 6/7/7 and bulk 4/3/3. Predeclared
  criteria 1–4 all hold. A deferral in one class no longer defers another.
- The advisory lock stays tenant-scoped; it only serializes outbox selectors and
  was never the source of the cursor bias.
- Capacity is not multiplied: the cursor is not a budget, and the shared token
  bucket/semaphore still arbitrate sends across classes.
- Mixed-version workers are **not** compatible: the old `ON CONFLICT
  (tenant_id)` fails closed after 97. A coordinated consumer upgrade is
  required.

Full design and evidence: `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`. Verdict:
SEC-WF-01 corrected and regression-tested; a finite experiment still does not
prove universal absence of starvation.

