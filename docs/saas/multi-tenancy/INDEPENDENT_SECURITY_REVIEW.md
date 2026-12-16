# Independent security review — Phase 2.4H

Status: **BLOCKED.** No independent reviewer was available in this environment.
This document is a reproducible review package, not a review result. The
implementer's own analysis is not presented as independent.

## Why blocked

The available runtime has no separate security agent/tool, and the prior
attempts in Phase 2 documented in `odd/tasks/multi-tenancy-phase-2.md` failed
before producing a verdict. Claiming a review without a reviewer would violate
the phase rules.

## Review package (hand this to an independent reviewer)

1. **Diff:** `git diff` plus untracked files on `develop` (one local commit ahead
   of `origin/develop`). Include migration 70 and this checkpoint's docs.
2. **Architecture:**
   - `docs/saas/multi-tenancy/ADR-001-tenant-rbac-boundary.md`
   - `docs/saas/multi-tenancy/THREAT_MODEL.md`
   - `docs/saas/multi-tenancy/SECURITY_MATRIX.md`
   - `docs/saas/multi-tenancy/MESSAGING_ISOLATION_PHASE_2.4.md`
   - `docs/saas/multi-tenancy/OUTBOUND_MESSAGING_ISOLATION.md`
   - `docs/saas/multi-tenancy/MEDIA_ISOLATION.md`
   - `docs/saas/multi-tenancy/STORAGE_ISOLATION.md`
   - `docs/saas/multi-tenancy/DELIVERY_STATUS_AND_RECONCILIATION.md`
   - `docs/saas/multi-tenancy/REALTIME_ISOLATION.md`
   - `docs/saas/multi-tenancy/WORKERS_AND_EVENTS.md`
   - `docs/saas/multi-tenancy/TABLE_CLASSIFICATION.md`
3. **Contracts:** `backend/src/repositories/messaging-scope.ts`,
   `tenant-membership.repository.ts`, `backend/src/services/tenants/tenant-context.service.ts`.
4. **Migrations:** `backend/prisma/migrations/00000000000063*` through `...70`.
5. **Tests:** unit and PostgreSQL suites listed in `TESTING.md`.
6. **Known risks / blocked capabilities:** `SECURITY_FINDINGS.md`.

## Reviewer focus (adversarial, not confirmatory)

Onboarding, authentication, memberships, RBAC, TenantContext, CRM, messaging
HTTP, webhooks, inbox, outbox, workers, media, storage, realtime rooms and
`platform:admin`, sessions and revocation, credentials and cache, raw SQL,
PostgreSQL constraints, indirect consumers, historical access.

## Reproduction

Follow `TESTING.md`. Use a disposable PostgreSQL database and fake providers.
Never use production credentials, customer files or real WhatsApp sends.

## Exit criteria

- Independent reviewer signs off, or explicitly lists unresolved findings.
- Critical/High confirmed findings are fixed and their tests re-run.
- The report is attached here with the reviewer's identity/method.

Until then this checkpoint is **implemented but pending security approval**.

## Phase 2.4I package update

Additional scope for an independent reviewer: `TenantCapability` persistence,
catalog and resolver; global-gate precedence; audited `SUPER_ADMIN`
administration; enforcement in TenantContext, tenant messaging HTTP, outbound
worker, media worker and realtime; tenant-scoped attachment download and its
namespace check; frontend workspace transition/store; and the token-fenced
outbox writes.

Reviewer stance: attempt to break the implementation, not confirm it. Prioritize
capability bypass, cross-tenant reads through the new download route, stale
responses in the frontend transition, and outbox write ordering under a lost
lease.

Status: **no independent reviewer available in this checkpoint.** The review was
not performed and is not represented as approved. Commercial enablement stays
disabled.

## Phase 2.3.2 package update (CRM HTTP boundary)

Additional scope for an independent reviewer: `tenant-crm.routes.ts`,
`tenant-crm.controller.ts`, the CRM services' scope injection, `crm-scope.ts`
(including write-implies-read), migrations 72 (CRM permissions) and 73 (tag name
uniqueness), the `crm` capability enforcement, contact-deletion blocking, and
the read-only Neighborhood boundary.

Reviewer stance: attempt to break it. Prioritize cross-tenant reads/writes
through body/query/header manipulation, mixed read/write scope misuse,
cross-tenant tag assignment, department/schedule writes, capability bypass and
legacy-route leakage of tenant-owned rows.

Status: **no independent reviewer available in this checkpoint.** The review
was not performed and is not represented as approved. CRM stays without
commercial authorization and no tenant has the `crm` capability enabled.

## Phase 2.4 residual acceptance package

Additional scope: HMAC rotation/line isolation (`meta-signature-rotation`),
media worker concurrency/integrity/lease recovery, InboxEvent retention and
quota policy, the completed mounted-router inventory, and the real-HTTP
frontend workspace client.

Current evidence is parent-produced (non-independent). The Pub/Sub distributed
suites are blocked by the missing emulator component. Status: **implemented but
pending independent security approval**; no tenant is enabled and
`TENANT_OUTBOUND_MESSAGING_ENABLED` stays `false`.

## Phase 2.5B ticket ownership package

Additional scope for an independent reviewer: migration
`00000000000074_ticket_tenant_ownership`, the ownership/immutability/consistency
triggers, the folio uniqueness change, the legacy ticket containment in
`TicketService`/`TicketRepository`, notification ownership projection, and the
new PostgreSQL suites (`ticket-tenant-integrity`, `ticket-tenant-upgrade`).

Reviewer stance: attempt to break it. Prioritize cross-tenant ticket bridging,
owner clearing/reassignment, assignee membership bypass, active-ticket pointer
cross-links, message/ticket divergence, folio oracle/collision, and legacy paths
that still return owned rows.

Status: **no independent reviewer available in this checkpoint.** The review was
not performed and is not represented as approved. This is a non-independent
technical verification. No ticket capability exists and no tenant is enabled.

## Phase 2.5C ticket scoped repositories package

Additional scope: `ticket-scope.ts`, the scoped `TicketRepository` and
`TicketService`, `forScope`/transaction propagation, consumer construction
sites, cache partitioning, migration 75 (notification/ticket relation), and the
new `ticket-scoped-repository` PostgreSQL suite.

Reviewer stance: attempt to break it. Prioritize scope forgery/tampering,
filter override, cross-tenant UUID/folio access, creation with foreign parents,
message association, active-ticket pointer, concurrency, partial writes,
historical inconsistency and implicit historical fallback.

## Phase 2.5D ticket HTTP authorization package

Additional scope: `tenant-tickets.routes.ts`, `tenant-tickets.controller.ts`,
`ticket-scope.ts` RBAC, `tickets` capability, migration 76, OpenAPI and the
frontend tenant ticket client. Review stance: attempt to break tenant-context
binding, capability/RBAC independence, read-vs-write scope per handler,
body/query mass assignment, opaque 404, foreign parent creation, FSM bypass,
blocked operations, legacy containment and inbound behavior with tickets
disabled.

Status: **no independent reviewer available.** Not performed and not represented
as approved. No tenant is enabled and no tenant has the `tickets` capability.

## Phase 2.5E assignment/transfer package

Additional scope: `TicketService.assignTicket/transferTicket/getAssigneeEligibility`,
the new scoped repository methods (`lockTicketForAssignment`,
`findDepartmentAssignmentTarget`, `findAssigneeAuthorization`,
`updateTicketForAssignment`, `setConversationDepartment`), the assign/transfer
routes and controller handlers, the `assigneeEligibility` projection, OpenAPI
and the frontend client. Review stance: attempt to break assignee eligibility
(foreign tenant, no membership, suspended membership, disabled user, dual
member), department ownership/state/schedule, the current-assignee policy,
unassignment, row-lock and FSM races, partial writes, traceability after
suspension, derived eligibility as authorization, module-boundary leakage and
notification side effects. Also review the disposable-database test gate for
accidental access to a non-local database.

Status: **still no independent reviewer available.** This is a review package,
not a review verdict. No tenant is enabled and no tenant has the `tickets`
capability.

## Phase 2.5F review package (not a verdict)

Scope for a reviewer: migration 77 recipient/read state and its membership
trigger; recipient resolution in `NotificationProjector`; durable assignment,
transfer and status events; the tenant notification feed predicates and opaque
404; ticket vs messaging room separation and capability gating; the combined
get-or-create + attach transaction; and the blocked consumers (bulk worker, AI
tools, handover). Attempt to break recipient/owner/current-assignee agreement,
dual-user context selection, room separation, event duplication and rollback.

Known limitations to challenge: no push-based revocation (60 s window), the
ticket message projection that signs media without messaging permission, and
the absence of distributed Pub/Sub tests in this workspace.

Status: **no independent reviewer available.** No tenant is enabled.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
The review package is updated through 2.5G; no independent reviewer was available, so approval stays blocked.

## Phase 2.6B update

The campaign ownership implementation adds technical evidence (migration 78,
27 two-tenant PostgreSQL tests, 3 upgrade tests, containment tests for legacy
routes, worker, webhook, message projection and media). It does **not**
substitute an independent review.

Independent security review remains **blocked**: no independent reviewer was
available. Commercial authorization remains blocked: campaigns are not in the
capability catalog, no campaign permission exists, no tenant is enabled and
`TENANT_OUTBOUND_MESSAGING_ENABLED` remains `false`.

## Phase 2.6C update

The scoped campaign repository/service boundary adds technical evidence
(`campaign-scope.ts`, `campaign.repository.ts`, the adapted `CampaignService`,
migration 79, 9 unit scope tests and 25 two-tenant PostgreSQL tests). It does
**not** substitute an independent review.

Independent security review remains **blocked** (no independent reviewer was
available). Commercial authorization remains blocked: no campaign capability or
permission exists, no tenant is enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED`
remains `false`.


## Phase 2.6D update — template, WABA and media isolation

Status: technically implemented and verified. No tenant enabled, no campaign
permission seeded, no real send, no Meta production account, no bucket/ACL
change; `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. 2.6E and 2.6F were not
started.

- `TemplateRepositoryScope` is mandatory, branded and runtime-validated; read
  and write are separated and the historical partition is explicit.
- WABA ownership is concurrency-safe through `waba_ownerships` and an upsert
  (migration 80). Same-tenant lines may share a WABA; another tenant, or a
  historical line, cannot.
- `TemplateManagementService` is scoped; a foreign line/template/WABA is never
  a fallback.
- Tenant template media uses private storage with a tenant namespace and signed
  access. `MessageService.sendTemplate` / `uploadTemplateMedia` resolve
  attachments by explicit tenant owner, not uploader or UUID.
- Private campaigns persist without dispatch; campaign media upload for tenants
  remains blocked until 2.6F.

Details and evidence:
[CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md](CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md).


## Phase 2.6E update

Status: implemented and verified technically. No tenant was enabled, no campaign
was executed, no WhatsApp message was sent, no Meta production account was
queried, no bucket or ACL changed and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.
Phase 2.6F and 2.6G were not started.

- `campaigns` and `templates` join the closed capability catalog and are disabled
  by default (migration 81 creates no capability row).
- `tenant.campaigns.read|manage|execute` and `tenant.templates.read|manage` are
  catalogue permissions, never automatic grants. `execute` enables no send path.
- The tenant campaign and template HTTP boundaries enforce JWT → TenantContext →
  capability → RBAC → scoped service → scoped repository.
- Private campaign creation persists without dispatch; private media uses the
  private bucket with signed access; the private template stream is blocked.
- Migration 81 also hardens WABA ownership for lines that predate the ownership
  row. The real upgrade path is covered by PostgreSQL tests.
- 2.6E technical evidence is available; independent security approval remains pending and no tenant is enabled.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

Phase 2.6F was reviewed internally only. Independent review remains unavailable; no claim of independent approval is made.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

2.6G has not received an independent review. Its evidence is technical (fixtures, disposable PostgreSQL, fake provider), not an external security opinion.


## Phase 2.6H update

The accumulated review package now covers Phase 2.1–2.4, 2.5A–G and 2.6A–H:
campaign ownership, scopes, RBAC, capabilities, migrations 78–82, fencing,
consent, webhooks, WABA, media, realtime and pending limits. **No independent
reviewer is available in this environment**, so independent acceptance stays
blocked. This document and the Phase 2.6H acceptance record are self-audits and
must not be presented as an independent review.

## Phase 2.7B status

- SI-02 corrected with a dedicated PostgreSQL parity suite; the polling path was exercised directly.
- SI-01 and SI-12 are **contained**, not fully isolated. Private bulk execution and private exports remain blocked.
- SI-03 is partially addressed at the private-work HTTP producers; distributed invalidation is still absent.
- No new infrastructure dependency was introduced. ADR-003 records PostgreSQL as the proposed coordination authority.
- Commercial authorization remains **BLOCKED**: no tenant enablement, no real provider calls, no real sends.

## Phase 2.7C update

Independent review remains **pending**. This phase provides internal evidence
for the rate limiter (PostgreSQL concurrency, multiprocess, upgrade); it is not
an independent security review and does not close that blocker.

## Phase 2.7D scope note

2.7D adds leased distributed concurrency, fair tenant selection and bounded
backpressure. It does not close the independent review: the review remains
pending. Items for the reviewer: token-fenced release/renewal, expiry vs
external completion, admission advisory-lock correctness, post-admission
revalidation ordering, and the documented non-coverage of historical consumers.
Evidence: `DISTRIBUTED_CONCURRENCY_CONTROL.md`, `FAIRNESS_AND_WORK_SELECTION.md`,
`BACKPRESSURE_AND_QUEUE_ADMISSION.md`.

## Phase 2.7E review

Reviewed surface: shared HTTP session policy, refresh/logout producers, durable
invalidation log and relay, Pub/Sub push ingress, per-instance consumer,
WebSocket room invalidation and staleness bound, line cache aliases/rotation,
parked Inbox reactivation, and rate-limit configuration persistence.

Positive evidence: no sid-less fallback; no positive authorization cache; the
invalidation payload cannot grant access and is strict-schema validated; a
foreign session is denied twice; rollback removes the intent; a failed relay
retries; two real processes both observe one event; a post-budget/post-slot
opt-out produces zero sends, a cleared fence and no leases.

Open risks: TOCTOU before the provider call; bounded convergence after a lost
event; emulator transport not executed here; presence per process; no retention
for invalidation rows; admin password change does not revoke all sessions.
No tenant enabled and no commercial authorization granted.

## Phase 2.7G note

The independent review remains **pending**; this checkpoint adds evidence, not
an external verdict. New material for the reviewer: attempt-token bulk fencing
(migration 88), persisted close_tickets intent, export actor revalidation,
shortened signed-URL TTL, state-specific retention with dry-run, orphan storage
cleanup preconditions and the bounded observability labels.

Not closed: SI-10 operator revoke/uncertain reconciliation (blocked by product
policy), production scheduled maintenance (P-006), bulk per-tenant fairness
(2.7H), realtime bulk progress, and the final retention periods (legal
approval).

## Phase 2.7H (final)

Phase 2.7 infrastructure acceptance is recorded in
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`; stability evidence in
`INFRASTRUCTURE_STABILITY_REPORT.md`; bounded load evidence in
`INFRASTRUCTURE_LOAD_TEST_REPORT.md`; rollout blockers in
`COMMERCIAL_ROLLOUT_BLOCKERS.md`. No tenant is enabled, no commercial
authorization is granted, and Phase 2.8 has not started.

---

## Phase 2.8B update

No independent reviewer was available. The 2.8B work was verified by automated tests and
self-review only:

- Two-tenant PostgreSQL/HTTP matrices, upgrade test, full backend and frontend regression.
- No penetration test, external review or production validation was performed.

The D-REVIEW blocker for commercial rollout remains open.

## Phase 2.8C review package

Review migration 90 and `AiExecutionAuthorization` together. Verify that configuration drift and revoked state stop both a proposal and a late reply, and that concurrent writes are serialized around receipts. The [Phase 2.8C acceptance record](AI_EXECUTION_SECURITY_ACCEPTANCE.md) is implementation evidence, not an independent review verdict. The commercial review blocker remains open.

## Phase 2.8C.1 review package

Review migration 91, `AiExecutionAuthorization`, `TenantDomainAdapter` and `AiRunRecovery` together.
Verify: only `historical_compat` and `human_initiated` can be persisted; the human branch requires
an active tenant, membership, `tenant.ai.execution`, `ai_execution` and the default-off global gate;
delegation is re-read per step and never persisted; adapters stay in the invocation transaction and
cannot open a nested transaction or external call; recovery never resets identity/budgets and
quarantines ambiguous evidence; the invocation trigger stays mandatory on insert and immutable on
update. This is implementation evidence, not an independent review. Commercial execution remains
**BLOCKED BY INSUFFICIENT EVIDENCE** until an authenticated producer, outbound/consent, quota and
external review exist. See
[delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).

Phase 2.8D.2 adds implementation evidence for a durable workflow runtime, not an independent
review. The review scope grows: claim/lease fencing, deferred checkpoint triggers, idempotency
replay, revocation races, fairness cursor sharing and backpressure limits. Commercial execution
remains **BLOCKED BY INSUFFICIENT EVIDENCE** until an external review covers these controls and
the remaining open blockers. See [2.8D.2 acceptance](WORKFLOW_PHASE_2.8D.2_ACCEPTANCE.md).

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
## Phase 2.8D.4

The wait/event/resume surface has not received an independent external review. The
self-assessment and adversarial PostgreSQL evidence are in
`WORKFLOW_PHASE_2.8D.4_ACCEPTANCE.md`; the review remains a residual risk.

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.

<!-- phase-2.8e.1 -->
## Phase 2.8E.1 note

This remains an internal self-assessment, not an independent professional
review (`D-REVIEW`). 2.8E.1 adds direct inbound/line/resource-binding evidence
and leaves #9 (foreign ticket via a workflow tool) PARTIAL for 2.8E.2, plus #18
(real-model prompt injection) blocked by the absent real provider. No gate or
grant was enabled. Evidence: `AI_PHASE_2.8E.1_ACCEPTANCE.md`,
`AI_INBOUND_WORKFLOW_RESUME_ACCEPTANCE.md`.

## 2.8E.2

Handover, return of control, wait containment and adversarial #9 add direct
evidence, but they do not replace an independent review. `D-REVIEW` remains
open: this document records the implementer's evidence, not a third-party
verdict. Approval is design-only. See `AI_PHASE_2.8E.2_ACCEPTANCE.md`.


## Phase 2.8E.6

Still no independent reviewer. The 2.8E.6 security review is a self-review and does not satisfy D-REVIEW.

## Phase 2.8F.1 note

No independent review was performed in this phase. The credential boundary has
self-assessed evidence only (unit + PostgreSQL tests). `D-REVIEW` remains open
and no verdict below is an independent audit.
