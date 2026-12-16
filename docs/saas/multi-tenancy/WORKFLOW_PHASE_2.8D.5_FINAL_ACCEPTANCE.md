# Workflow Phase 2.8D.5 Final Acceptance

**Phase:** 2.8D.5A–F (validation gate, adversarial and physical security,
fairness/backpressure/invalidation, recovery/uncertain/events, operational
readiness and independent-style review, integral regression).

**Scope closed:** the bounded PostgreSQL workflow engine built in 2.8D.0–2.8D.4.
Phase 2.8E was **not** started. No commercial feature, tenant, bot, trigger,
external tool, messaging capability or private AI provider was enabled.

## 1. Git state

| | Initial | Final |
| --- | --- | --- |
| Branch | `develop` | `develop` |
| HEAD | `d8bc1b2` | `d8bc1b2` (no commit) |
| Modified | `.atl/.skill-registry.cache.json`, `.atl/skill-registry.md`, `frontend/tsconfig.tsbuildinfo`, `skills-lock.json` | same four plus the Phase 2.8D.5 documentation and one new test file |
| Untracked | `.agents/skills/{animate, animate-expo, animation-performance, animation-vocabulary, apple-design, emil-design-eng, mobile-native, stack-diagram}/`, `docker_nuke.sh` | same |

No commit, push, merge, reset, rebase or deployment was performed.
`docker_nuke.sh` was not modified.

## 2. Effective inventory

| Item | Value |
| --- | --- |
| Prisma models / enums | 82 / 54 |
| Migration directories | 97 (last: `00000000000096_workflow_waits_and_event_resume`) |
| Migration entries in the folder | 98 (97 directories + `migration_lock.toml`) |
| New migrations in this phase | **None** (no confirmed physical defect required one) |

Inventory recovered from `backend/prisma/schema.prisma` and
`backend/prisma/migrations`, not copied from the phase brief.

## 3. Validation gate

Run against a disposable PostgreSQL 16 database created by the official runner
(`postgres-global-setup.js`), with fake providers and synthetic tenants.

| Group | Suites | Tests | Result |
| --- | --- | --- | --- |
| Workflow configuration (+ upgrade), concurrency, execution (+ upgrade), claim multiprocess, AI durable dispatch, AI domain effects | 8 | 96 | passed |
| Workflow waits (+ upgrade 95 → 96) | 2 | 38 | passed |
| Authorization invalidation (3 suites), fair work selection, bulk fairness | 5 | 26 | passed |
| Cross-workload fairness experiment (new) | 1 | 1 | passed (encodes the confirmed skew) |
| Workflow unit (graph validator, DAG runtime, step executors) | 3 | 59 | passed |
| **Total targeted** | **19** | **220** | **0 failed** |

No harness assertion was changed. No harness correction was needed in this run.
All workflow-facing gates are default-off and every migration grants nothing:
the upgrade suites assert catalogue-only permissions, no role/membership/Owner
grant and no enabled capability.

## 4. Execution surfaces

Inventory in `WORKFLOW_FINAL_SECURITY_REVIEW.md` §1. In summary: 7 workflow
execution HTTP routes, 9 workflow configuration routes, 4 AI execution routes,
the tenant AI configuration routes, the internal workflow runner and AI worker,
the repositories (including raw-SQL claims and guards) and the fairness/bulk
claims. No alternative write path outside these services and their repositories
was found. Direct Prisma writes exist only inside repositories, backed by
database guard triggers.

## 5. Transversal authority

All twelve properties audited in the security review hold in the tested scope:
configuration/publication do not grant execution; start does not grant resource
access; infrastructure, event id and correlation key do not grant authority;
resume keeps the original principal; retry and recovery do not widen authority;
AI children do not widen the parent; tool results grant nothing; an Owner
without the operational permission stays blocked. Authorization is re-read
before each effect and before confirmation, and invalidation delay cannot create
a new effect because the authoritative check is synchronous.

## 6. Physical integrity (migrations 89–96)

Verified with raw SQL in the migration suites, not only through Prisma:
tenant ownership with composite FKs, version binding and pinned digest,
immutability guards (definition, version, execution identity, step identity and
terminal checkpoint, attempt evidence, wait identity/terminal state, event
consumption), deferred wait-consumption/checkpoint constraint triggers,
non-decreasing counters, terminal states that cannot be revived, and evidence
that cannot be deleted. Attempted manipulations (owner change, version change,
published-version mutation, actor change, request-hash change, attempt
substitution, terminal reactivation, incompatible receipt, consumed-event
mutation, consumed-wait revival, uncertain reactivation, cross-tenant relations)
were rejected by constraints/triggers in the executed suites.

## 7. Confirmed findings

| ID | Severity | Finding | State |
| --- | --- | --- | --- |
| SEC-WF-01 / ADV-04 | Medium | A single shared tenant cursor lets work classes settle into disjoint tenant subsets: one class can be deferred indefinitely for a tenant while another class serves it. No data loss, no unauthorized effect. Measured deterministically twice with different tenants. | Open, documented; cursor partition recommended |
| SEC-WF-02 | Low | No process entrypoint starts the workflow runner or AI worker; `WORKFLOW_EXECUTION_WORKER_ENABLED` is only a declaration. | Open, fail-closed |
| SEC-WF-03 | Medium | Authorization invalidation is bounded convergence, not instant revocation. | Open (`RB-INV`) |
| SEC-WF-04 | Medium | No retention/legal policy covers workflow/AI evidence. | Open (`D-RET`) |
| SEC-WF-05 | Medium | No administrative reconciliation for uncertain effects. | Open (`D-REC`) |
| SEC-WF-06 | Low | The event catalogue has one enabled (manual) event; the inbound producer is blocked. | Contained |
| SEC-WF-07 | Low | Adversarial test gaps ADV-01..03 (prototype pollution, env access, foreign ticket). | Open |

## 8. Discarded findings

SQL injection in raw queries (tagged parameters only), cross-tenant UUID probing
(tenant predicate + opaque 404), DTO leakage of tokens/prompts/leases
(allowlisted projections with exact-key tests), terminal execution revival
(guard trigger), duplicate effects after crash (receipt adoption), and event
reuse (unique consumed-wait index + update guard). Details in the security
review.

## 9. Adversarial matrix

`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`: 32 hostile scenarios, **24 DIRECT, 8
PARTIAL, 0 NONE**. PARTIAL rows are evidence gaps, not confirmed
vulnerabilities. The success criterion (absence of unauthorized effects) held in
every executed scenario; no textual model refusal was used as evidence.

## 10. Data security

DTO projections are allowlists: wait DTO (no correlation key, schema, payload,
resource id or resuming actor), execution DTO (no input, request hash,
idempotency key, attempt token, lease or worker id), AI DTOs (bounded summary, no
prompt/reasoning/token/credential). Synthetic sentinels are used by the DTO
tests. Surfaces that necessarily retain sensitive data (execution input, wait and
event payloads, AI prompts/results, attempt tokens in the database) are
documented and not exposed. No universal redaction guarantee is claimed.

## 11. Cross-workload fairness

`WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`. Measured this run:

- Bulk: 150 claims, exactly **50/50/50**, first service in rounds 1/2/3.
- Fair work selection: 9/9 tests (rotation, deferral, 12/12 rounds without
  starvation under continuous production).
- Mixed outbox/bulk on the shared cursor: aggregate service every round, but
  class skew (run 1: outbox 5/5/10 vs bulk 5/5/0; full-suite run: outbox 5/10/5
  vs bulk 5/0/5). Predeclared criteria 2 and 4 failed; they were not rewritten.
- Workflow and AI claim paths were not instantiated in the mixed experiment;
  their cursor use is established by code inspection and their own suites.

Not measured: per-class latency percentiles, slot occupancy, PostgreSQL
contention under sustained mixed load, campaigns as a distinct class. No formal
proof of absence of starvation and no production SLA are claimed.

## 12. Backpressure

Evidence: `enforces execution backpressure without deleting accepted work`,
`limits concurrent running steps per tenant`, `suspends on a wait, releases the
attempt and keeps no running slot`, bounded AI dispatch and outbox admission
limits, and `keeps the attempt counter across recovery (budget is never reset)`.
Accepted work is not deleted when demand is saturated; a wait holds no worker
slot; a deferred tenant does not block others. Not independently measured:
unlimited-retry absence, busy-loop absence and partial rows for rejected work.
Aggregate AI provider quotas remain 2.8F.

## 13. Invalidation under load

Two independent Node processes, 20 samples this run:
**p50 741 ms, p95 1506 ms, p99 1522 ms, max 1522 ms**. The historical incident
(28834 ms) was not reproduced. This is a local sample, not a production SLA.
The guarantee is separated from the latency objective: a revoked operation is
denied by the authoritative synchronous check even before the invalidation
message arrives (`consumes a lower sequence that commits after a higher one
(holdback)`, `accepts an active session and rejects a revoked one on the next
request`). No timeout was widened and no assertion removed.

## 14. Integral recovery

Combined evidence across the executed suites: deterministic workflow + AI step +
domain tool + durable receipt + transactional event + wait + resume +
finalization, interrupted with real independent Node processes at claim, before
effect, after effect, after receipt, before/after checkpoint, after child AI
completion, before/after wait commit and after event consumption. Asserted: no
duplicated workflow, AiRun, effect, event, checkpoint or successor; identity,
deadline and budget preserved; a stale worker cannot confirm.

## 15. Uncertain state

All paths that can reach `uncertain` were audited (`confirmUncertain`, AI
`attempt_uncertain` adoption, receipt reuse, DAG dependency blocking). It never
returns to `pending`, cannot be resumed by a wait, reactivated by an event,
replayed by a generic retry, declared successful without evidence, or used to
enable successors; identity and receipts are preserved and evidence cannot be
deleted. No administrative reconciliation route was implemented. Provider
uncertainty cannot be resolved by local tests.

## 16. Events and waits

Closed catalogue (2.8D.5): one enabled type (`customer.information_provided`,
manual resume) and one recognized-but-blocked type
(`conversation.message_received`, inbound provider). Producer, schema, tenant
ownership, resource binding, temporal window, early/late/duplicate/incompatible
events, one-event-one-wait, concurrent cancellation/expiration/revocation and
absence of fanout are covered by the wait suite. Resume of an existing execution
is distinguished from autonomous start and from parent-child coordination.
`RB-WF-AUTONOMY` stays blocked.

## 17. Autonomous triggers

No autonomous trigger producer exists. Both `inbound_provider` and automation
principals are denied by default, the inflow event is blocked in the catalogue,
and no workflow can be started by an event or a tool result. No trigger was
added to close `RB-WF-EVENTS` artificially.

## 18. Retention

Workflow and AI evidence (definitions, versions, executions, steps, attempts,
effects, waits, events, AiRuns, AiToolCalls, receipts, audit) is not covered by
any retention service; the transport retention service only handles outbox,
realtime outbox and authorization-invalidation rows (dry-run by default). This
is a safe default: nothing active or uncertain is purged, and legal periods are
not invented. `D-RET` remains open.

## 19. Operational readiness

`WORKFLOW_OPERATIONAL_READINESS.md`: every workflow/AI gate defaults off;
`RETENTION_DRY_RUN` defaults true; no entrypoint starts the workflow or AI
consumer; shutdown, lease recovery, fenced heartbeat and rollback are
documented; no infrastructure is claimed as provisioned. **APPROVED WITH
EXPLICIT CONDITIONS.**

## 20. Security review

`WORKFLOW_FINAL_SECURITY_REVIEW.md`. It is an internal adversarial review by the
implementing agent, **not** an independent professional audit. No external
sign-off exists. Independent assurance: **BLOCKED BY INSUFFICIENT EVIDENCE**.

## 21. Migrations

The last migration remains **96**. No migration was created or modified in this
phase. The fresh chain was applied by the PostgreSQL runner and the 95 → 96
upgrade was re-run (4 passed) preserving execution evidence, receipts, terminal
states and ownership; it creates no grant and enables no capability.

## 22. Specific tests

See §3. Every count is from this run. No number was reused from a previous
phase and no unexecuted test is counted.

## 23. Integral regression (this run)

| Command | Exit | Result |
| --- | --- | --- |
| `prisma validate` | 0 | valid |
| `prisma generate` | 0 | generated |
| Fresh migration chain (PostgreSQL runner global setup) | 0 | applied |
| Upgrade 95 → 96 (`workflow-waits-upgrade`) | 0 | 4 passed |
| Backend `typecheck` | 0 | clean |
| Backend `typecheck:test` | 0 | clean |
| Backend `lint` | 0 | 0 errors, 3 pre-existing warnings (`department.repository.ts`) |
| Backend `build` | 0 | clean |
| Backend unit suite (`npm test`) | 0 | 213 passed suites + 2 skipped; **2147 passed, 3 skipped, 0 failed** |
| PostgreSQL suite (`npm run test:postgres`) | 0 | **77/77 suites; 929 passed, 1 skipped, 0 failed** |
| Frontend suite (`npm test`) | 0 | 111 files; **674 passed** |
| Frontend `typecheck` | 0 | clean |
| Frontend `build` | 0 | clean |

Differences from the reported baseline: PostgreSQL has one more suite and one
more test (the new cross-workload fairness experiment, 929 vs 928). Backend
(2147), frontend (674), lint and builds are identical. No assertion was
weakened; no flaky failure occurred in this run.

## 24. RB-WF status

| Identifier | Status |
| --- | --- |
| RB-WF-ENGINE | Core tested; still a commercial blocker (no deployed consumer, capacity not approved) |
| RB-WF-AI-STEP | Preserved: one AI step per execution (MVP); worker not deployed |
| RB-WF-EVENTS | Partially closed: waits, correlation, resume, expiry, cancellation tested; one enabled event; no autonomous producer |
| RB-WF-AUTONOMY | **Blocked** |

## 25. Residual risks

1. Cross-class cursor skew (measured, not fixed).
2. No deployed workflow/AI consumer.
3. Invalidation is convergent, not instant.
4. No retention/legal periods.
5. No uncertain-effect reconciliation.
6. No independent external security review.
7. Event catalogue limited to one enabled type; inbound producer blocked.
8. Adversarial test gaps (8 PARTIAL rows).
9. No production capacity or contention evidence.
10. Workers, IAM identities and Scheduler jobs are not provisioned.

## 26. Documentation

Created: `WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`,
`WORKFLOW_FINAL_SECURITY_REVIEW.md`, `WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`,
`WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`, `WORKFLOW_OPERATIONAL_READINESS.md`,
`WORKFLOW_PHASE_2.8E_HANDOFF.md`. Existing technical matrices were consolidated
by reference with a Phase 2.8D.5 block. OpenAPI was not changed because no
effective HTTP contract changed. CodeGraph was queried for the surfaces; the
index auto-syncs through its watcher. Memory was recorded in Engram.

## 27. Dependencies for 2.8E

See `WORKFLOW_PHASE_2.8E_HANDOFF.md`: autonomous trigger policy, inbound
provider decision, uncertain reconciliation, retention periods, cursor
partition or accepted bound, capacity, independent review, deployed consumers
with separate identities.

## 28. Commercial blockers

`D-REVIEW`, `D-CONSENT`, `D-OPTOUT`, `D-REC`, `D-REC-REVOKED`, `D-RET`,
`D-HIST`, `D-PUBLIC`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY`, `RB-SIGNED-URL`,
`RB-LEGACY`, `RB-INV`, `RB-BOT`, `RB-AI-QUOTA`, `RB-AI-SECRETS`,
`RB-AI-PRODUCER`, `RB-WF-ENGINE`, `RB-WF-AUTONOMY`, `RB-WF-AI-STEP`,
`RB-WF-EVENTS` remain open. Technical acceptance does not lift them.

## 29. Verdicts

- **A. Ownership, integrity and authorization: APPROVED.**
- **B. Adversarial security: APPROVED WITH EXPLICIT CONDITIONS** (8 PARTIAL
  matrix rows and no independent review).
- **C. Fairness, backpressure and invalidation: APPROVED WITH EXPLICIT
  CONDITIONS** (measured class skew; convergence bound instead of instant
  revocation).
- **D. Durable recovery and effect consistency: APPROVED.**
- **E. Events, waits and resume: APPROVED WITH EXPLICIT CONDITIONS** (closed
  catalogue, no autonomous producer).
- **F. Technical acceptance of the workflow engine: APPROVED WITH EXPLICIT
  CONDITIONS.**
- **G. Readiness for Phase 2.8E: APPROVED WITH EXPLICIT CONDITIONS.**
- **H. Commercial authorization: BLOCKED BY INSUFFICIENT EVIDENCE.**

<!-- phase-2.8d.5.1 -->
## Phase 2.8D.5.1 corrective update (supersedes the open items below)

This section is the current state; the earlier sections remain the historical
2.8D.5 record and were not rewritten.

| Item | 2.8D.5 | 2.8D.5.1 |
| --- | --- | --- |
| SEC-WF-01 / ADV-04 cursor skew | Open, documented | **Closed**: `(tenant_id, work_class)` partition, migration 97, regression inverted |
| SEC-WF-02 consumer entrypoint | No entrypoint | **Wired behind default-off gates**; not deployed |
| Adversarial matrix | 24 DIRECT / 8 PARTIAL | **29 DIRECT / 3 PARTIAL** (#9, #11, #18) |
| Last migration | 96 | **97** (`work_class_fairness_partition`) |
| Fairness experiment | Skew asserted | **Skew gone**: outbox 6/7/7 and bulk 4/3/3 equal the independent run |

The partition is a coordinated-upgrade migration: old workers using
`ON CONFLICT (tenant_id)` fail closed after 97. Capacity, authority and
commercial gates are unchanged. Full evidence and verdicts:
`WORKFLOW_PHASE_2.8D.5.1_ACCEPTANCE.md` and
`CROSS_WORKLOAD_FAIRNESS_PARTITION.md`.
