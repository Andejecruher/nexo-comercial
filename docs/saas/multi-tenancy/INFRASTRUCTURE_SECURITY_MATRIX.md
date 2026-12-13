# Infrastructure Security Matrix

**Phase:** 2.7A
**Scope:** Cross-domain infrastructure, asynchronous work, distributed coordination, limits, fairness, invalidation, revocation, bulk operations, recovery and observability.
**Evidence base:** `SHARED_INFRASTRUCTURE_AUDIT.md`.
**Status:** Audit only. No code, migration or configuration was changed.

---

## 1. Method and status legend

Each finding was checked against the source at `7226a1d`. The distinction is
deliberate:

- **CONFIRMED DEFECT**: a code path that violates a stated guarantee or permits
  an unintended action, verified by reading the effective code.
- **POTENTIAL RISK**: plausible impact that depends on configuration, external
  policy or a precondition not proven in this audit.
- **DEPENDENCY**: a known pending guarantee carried from a previous phase.

| Status | Meaning |
| --- | --- |
| OPEN | No corrective control |
| CONTAINED | A boundary currently prevents exploitation, but the defect remains |
| MITIGATED | A compensating control exists |
| CORRECTED | Fixed and verified |
| PENDING | Carried to a later checkpoint |
| DISCARDED BY EVIDENCE | Investigated and found not to be a defect |

Severity reflects impact × realistic reachability, not exploitability alone.

## 2. Confirmed defects

### SI-01 — Bulk actions have no tenant owner and no per-item tenant authorization

| Field | Detail |
| --- | --- |
| Severity | High if the legacy bulk route is reachable by tenant users; Medium otherwise |
| Status | OPEN · CONTAINED by the fact that no tenant-scoped bulk route exists |
| File | `backend/prisma/schema.prisma` (`ConversationBulkJob`, `ConversationBulkItem`); `backend/src/services/bulk/bulk-action-worker.service.ts`; `backend/src/services/bulk/bulk-action-queue.service.ts`; `backend/src/routes/conversations.routes.ts` |
| Function | `BulkActionQueue.enqueue`, `BulkActionWorker.tick`, `BulkActionWorker.execute` |
| Preconditions | An authenticated principal holding `BULK_PERMISSIONS` who can supply conversation UUIDs |
| Evidence | The job stores only `actorId`, `requestKey`, payload and hash (`bulk-action-queue.service.ts:16-27`). Items store only `jobId` + `conversationId` (`schema.prisma`). The worker claims globally under one advisory lock and re-checks only the actor's global permission slugs (`bulk-action-worker.service.ts:63-115`). `ConversationsService.transfer(conversationId, ...)` and `MessageService.sendMessage({ conversationId, senderId })` receive no tenant context from the worker (`conversations.service.ts:385`, `message.service.ts:700`). The enqueue route applies only global permissions (`conversations.routes.ts:31`). |
| Impact | A caller can enqueue operations on conversations belonging to another tenant. The domain services resolve the conversation's own tenant and will act with that ownership, but they never compare it with the actor's membership. Effects include transfer, ticket close and message send attributed to the actor. |
| Containment | There is no `tenant` HTTP route for bulk actions; exposure depends on the legacy admin route and on tenant users having global roles. Tenant enablement stays blocked. |
| Recommended correction | Phase 2.7F: persist tenant/actor/membership on the job and tenant/target owner on items; validate targets at enqueue and execution; execute through tenant-scoped domain services; keep legacy rows unowned and blocked. |
| Test | Two tenants, dual user, foreign conversation UUID, revoked permission mid-job, partial results. |

### SI-02 — Inbox polling path bypasses tenant status/capability parking

| Field | Detail |
| --- | --- |
| Severity | Medium |
| Status | OPEN in polling mode · CONTAINED in the GCP deployment (`DISABLE_INTERNAL_POLLING=true`) |
| File | `backend/src/services/events/inbox-processor.service.ts` |
| Function | `processEventById` vs `processNextBatch` / `processItem` |
| Preconditions | `WORKERS_ENABLED=true`, `DISABLE_INTERNAL_POLLING=false` (default outside the GCP worker) and a parked `pending` inbox event |
| Evidence | `processEventById` checks tenant status and `messaging_inbound` (`:140-153`). The polling path claims pending rows (`:292-334`) and calls `processItem` (`:218-236`), which calls the orchestrator directly (`:238-259`) with no capability or tenant-status check. Ingestion parks the event without ingesting it (`inbound-ingestion.service.ts:127-145`). |
| Impact | Work parked because a tenant is suspended or a capability is disabled can be consumed by an internal poller. Ownership is still resolved from the line, so this is a policy/capability bypass, not a cross-tenant read. |
| Containment | The production worker sets `DISABLE_INTERNAL_POLLING=true` (`docs/deploy/deploy-gcp.yml:492`). |
| Recommended correction | Phase 2.7B: move the parking check into `processItem` (or gate the polling claim on tenant status/capability) so both paths share one policy. |
| Test | Parked event with capability disabled; polling enabled; assert no orchestrator call. |

### SI-03 — HTTP access tokens are not checked against session revocation

| Field | Detail |
| --- | --- |
| Severity | Medium |
| Status | ADDRESSED in 2.7E · shared HTTP session policy (`SESSION_REVOCATION_AND_HTTP_AUTHORIZATION.md`) |
| File | `backend/src/middlewares/auth.middleware.ts` |
| Function | `authMiddleware` |
| Preconditions | A valid unexpired access token whose refresh session was revoked (logout, admin revocation, rotation) |
| Evidence | The middleware verifies only the JWT signature, type and expiry (`:33-49`). Refresh-session `revokedAt` is checked on refresh (`auth.service.ts:234`) and on the WebSocket heartbeat (`websocket-gateway.service.ts:456-472`), not per HTTP request. |
| Impact | A revoked session can keep using the API until the access token expires (default 15 m). Tenant routes additionally revalidate membership/user/tenant, but logout or session revocation alone does not take effect immediately. |
| Containment | Short token lifetime; tenant resolution on tenant routes. |
| Recommended correction | Phase 2.7E: per-request session check on sensitive routes, plus an invalidation event for sockets. Do not promise instant revocation under delivery failure. |
| Test | Revoke session; assert the next sensitive request fails on a second API instance; assert socket convergence within the documented bound. |

### SI-04 — Outbound rate limit outside campaigns is per destination phone

| Field | Detail |
| --- | --- |
| Severity | Medium |
| Status | OPEN |
| File | `backend/src/services/whatsapp/whatsapp.provider.ts`; `backend/src/config/messaging.constants.ts` |
| Function | `WhatsAppProvider.checkRateLimit` |
| Preconditions | Concurrent sends from several lines/tenants |
| Evidence | The key is the destination phone (`:63-68`), the limit is `OUTBOUND_RATE_PER_SECOND = 10` (`messaging.constants.ts:22-23`), and the call sites pass `to` (`:144-403`). The campaign path adds a per-WABA limit in the guard (`campaign-execution.guard.ts:268-278`), but individual messaging has no per-line or per-tenant limit. |
| Impact | A tenant with many destinations is not bounded per line or per tenant; a single line can be driven far above its provider limit, and one tenant can consume the shared provider capacity. Conversely, the same destination is throttled even across unrelated lines. |
| Containment | Meta-side throttling and 429 retry handling; campaign guard limit. |
| Recommended correction | Phase 2.7C: token bucket keyed by line, tenant and global, with concurrency leases. |
| Test | Two instances, many destination numbers on one line; assert aggregate line rate. |

### SI-05 — No retention for most durable work tables

| Field | Detail |
| --- | --- |
| Severity | Medium |
| Status | OPEN |
| File | Prisma schema; `backend/src/services/events/inbox-event-retention.service.ts` (the only retention job) |
| Function | N/A |
| Preconditions | Normal operation over time |
| Evidence | No `deleteMany` exists for `outbox_events`, `realtime_outbox_events`, `notifications`, `template_status_events`, `campaign_executions`, `campaign_recipients`, `conversation_bulk_jobs/items` or `webhook_event_logs` (repository search). Only inbox events, rate-limit counters (prune uncalled), refresh sessions and export jobs have cleanup. |
| Impact | Unbounded growth, DB pressure, long-lived personal data, no lawful retention boundary, slow queries and backups. |
| Containment | None beyond disk capacity. |
| Recommended correction | Phase 2.7G: bounded, idempotent retention per table with quarantine for dead-lettered rows; periods require legal/commercial approval. |
| Test | Eligibility by state and age; parked/uncertain rows never deleted; bounded batches. |
| Status (2.7G) | PARTIALLY ADDRESSED: transport retention for outbox, realtime outbox and invalidation exists with dry-run by default and explicit protected states. Commercial/execution/audit evidence is deliberately not eligible. See `DATA_RETENTION_AND_MAINTENANCE.md`. |

### SI-06 — `rate_limit_counters` is never pruned (P-006)

| Field | Detail |
| --- | --- |
| Severity | Medium |
| Status | OPEN |
| File | `backend/src/services/postgres-rate-limiter.service.ts` |
| Function | `prune` |
| Preconditions | Any sustained traffic |
| Evidence | `prune()` exists (`:42-48`) but has no caller in `backend/src` (search). One row per scope/key/window accumulates forever. |
| Impact | Table and index growth, slower upserts, DB pressure. |
| Containment | None. |
| Recommended correction | Phase 2.7C/2.7G: schedule prune in the worker and size the window indexes. |
| Test | Insert old windows; run prune; assert bounded deletion. |
| Status (2.7G) | HANDLER ADDRESSED: `/tasks/cron/cleanup-rate-limits` invokes `RateLimitMaintenanceService` and is locally verified. No Cloud Scheduler job for it exists in the repository; production invocation remains unconfigured (P-006). |

### SI-07 — Tenant fairness is batch-local only (C-14)

| Field | Detail |
| --- | --- |
| Severity | Medium |
| Status | OPEN · PARTIALLY MITIGATED |
| File | `backend/src/services/events/outbox-processor.service.ts` |
| Function | `findTenantBatch`, `processNextBatch` |
| Preconditions | Many intents for one tenant and concurrent workers |
| Evidence | `row_number() PARTITION BY tenant_id` with `ORDER BY tenant_rank` gives one intent per tenant per batch (`:1122-1156`). There is no per-tenant in-flight cap and each worker runs its own batch (`:244-253`). Inbox and realtime relay have no tenant fairness. |
| Impact | A large tenant occupies more worker time; no bound on the small tenant's oldest-job age; no global no-starvation guarantee. |
| Containment | One-per-tenant-per-round is better than FIFO. |
| Recommended correction | Phase 2.7D: per-tenant semaphore + deficit round-robin + queue caps. |
| Test | Tenant A 1 vs Tenant B 1000, two workers; assert bounded age for A. |

### SI-08 — WebSocket revocation is heartbeat-bounded and presence is per process

| Field | Detail |
| --- | --- |
| Severity | Low |
| Status | ADDRESSED for revocation in 2.7E · presence remains per-process best effort |
| File | `backend/src/services/realtime/websocket-gateway.service.ts` |
| Function | `syncAuthorization`, `startAuthorizationHeartbeat`, `startPresenceHeartbeat` |
| Preconditions | Open socket when a session/membership/permission changes |
| Evidence | `AUTHORIZATION_REVALIDATE_MS = 60_000` (`:33`), revalidation loop (`:522-532`), session check (`:456-472`). `connectedUsers` is an in-memory `Map` (`:560-580`); with several gateway replicas presence is computed per replica. |
| Impact | Up to one heartbeat plus delivery delay before a revoked socket loses rooms; presence can be inconsistent across replicas. |
| Containment | Server-side room revalidation; no payload is sent to unauthorized rooms after revalidation. |
| Recommended correction | Phase 2.7E: invalidation event for immediate convergence, heartbeat as fallback; document presence as best-effort or share it. |
| Test | Two gateways, revoke membership, measure convergence; presence across replicas. |

### SI-09 — Communication line cache has no cross-instance invalidation

| Field | Detail |
| --- | --- |
| Severity | Low |
| Status | ADDRESSED in 2.7E · cross-instance invalidation; `bypassCache` preserved |
| File | `backend/src/services/communication-line-cache.service.ts` |
| Function | `invalidateCommunicationLineCacheById`, `invalidateCommunicationLineCacheByExternalIdentifier` |
| Preconditions | Line deactivated or credential rotated while another instance has a cached entry |
| Evidence | The cache is a process-local `Map` with a 60 s TTL (`:12-16`); invalidation mutates only the local map (`:142-176`). Security-sensitive callers pass `bypassCache` (`outbox-processor.service.ts:570-578`, guard line read). |
| Impact | Another instance may use stale credentials for up to the TTL on non-bypassing paths. |
| Containment | `bypassCache` on tenant sends and guard checks. |
| Recommended correction | Phase 2.7E: publish invalidation events and drop entries on every instance. |
| Test | Two instances, rotate credential, assert both reload. |

### SI-10 — No operator revocation or audited uncertain recovery for campaign executions

| Field | Detail |
| --- | --- |
| Severity | Low |
| Status | OPEN |
| File | `backend/src/routes/tenant-campaigns.routes.ts`; `backend/src/services/campaigns/campaign-execution.service.ts` |
| Function | N/A |
| Preconditions | An execution must be stopped or an uncertain recipient resolved |
| Evidence | `revoked` is written only when there are no eligible recipients (`campaign-execution.service.ts:310-318`). The routes expose create/list/get/results/execute/media only. The guard honours `revoked`, but nothing lets an operator set it. Uncertain recipients are quarantined with no reviewed tool. |
| Impact | An authorized-but-undesired execution cannot be cancelled; uncertain results stay unresolved; operational reliance on manual DB changes (unaudited). |
| Containment | Pre-send revalidation and uncertain quarantine prevent blind resends. |
| Recommended correction | Phase 2.7G: audited revoke and recovery workflows with actor, evidence and original context; never fabricate a provider result. |
| Test | Revoke mid-preparation; assert pending intents cancel and in-flight ones are recorded; unauthorized actor denied. |
| Status (2.7G) | BLOCKED: no product policy for operator revoke or uncertain reconciliation. Guaranteed today: revoked executions are never auto-reactivated, uncertain recipients are never resent, restoring permissions does not resume execution. Procedure documented in `JOB_RECOVERY_AND_RECONCILIATION.md` §7. |

### SI-11 — Rate limiter counts rejected attempts and uses application clocks

| Field | Detail |
| --- | --- |
| Severity | Low |
| Status | OPEN |
| File | `backend/src/services/postgres-rate-limiter.service.ts`; `backend/src/services/campaigns/campaign-execution.guard.ts` |
| Function | `increment`, `windowStart` |
| Preconditions | Multi-instance operation with clock skew, or a caller that increments then rejects |
| Evidence | `windowStart` uses `Date.now()` (`:50-54`), so instances with different clocks can fall into different windows. The guard increments and then parks when over the limit (`:268-278`), so rejected attempts still consume the counter. |
| Impact | The effective shared limit is approximate; a throttled tenant can extend its own throttling. |
| Containment | Low rates and short windows. |
| Recommended correction | Phase 2.7C: database clock, token bucket, count only admitted work. |
| Test | Skewed instance clocks; assert one shared window; rejected attempts do not consume tokens. |

### SI-12 — Export jobs have no tenant owner

| Field | Detail |
| --- | --- |
| Severity | Low |
| Status | OPEN · POTENTIAL (no API to forge a snapshot) |
| File | `backend/prisma/schema.prisma` (`ExportJob`); `backend/src/services/exports/export-job.service.ts` |
| Function | `createJob`, `findNextQueuedId`, `claim` |
| Preconditions | Direct DB tampering or a future caller that stores an unverified snapshot |
| Evidence | The model has `requestedByUserId` and a JSON `scopeSnapshot`, no `tenantId`. The worker claims globally and processes the stored snapshot (`:19-55`). |
| Impact | Ownership is not queryable or enforceable at the row level; a tampered snapshot could widen an export. |
| Containment | Download requires the issuing user/token; no public API accepts a snapshot. |
| Recommended correction | Phase 2.7B: persist tenant/actor or explicitly classify exports as platform work with a validated snapshot contract. |
| Test | Snapshot impersonation; cross-tenant export denial. |

## 3. Potential risks

| ID | Risk | Evidence | Why not confirmed | Proposed handling |
| --- | --- | --- | --- | --- |
| PR-01 | Realtime push fan-out multiplies notification projection attempts | Every API replica receives every event; `Notification.eventId` unique | The unique constraint makes it correct; cost only | Measure in 2.7H |
| PR-02 | A tenant with many lines exceeds a future tenant limit | Per-line limit only | No tenant limit exists yet | Tenant aggregate in 2.7C |
| PR-03 | Campaign preparation is unbounded per request | `INTENT_BATCH_SIZE = 200`, loop until exhausted | Intent creation is durable and resumable; no cap | Per-tenant intent cap in 2.7D |
| PR-04 | `lockedBy = worker-${pid}` is not a unique instance id | `inbox/outbox-processor.service.ts` | `lockedBy` is diagnostic; claims use row state + attempt token | Use a UUID instance id in 2.7B |
| PR-05 | Notification recipient remains the old assignee after reassignment | `Notification.recipientUserId` persisted | The read path may revalidate; tickets domain not reopened | Confirm in 2.7E |
| PR-06 | Pub/Sub ordering and dead-letter policy are external | Subscription config outside the repo | Not verifiable from code | Document in deployment review |
| PR-07 | Media orphan objects after failed persist / upload race | `MEDIA_ISOLATION.md`, L-07 | Exact-deletion compensation is partial | Transversal orphan inventory in 2.7G |
| PR-10 | No external metrics backend or alerting | Repository search: no Prometheus/OTel | Structured logs exist | Minimal metrics contract in 2.7G |

## 4. Dependencies carried from earlier phases

| ID | Origin | Guarantee still missing | Status |
| --- | --- | --- | --- |
| C-14 | Campaigns 2.6 | Global / cross-worker tenant fairness | PENDING 2.7D |
| P-006 | Campaigns 2.6 | Rate-limit counter growth | PENDING 2.7C/G |
| D-RL | 2.4–2.6 | Distributed rate limiting by line/tenant | PENDING 2.7C |
| D-INV | 2.4H/2.5G/2.6H | Distributed invalidation and guaranteed revocation | PENDING 2.7E |
| D-BULK | Conversations | Tenant-aware bulk actions | PENDING 2.7F |
| D-RET | 2.4–2.6 | Retention and dead-letter policy | PENDING 2.7G |
| D-REC | Campaigns 2.6G | Audited recovery of uncertain/revoked work | PENDING 2.7G |
| D-OBS | All | Cross-domain observability | PENDING 2.7G |
| D-REV | 2.6H | Independent security review | PENDING |
| D-HIST | 2.1–2.6 | Historical backfill and public objects | PENDING production preparation |
| D-CONSENT | 2.6F | Operational consent/opt-out and reconciliation workflow | PENDING |

The full register is `CROSS_DOMAIN_DEPENDENCY_REGISTER.md`.

## 5. Summary

| Class | Count |
| --- | --- |
| Confirmed defects | 12 (1 High-under-precondition, 6 Medium, 5 Low) |
| Potential risks | 8 |
| Dependencies carried | 11 |

No cross-tenant read of a private record was newly confirmed. The highest-impact
item is SI-01 (bulk actions), followed by the capability bypass SI-02 and the
revocation/limit/retention gaps. Commercial authorization remains blocked until
these guarantees and the independent review are complete.

## 6. Reproduction notes

- `git rev-parse HEAD` → `7226a1d...`
- `grep -c '^model ' backend/prisma/schema.prisma` → 68
- `cd backend && PUBSUB_EMULATOR_HOST=localhost:8680 npx jest --runInBand websocket-gateway.adapter.fanout` → 2/2
- `cd backend && PUBSUB_EMULATOR_HOST=localhost:8680 npx jest --config=jest.postgres.config.js --runInBand realtime-ingress` → 13/13
- `grep -rn "prune(" backend/src` → only the definition
- `grep -rniE "prometheus|opentelemetry|otel|/metrics" backend/src` → no metrics backend

## Phase 2.7B update

| Control | Status | Evidence |
|---|---|---|
| Inbox parking independent of transport | Implemented and verified | `inbound-execution-boundary.ts`, `inbox-execution-parity.postgres.test.ts` |
| Durable context branded/validated | Implemented and verified | `durable-job-context.ts`, `durable-job-context.test.ts` |
| Infrastructure has no commercial powers | Implemented and verified | closed operation catalog + unit test |
| Bulk job owner explicit and immutable | Implemented and verified | migration 83, `bulk-actions.postgres.test.ts` |
| Export authorization explicit | Implemented and verified | migration 83, export unit/integration tests |
| Session revocation at private-work producers | Implemented and verified (bounded) | `require-active-session.middleware.ts` |
| Distributed rate limiting / fairness | Pending (2.7C) | ADR-003 |

## Phase 2.7C update

| ID | Status after 2.7C | Evidence |
| --- | --- | --- |
| SI-04 | Corrected in the private outbound path; historical consumers contained/documented | `DISTRIBUTED_RATE_LIMITING.md` §3 |
| SI-06 | Rate-limit cleanup implemented; P-006 still open | `RATE_LIMIT_COUNTER_LIFECYCLE.md` |
| SI-11 | Corrected (semantics split + DB clock) | `DISTRIBUTED_RATE_LIMITING.md` §4 |

No commercial authorization is implied.

## Phase 2.7D update

| ID | Status after 2.7D | Evidence |
| --- | --- | --- |
| SI-07 | Corrected within private outbound scope (durable fair cursor + leased tenant/line/global semaphore) | `fair-work-selection.postgres.test.ts`, `distributed-semaphore.postgres.test.ts`, multiprocess suite |
| C-14 | Campaign and individual messaging share selector, budget and semaphore; no strict class priority | `campaign-execution.postgres.test.ts` 2.7D block |
| SI-06 / P-006 | Still open: cleanup route exists, scheduled invocation not in repo, general load evidence pending | `BACKPRESSURE_AND_QUEUE_ADMISSION.md` §10 |

New controls: atomic tenant outbound admission, token-fenced slot release,
DB-clock lease expiry, post-admission revalidation, bounded Inbox parking.
Residual risks: expiry is not proof of external completion; Inbox/realtime
tenant fairness and historical consumers remain uncovered; TOCTOU is narrowed,
not eliminated.

## Phase 2.7E evidence

| Finding | Status | Evidence |
| --- | --- | --- |
| SI-03 HTTP session revocation | Addressed on the shared `/api/v1` boundary | `SESSION_REVOCATION_AND_HTTP_AUTHORIZATION.md`; `require-active-session.test.ts` (10); `authorization-invalidation.postgres.test.ts` (5 HTTP cases) |
| SI-08 WebSocket revocation / presence | Addressed for revocation; presence documented as per-process best effort | `REALTIME_AUTHORIZATION_AND_CACHE_INVALIDATION.md`; `websocket-gateway-invalidation.test.ts` (5) |
| SI-09 line cache | Addressed with distributed invalidation and preserved bypass | `REALTIME_AUTHORIZATION_AND_CACHE_INVALIDATION.md`; `authorization-invalidation.test.ts`; `communication-line-cache.test.ts` |

Invalidation delivery is at-least-once and converges through PostgreSQL
catch-up plus periodic revalidation. No instant universal revocation is claimed.
No tenant enabled.

## Phase 2.7F evidence

| Finding | Status | Evidence |
| --- | --- | --- |
| SI-01 tenant bulk | Addressed for tenant-owned bulk | `tenant-bulk-actions.postgres.test.ts`; `bulk-scope.test.ts` |
| SI-12 export ownership | Contained by explicit `platform_admin` classification | `EXPORT_ISOLATION_AND_DOWNLOAD_AUTHORIZATION.md` |
| Bulk lease fence | `claimedAt` timestamp equality | superseded in 2.7G |

## Phase 2.7G evidence

| Finding | Status | Evidence |
| --- | --- | --- |
| SI-05 retention | Transport retention implemented, dry-run default; commercial/execution evidence protected | `retention-maintenance.postgres.test.ts` (4); `inbox-retention.postgres.test.ts` (4); `DATA_RETENTION_AND_MAINTENANCE.md` |
| SI-06 scheduled cleanup | Handlers verified locally; production Scheduler not configured | `worker-app.test.ts`; `DATA_RETENTION_AND_MAINTENANCE.md` §5 |
| SI-10 campaign revoke/recovery | **Blocked** (no product policy); quarantine and no auto-reactivation guaranteed | `JOB_RECOVERY_AND_RECONCILIATION.md` §7 |
| Bulk attempt fence | Corrected: random per-attempt token replaces timestamp fence | migration 88; `tenant-bulk-actions.postgres.test.ts`; `bulk-claim.multiprocess.postgres.test.ts` |
| close_tickets identity | Corrected: target ticket persisted before the effect; recovery never re-resolves the active ticket | `tenant-bulk-actions.postgres.test.ts` |
| Export actor revocation | Corrected: worker and credential issuance re-read current authorization | `export-processor.service.test.ts`; `export.routes.test.ts` |
| Bulk commercial bypass | Bounded guard: a registered exclusion blocks the send | `tenant-bulk-actions.postgres.test.ts` |

No tenant enabled. No commercial authorization.

## Phase 2.7H final evidence

| ID | Final status | Evidence |
| --- | --- | --- |
| SI-01 | Corrected for tenant-owned bulk; historical path contained | `tenant-bulk-actions.postgres.test.ts` (25 bulk tests incl. multiprocess); `bulk-fairness.postgres.test.ts` |
| SI-02 | Corrected: one execution boundary for tasks, polling, batching and lease recovery | `inbox-execution-parity.postgres.test.ts` |
| SI-03 | Corrected on the shared HTTP boundary; fail closed | `require-active-session.test.ts`; `authorization-invalidation.postgres.test.ts` |
| SI-04 | Corrected for private outbound; historical consumers documented | `distributed-rate-limiter.postgres/multiprocess` (10 repetitions) |
| SI-05 | Partially corrected (transport only); commercial periods blocked | `retention-maintenance.postgres.test.ts`; `COMMERCIAL_ROLLOUT_BLOCKERS.md` |
| SI-06 | Handler corrected; production schedule open (P-006) | `worker-app.test.ts`; `COMMERCIAL_ROLLOUT_BLOCKERS.md` |
| SI-07 | Corrected within private outbound and bulk claim scope | `fair-work-selection.postgres.test.ts`; 10 multiprocess repetitions |
| SI-08 | Revocation corrected; presence remains per-process | `websocket-gateway-invalidation.test.ts` (5); fanout emulator test |
| SI-09 | Corrected with distributed invalidation; bypass preserved | `communication-line-cache.test.ts`; `authorization-invalidation.test.ts` |
| SI-10 | Blocked by product policy; quarantine guaranteed | `JOB_RECOVERY_AND_RECONCILIATION.md` §7 |
| SI-11 | Corrected: DB clock and admitted-work semantics | `DISTRIBUTED_RATE_LIMITING.md` §4 |
| SI-12 | Contained: explicit platform-admin classification; private exports blocked | `EXPORT_ISOLATION_AND_DOWNLOAD_AUTHORIZATION.md` |

Full acceptance and verdicts: `INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.
