# Distributed Authorization Invalidation

**Phase:** 2.7E
**Status:** Implemented for sessions, WebSocket rooms and communication-line caches.
No tenant is enabled. No commercial authorization is implied.
**Related:** `SESSION_REVOCATION_AND_HTTP_AUTHORIZATION.md`,
`REALTIME_AUTHORIZATION_AND_CACHE_INVALIDATION.md`,
`INFRASTRUCTURE_SECURITY_MATRIX.md`, `THREAT_MODEL.md`.

## 1. Problem

Authorization is evaluated from several sources: JWT claims, `refresh_sessions`,
tenant memberships, tenant roles and permissions, capabilities, tenant status and
communication-line configuration. Every one of those can change while another
process still holds a derived copy (a socket room, a process cache, a prepared
worker). Without a shared invalidation signal:

- a revoked session keeps working until the access token expires (SI-03);
- a socket keeps rooms until the next heartbeat (SI-08);
- a line cache serves rotated credentials or a deactivated line (SI-09).

## 2. Principles

1. **Invalidation never authorizes.** An event says "re-evaluate"; it carries no
   effective permission, no token and no credential.
2. **PostgreSQL is the authority.** Consumers re-read rows. Pub/Sub only reduces
   latency.
3. **No distributed atomicity is claimed** between PostgreSQL and Pub/Sub. The
   durable row is the intent; delivery is at-least-once.
4. **Fail closed.** An operation that cannot prove authorization is denied or
   parked, never sent.
5. **No host clock is an ordering authority.** Events are not applied as
   snapshots, so order cannot restore stale state.

## 3. Contract

`backend/src/services/authorization/authorization-invalidation.contracts.ts`

```ts
type AuthorizationInvalidation = {
  eventId: string;        // uuid, idempotency hint
  kind: 'authorization.invalidated';
  subject: 'session' | 'user' | 'membership' | 'role' | 'permission'
         | 'capability' | 'tenant' | 'line' | 'credential'
         | 'platform_authorization';
  subjectId: string;      // persisted resource id, max 255
  tenantId?: string;      // uuid, when the subject belongs to a workspace
  reason?: AuthorizationInvalidationReason; // bounded technical code
  correlationId: string;
  occurredAt: string;     // DB timestamp, ISO
};
```

The Zod schema is `.strict()`: unknown fields (a JWT, a permission list, a
credential) are rejected, not ignored. The subject catalog is closed.

**Never included:** JWT, refresh token, password, provider token, app secret,
message body, phone number, contact name, serialized effective permissions.

## 4. Producers inventory

The event is written in the same transaction as the mutation whenever the
mutation already runs in a transaction or was made transactional for this
purpose.

| Producer | File / function | Subject | Atomic |
| --- | --- | --- | --- |
| Refresh rotation (single use) | `auth.service.ts` `refresh` | `session` (old jti) | Yes (rotation transaction) |
| Replay detection | `auth.service.ts` `refresh` | `session` | Yes (delete + event) |
| Expired refresh session | `auth.service.ts` `refresh` | `session` | Yes (delete + event) |
| Inactive user at refresh | `auth.service.ts` `refresh` | `session` | Yes (delete + event) |
| Logout individual | `auth.service.ts` `logout` | `session` | Yes |
| Logout global | `auth.service.ts` `logoutAll` | `user` | Yes |
| FIFO session eviction | `auth.service.ts` `_issueTokens` | `session` | Yes (same client/transaction) |
| Password reset | `auth.service.ts` `resetPassword` → `logoutAll` | `user` | Yes |
| Tenant capability change | `tenant-capability.service.ts` `setEnabled` | `capability` | Yes |
| Tenant status change | `tenant.repository.ts` `updateStatus` | `tenant` | Yes |
| User active/password change | `user.repository.ts` `updateFields` | `user` | Yes |
| Platform role assign/remove/replace | `user.repository.ts` | `platform_authorization` | Yes |
| User deletion | `user.repository.ts` `deleteById` | `user` | Yes |
| Owner membership/role provisioning | `tenant-membership.repository.ts` `ensureTenantOwnerAccess` | `membership`, `role` | Yes (caller transaction) |
| Communication line create/update | `admin-ai.repository.ts` `createLine` / `updateLineById` | `line` or `credential` | Yes |
| Seeds / migration scripts | `prisma/seed/*`, `scripts/*` | none | Direct database changes are covered by per-request checks, heartbeat and TTL; they are not runtime producers. |

No runtime membership/role management endpoint exists outside provisioning in
this phase; that absence is recorded rather than assumed. Any future producer
must write the event in its transaction.

## 5. Durable publication

Table: `authorization_invalidation_events` (migration
`00000000000086_authorization_invalidation`).

- `id` uuid, `sequence` BIGSERIAL (cursor only), closed `subject` enum, bounded
  `subject_id`, optional `tenant_id`, `reason`, `correlation_id`, DB
  `occurred_at`.
- Relay state: `status` (`pending`/`publishing`/`published`/`failed`/
  `dead_lettered`), `attempts`, `next_retry_at`, `locked_*`, `published_at`,
  `last_error`.
- Indexes: `(status, next_retry_at)`, `(tenant_id, occurred_at)`,
  `(subject, subject_id)`, `(occurred_at)`.

`enqueueAuthorizationInvalidation(writer, input)` only writes the row. It never
calls Pub/Sub inside the transaction.

`AuthorizationInvalidationRelay`:

- claims with `FOR UPDATE SKIP LOCKED`, including stale `publishing` rows;
- publishes the closed message;
- marks `published` with a lock-owner fence, or `failed` with bounded
  exponential backoff (5 s … 600 s, 8 attempts, then dead letter);
- a crash after publish but before the mark causes a duplicate publish, which is
  safe; a crash after commit leaves the pending row for the relay.

Guarantees:

- **Rollback:** the row disappears with the mutation.
- **Crash after commit:** the row survives and is retried.
- **Duplicate publication:** safe by consumer design.
- **Ownership:** the row cannot change owner; `subject_id`/`tenant_id` are
  written once and the relay never rewrites them.
- **Not guaranteed:** exactly-once delivery, or atomic commit across PostgreSQL
  and Pub/Sub.

## 6. Transport and fan-out

Topic: `authorization-events`
(`PubSubAuthorizationInvalidationTransport`), published through the existing
`@google-cloud/pubsub` client helpers. Push endpoint:
`POST /pubsub/authorization`, protected by the existing OIDC push middleware.
Invalidations are never published to `realtime-events` and never reach a
WebSocket client.

Fan-out is **not** delegated to a single push subscription. Every API/worker
instance runs `AuthorizationInvalidationPoller`, which reads the durable table
after its own in-memory cursor and feeds the same local consumer. Consequences:

- a push subscription that delivers to one replica cannot leave the others
  stale;
- a lost Pub/Sub message is still read from PostgreSQL;
- a restarted instance initializes its cursor at the current head and relies on
  periodic revalidation for the downtime window (documented, not hidden);
- `sequence` is an efficiency cursor, not an authorization version. A late
  committing row below the cursor is covered by revalidation, not replayed.

## 7. Idempotency and ordering

`AuthorizationInvalidationConsumer`:

- validates the closed payload; invalid input is discarded (never retried
  forever);
- keeps a bounded 60 s in-process dedupe keyed by `eventId`; dedupe only saves
  work and is cleared with the process;
- runs every handler before remembering the event; a handler failure leaves the
  event unseen so Pub/Sub redelivery and the poller retry it.

Handlers are idempotent and re-read state. There is **no version comparison and
no snapshot application**, because a version cannot prove current state and an
older event must never restore authorization. A delayed event simply triggers a
fresh read, which observes the current (possibly revoked) rows.

## 8. Loss and failure behavior

| Failure | Behavior |
| --- | --- |
| Pub/Sub unavailable | Relay rows retry with backoff; pollers still deliver locally. |
| Instance loses connectivity | It misses push events; on reconnect the poller continues from its cursor; heartbeat revalidates sockets. |
| Invalidation lost entirely | HTTP is authoritative per request; WS heartbeat revalidates within 60 s nominal; line cache expires in 60 s; sensitive line paths bypass it. |
| Consumer restarts | Dedupe is empty; cursor starts at head; revalidation covers downtime. |
| PostgreSQL unavailable | HTTP session check returns 503 (fail closed); WS closes after the staleness bound; workers fail closed. |
| Delayed publication | The mutation is already committed; consumers converge later or via revalidation. |

No instant universal revocation is claimed.

## 9. Workers and parked Inbox

- `AuthorizationDirtyTracker` marks affected line/tenant/subject in each
  process; `WhatsAppLineConfigResolver` bypasses its cache for a dirty line.
- `InboxParkedReactivationService` shortens `parked_until` only for a bounded
  batch, only after re-reading ownership, line, tenant status and the inbound
  capability through `resolveInboundExecution`, and only for `pending`,
  unlocked rows. It preserves payload, owner, line and `park_count`, adds
  jitter, and never resets rate-limit buckets or semaphores.
- A revocation of a session does not cancel every durable job of that actor.
  Domain authorization rules remain in their domains; pending work re-reads
  actor/membership/line/capability before an effect.

## 10. Observability

Structured logs and bounded counters: event id, correlation id, subject,
resource id, publish/consume result, latency, duplicate, failure, rooms dropped,
cache invalidated, work re-evaluated. No JWT, refresh token, credential or
private payload is logged.

## 11. Evidence

- `authorization-invalidation.test.ts` (11): closed contract, duplicate,
  retry-after-failure, invalid payload, out-of-order re-read, poller cursor and
  retry, alias cache drop, dirty marker.
- `authorization-invalidation.postgres.test.ts` (11): HTTP policy on legacy and
  tenant routes, revoked session, independent sessions, suspended user, expired
  session, transactional rollback/commit, relay retry and no re-publish,
  per-instance PostgreSQL fan-out, parked reactivation allowed/denied/foreign.
- `authorization-invalidation.multiprocess.postgres.test.ts` (2): two real
  processes observe the same event; local latency sample.
- `websocket-gateway-invalidation.test.ts` (5): session-only revocation,
  domain room separation, user suspension, staleness fail-closed, platform role
  removal.
- Pub/Sub emulator transport test: conditional; skipped in this environment
  because the emulator image is unavailable. It is not counted as passed.

Local latency sample (2 processes, 100 ms poll, 20 samples):
`p50 48 ms, p95 102 ms, p99 102 ms, max 102 ms`. This is a local observation,
not a production SLA.

## 12. Residual risks

- Revocation convergence is bounded, not instant, when events are lost.
- The PG poller adds one small query per instance every 2 s (plus relay scans).
- Pub/Sub ordering is not used; consumers are designed not to need it.
- Retention of invalidation rows is not implemented (2.7G).
- Presence remains per-process (see `REALTIME_AUTHORIZATION_AND_CACHE_INVALIDATION.md`).
- A process with a stale *larger* rate-limit configuration can no longer
  increase shared capacity (persisted `LEAST` rule), but a legitimate capacity
  increase now requires clearing the bucket or an administrative change
  (2.7G decision).

## Phase 2.7F.0: late commits and the sequence cursor

Sequence numbers are assigned at INSERT but rows become visible at COMMIT, so
a lower sequence can commit after a higher one. A pure high-water cursor skips
it forever (`authorization-invalidation.late-commit.postgres.test.ts`
reproduces the skip).

Correction implemented in `AuthorizationInvalidationPoller`:

- **Holdback**: the cursor never advances past a row younger than
  `holdbackMs` (default 30 s). Rows inside the holdback are processed but
  re-read on the next poll; in-memory dedupe makes that cheap.
- **Bounded tail recheck**: every `recheckEvery` polls (default 10) the last
  `recheckBatchSize` rows (default 50) are re-read regardless of the cursor.

Demonstrated guarantee: a transaction that stays open less than the holdback is
captured when it commits. Bounded limit: a commit delayed beyond both the
holdback and the recheck depth may not be observed by this poller. This is not
an authorization failure: handlers never apply an event as a snapshot, they
drop derived state and re-read PostgreSQL, caches have a TTL, and every request
revalidates authority. A missed event degrades cache freshness, not a
permission decision. No new broker or unbounded dedupe table is introduced.

## Phase 2.7H (final)

Final regression evidence: two integral PostgreSQL runs green, 40/40
multiprocess repetitions, 2029 unit/integration tests. The guarantees in this
document are unchanged; residual bounds remain as documented. Full record:
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.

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
