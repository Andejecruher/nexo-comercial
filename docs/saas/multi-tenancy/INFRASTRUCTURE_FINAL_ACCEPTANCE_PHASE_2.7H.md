# Infrastructure Final Acceptance (Phase 2.7H)

**Repository:** `Andejecruher/nexo-comercial` · branch `develop` · HEAD `7226a1d`
**Scope:** stabilization, adversarial verification, load experiments, distributed
guarantees and final technical acceptance of Phase 2.7.
**Not in scope:** Phase 2.8, tenant enablement, commercial authorization,
deployment, commits.

Status legend: **IV** implemented and verified · **IVC** implemented and verified
with a documented condition · **ISV** implemented without verification ·
**PI** partially implemented · **PE** pending · **BL** blocked.

No tenant is enabled. `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. No real WhatsApp
message was sent, no real storage object was deleted, no productive GCP resource
was touched, no shared database was migrated.

## 1. Repository state

| Item | Value |
| --- | --- |
| Branch | `develop` (`origin/develop` ahead 16 at start) |
| HEAD | `7226a1d697ecf69b036a1068ad9f0866f33fcdc9` |
| Entries pending at start | 188 (95 modified/tracked, 93 untracked, 0 staged, 0 deleted) |
| `git diff --check` | clean (exit 0) |
| `docker_nuke.sh` | untracked and preserved |
| Shared database | untouched; every suite used a disposable database |
| Migrations applied to shared DB | none |

## 2. Inventory (verified, not assumed)

| Item | Initial | Final |
| --- | --- | --- |
| Prisma models | 73 | 73 |
| Enums | 44 | 44 |
| Migration directories | 89 | 89 |
| Last migration | `00000000000088_bulk_attempt_fencing` | same |
| PostgreSQL test files | 57 | 58 (`bulk-fairness.postgres.test.ts`) |

`grep -c '^model '` = 73, `grep -c '^enum '` = 44, `ls migrations | wc -l` = 89.

## 3. Stabilization gate (2.7H.0)

| Defect | Classification | Root cause | Correction | State |
| --- | --- | --- | --- | --- |
| Intermittent crashed-holder failure | **Harness** | The crashed holder's 1 s lease expired during the next child's ts-node startup, so the contender was legitimately admitted | 60 s lease for the holder; deterministic expiry with `clock_timestamp()`; whole lease window moved consistently (the CHECK `expires_at > acquired_at` was preserved); stale lease reclaimed and verified | **IV** |
| `afterAll` timeout in `baseline-invariants` | **Not reproduced** | `DROP DATABASE` can wait on a lingering pooled connection | Terminate only that disposable DB's backends, `DROP DATABASE ... WITH (FORCE)`, bounded 3-attempt retry in per-suite and global teardown; no `forceExit`, no timeout increase | **IVC** (preventive) |

The product concurrency mechanism was **not** changed: the failure was in the
test's timing assumption. No assertion was weakened.

## 4. Reproducible stability evidence

| Suite | Repetitions | Passed |
| --- | --- | --- |
| `distributed-concurrency.multiprocess` | 10 | 10 |
| `bulk-claim.multiprocess` | 10 | 10 |
| `distributed-rate-limiter.multiprocess` | 10 | 10 |
| `authorization-invalidation.multiprocess` | 10 | 10 |
| **Total** | **40** | **40** |

Integral PostgreSQL runs: **2/2 green** (table in §32). Details:
`INFRASTRUCTURE_STABILITY_REPORT.md`.

## 5. Original 2.7A confirmed defects (SI-01 … SI-12)

Status is what the effective code and tests show today, not what a later
document asserted.

| ID | Finding | Sev. | State | Checkpoint | Code | Test evidence | Containment / residual |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SI-01 | Bulk jobs/items unowned, no per-item tenant authorization | High (precondition) | **IV** for tenant bulk; legacy contained | 2.7F, 2.7H | `conversation-bulk.repository.ts`, `tenant-bulk-action.service.ts` | `tenant-bulk-actions.postgres` (25 bulk tests), `bulk-claim.multiprocess` ×10, `bulk-fairness.postgres` | Tenant route requires context; historical worker refuses private rows. Bot operations remain blocked (2.8) |
| SI-02 | Inbox polling bypasses parking | Medium | **IV** | 2.7B | `inbox-processor.service.ts`, inbound execution boundary | `inbox-execution-parity.postgres` (13) | Tasks, polling, batching, lease recovery share one policy |
| SI-03 | Access token not checked against session | Medium | **IV** | 2.7E | `require-active-session.middleware.ts` | `require-active-session.test` (10), `authorization-invalidation.postgres` | Fail closed 503 on DB failure; convergence is bounded, not instant |
| SI-04 | Outbound limit per phone only | Medium | **IV** for private outbound; legacy documented | 2.7C | `distributed-rate-limiter.service.ts` | `distributed-rate-limiter.postgres`, multiprocess ×10 | Historical consumers outside the guarantee are listed in `DISTRIBUTED_RATE_LIMITING.md` |
| SI-05 | No retention | Medium | **PI** | 2.7G | `operational-retention.service.ts`, inbox retention | `retention-maintenance.postgres` (4), `inbox-retention.postgres` (4) | Transport only; commercial/execution evidence protected. Periods blocked (D-RET) |
| SI-06 | Rate-limit counters never pruned (P-006) | Medium | **PI** (handler done, schedule not deployed) | 2.7C/G | `rate-limit-maintenance.service.ts` | `worker-app.test`, maintenance unit tests | P-006 open until a Scheduler job exists |
| SI-07 | Batch-local tenant fairness (C-14) | Medium | **IV** within scope | 2.7D, 2.7H | `fair-work-selector.ts`, `tenant-work-scheduler.service.ts`, `conversation-bulk.repository.ts` | `fair-work-selection.postgres` (9), multiprocess ×10, `bulk-fairness.postgres` | Inbox/realtime fairness still not covered |
| SI-08 | WS revocation heartbeat-bounded; presence per process | Low | **IV** for revocation; presence per-process | 2.7E | `websocket-gateway.service.ts` | `websocket-gateway-invalidation.test` (5), fanout emulator test, `realtime-ingress` 13/13 | No instant revocation claimed |
| SI-09 | Line cache not cross-invalidated | Low | **IV** | 2.7E | `communication-line-cache.service.ts` | `authorization-invalidation.test`, `communication-line-cache.test` | `bypassCache` preserved on sensitive paths |
| SI-10 | No operator revoke / audited uncertain recovery | Low | **BL** | 2.7G | campaign guard, recovery doc | `JOB_RECOVERY_AND_RECONCILIATION.md` §7 | Uncertain quarantined, never auto-resent; no arbitrary "mark delivered" |
| SI-11 | Rejected attempts counted; app clock | Low | **IV** | 2.7C | `distributed-rate-limiter.service.ts` | rate-limiter suites | DB clock, admitted-work semantics, persisted capacity `LEAST` |
| SI-12 | ExportJob has no tenant owner | Low | **PI** (contained) | 2.7B/F | `export-job.service.ts` | export unit/integration tests | Explicit `platform_admin` classification; unclassified rows never executed; private tenant exports blocked |

## 6. Original eight potential risks

| ID | Risk | State | Evidence / disposition |
| --- | --- | --- | --- |
| PR-01 | Realtime fan-out multiplies notification projection attempts | **Open, cost only** | `Notification.eventId` unique keeps it correct; emulator fanout and realtime ingress pass. Not measured as load |
| PR-02 | A tenant with many lines exceeds a future tenant limit | **Resolved by design** | Tenant dimension exists in the token bucket and semaphore (2.7C/D) |
| PR-03 | Campaign preparation unbounded per request | **Resolved by admission** | `OutboxAdmissionService` caps per-tenant pending work atomically with the intent (`outbox-admission.postgres`) |
| PR-04 | `lockedBy = worker-${pid}` not a unique instance id | **Discarded by evidence** | `lockedBy` is diagnostic; exclusion uses row state + lease/attempt token; multiprocess tests pass |
| PR-05 | Notification recipient stale after reassignment | **Discarded by evidence** | `TenantNotificationService.ownedWhere` requires the ticket to be currently assigned to the reader |
| PR-06 | Pub/Sub ordering / dead-letter policy external | **Open external** | Deployment review item; consumers do not rely on ordering |
| PR-07 | Media orphan objects after race | **PI** | `OrphanObjectCleanupService` with generation precondition and pre-delete reference refresh, but **no runtime wiring**: effective deletion is disabled. Historical public namespace protected |
| PR-10 | No external metrics backend or alerting | **PI** | Structured logger + bounded operational metrics contract; no Prometheus/OTel backend added |

## 7. Later findings (2.7B–H)

| Finding | Class | State | Evidence |
| --- | --- | --- | --- |
| Inbox polling capability bypass | Confirmed defect | Corrected | `inbox-execution-parity.postgres` |
| Inbox claim despite a live lease | Confirmed defect | Corrected (claim excludes live `processing` leases) | same suite ("two workers never process the same event twice") |
| Incompatible token-bucket configurations | Confirmed defect | Corrected: persisted effective config, `LEAST` only | `distributed-rate-limiter.postgres` |
| Invalidation cursor skips late commits | Confirmed defect | Corrected by holdback + bounded tail recheck; residual bound documented | `authorization-invalidation.late-commit.postgres` (3) |
| Admin password change did not revoke sessions | Confirmed defect | Corrected | `admin-password-session-revocation.postgres` |
| `claimedAt` as a fence | Confirmed defect | Corrected: random `attempt_token` (migration 88) | `tenant-bulk-actions.postgres` |
| Dynamic `close_tickets` target | Confirmed defect | Corrected: target persisted before the effect | `tenant-bulk-actions.postgres` |
| Bulk send ignores commercial exclusions | Confirmed defect | Corrected for registered `CampaignExclusion` | `tenant-bulk-actions.postgres` |
| Export actor not revalidated | Confirmed defect | Corrected at worker and credential issuance | `export-processor.service.test`, `export.routes.test` |
| Export URL TTL unjustified | Limitation | Bounded and configurable (15 min default), single-use download token; signed URL is not single use | `EXPORT_ISOLATION_AND_DOWNLOAD_AUTHORIZATION.md` |
| Bulk fairness residual | Confirmed limitation | **Corrected in 2.7H**: 150/0/0 → 50/50/50 | `bulk-fairness.postgres` |
| Multiprocess and teardown incidents | Harness | Corrected / hardened | `INFRASTRUCTURE_STABILITY_REPORT.md` |

Hypotheses were not promoted to vulnerabilities: no finding above was declared
confirmed without a failing test or direct code evidence.

## 8. Transversal ownership audit (PostgreSQL, direct SQL where needed)

| Model | Ownership | Mechanism | Gap / containment |
| --- | --- | --- | --- |
| `InboxEvent` | Derived from persisted line/tenant | `tenant_id` nullable for the historical partition; owner resolved from the line | No payload-based ownership |
| `OutboxEvent` | Explicit for private, NULL historical | `tenant_id`, composite FK to line/tenant, partial idempotency indexes | Historical partition contained |
| `RealtimeOutboxEvent` | Explicit/derived | `tenant_id`, conversation id | Historical events contained |
| `AuthorizationInvalidationEvent` | Subject + optional tenant | Closed subject catalog, immutable subject id | Platform subjects have no tenant by design |
| `CampaignExecution` | Explicit | `tenant_id` NOT NULL, FK, unique `(tenant, campaign)` and `(tenant, idempotency)` | None |
| `CampaignRecipient` | Derived through campaign/execution | FK to execution; trigger requires same campaign | No standalone tenant id (by design) |
| `ConversationBulkJob` | Explicit tenant + membership | `tenant_id`, composite membership FK, immutability triggers | Legacy NULL partition |
| `ConversationBulkItem` | Derived through owned job | FK to job; per-item reauthorization | Claim scope is infrastructure-only |
| `ExportJob` | Platform-admin classification | `authorization_kind`, requested-by user | No tenant owner; private exports blocked |
| `Attachment` / `CampaignAttachment` | Explicit tenant | `tenant_id`, storage namespace, FKs | Historical public namespace protected |
| `Notification` | Explicit tenant + recipient | FK tenant, read path revalidates assignment | Presence of old rows harmless |
| `TemplateStatusEvent` | Explicit tenant | `tenant_id` | None |
| `RateLimitBucket` | Coordination only | Key includes policy/dimension | Not an authorization source |
| `ConcurrencyResource` / `Lease` | Coordination only | Token + holder fence, DB clock | Not an authorization source |
| `TenantWorkScheduler` | Coordination only | PK tenant, durable cursor | Not an authorization source |

No `tenantId` was added indiscriminately: derived owners keep their derivation.

## 9. Durable job context and authorization

| Requirement | State | Evidence |
| --- | --- | --- |
| A structurally valid context does not grant authority | **IV** | Branded constructors + closed operation catalog + unit tests |
| A manipulated payload cannot change the owner | **IV** | `inbox-execution-parity` payload test; scoped repositories merge scope last |
| Infrastructure has no universal commercial privilege | **IV** | Closed catalog; infrastructure scopes limited to claim/maintenance |
| `verified-tenant` does not replace permissions | **IV** | `tenant-bulk-actions` permission tests; scope asserts permission |
| Historical work cannot reach private rows | **IV** | `bulk-actions.postgres` historical containment; inbox private-never-historical |
| Workers rebuild authorization from persisted rows | **IV** | Per-item authority reload in bulk; outbox revalidation; session policy |
| Revoked actors produce no new effects | **IV** | Bulk revocation tests; export actor revalidation |
| Session revocation ≠ durable job authorization | **IV** (documented) | `SESSION_REVOCATION_AND_HTTP_AUTHORIZATION.md` §6 |

## 10. Inbox

| Requirement | State | Evidence |
| --- | --- | --- |
| Authorization parity Cloud Tasks / polling / batch / recovery | **IV** | `inbox-execution-parity.postgres` (13) |
| Suspended tenant produces no operational effect | **IV** | same suite |
| Disabled capability produces no effect | **IV** | same suite |
| Foreign line rejected | **IV** | messaging isolation + inbound capability tests |
| Private event never falls back to historical | **IV** | same suite |
| Authentic event preserved, no duplication | **IV** | two-worker test, batch window tests |
| Parked events do not monopolize polling | **IV** | backoff test: no retry-budget consumption, no busy loop |
| Retention does not delete needed events | **IV** | `inbox-retention.postgres` (4) |
| Inbound messages vs delivery receipts distinguished | **IV** | `event-visibility.postgres`, message status tests |

## 11. Outbox, fencing and failure points

| Failure point | Guarantee | State |
| --- | --- | --- |
| Before claim | No effect; row remains pending | **IV** |
| After claim, before budget | Lease recovery; no send | **IV** |
| After budget, before slots | Budget is time-refilled; intent deferred, not lost | **IV** |
| After slots, before provider | Lease expiry; no send; slot reclaimed | **IV** |
| Provider accepted, persistence failed | `uncertain` (attempt recorded, no wamid) → quarantined, never auto-resent | **IV** |
| Timeout / crash / lease lost | Stale attempt cannot write (token fence) | **IV** (`outbox-fencing.postgres`) |

No exactly-once external delivery is claimed. The send-attempt fence is written
before the provider call.

## 12. Distributed rate limiting

| Requirement | State | Evidence |
| --- | --- | --- |
| Line and tenant budget | **IV** | `distributed-rate-limiter.postgres` |
| Key identity | **IV** | Key pattern + persisted dimensions |
| Multidimensional atomic acquisition | **IV** | Deterministic lock order; denial rolls back |
| PostgreSQL clock | **IV** | `clock_timestamp()` captured once; skewed child clock test |
| No negative balance / no partial consumption on denial | **IV** | Unit + PostgreSQL tests |
| Incompatible configuration | **IV** | `LEAST` persisted capacity |
| Restart | **IV** | Multiprocess restart test |
| Cleanup | **IV** (conditional delete) | `rate-limit-maintenance` tests |
| Retry-after / fail closed | **IV** | RangeErrors and deferred intent |
| Individual + campaign + bulk on the same line | **IV** (campaign shared-budget test; bulk send goes through the same service) | `campaign-execution.postgres` |
| Token bucket is not a strict per-second maximum | Documented | `DISTRIBUTED_RATE_LIMITING.md` |

Historical consumers outside the guarantee are documented; they are not claimed
covered.

## 13. Distributed concurrency

| Requirement | State | Evidence |
| --- | --- | --- |
| Two and four independent processes | **IV** | Semaphore suite + multiprocess ×10 |
| Global, tenant, line slots | **IV** | `distributed-semaphore.postgres` |
| Multidimensional acquisition, no partial lease | **IV** | same suite |
| Duplicate holder | **IV** | same suite |
| Renew / release / expiry / obsolete token | **IV** | same suite |
| Crash / restart | **IV** | Restart observes persisted leases |
| PostgreSQL failure | **IV** | `ConcurrencyCoordinationError` → fail closed |
| Valid slots vs local in-flight vs external possibly-in-flight | Documented | Expiry is not proof the external request finished; TTL conservative |
| Fencing and quarantine preserved | **IV** | Token-fenced writes, uncertain quarantine |

Multiprocess evidence: persisted active leases = capacity (2) in all 10 runs,
never above.

## 14. Outbound fairness (SI-07 / C-14)

TenantWorkScheduler + FairWorkSelector: durable round-robin cursor, per-tenant
advisory try-lock, deferral with `GREATEST`, bounded backoff. Ten multiprocess
runs: selections 39–69, minimum share 0.315–0.333, p95 40.94–49.92 ms. No tenant
was absent. This is fairness for the tested scenario, not a universal bound.

## 15. Bulk fairness (mandatory 2.7H point)

| Property | Before | After |
| --- | --- | --- |
| Claim distribution (A/B/C = 180/150/50 items, 30 rounds × 5) | 150 / 0 / 0 | 50 / 50 / 50 |
| First service round | 1 / never / never | 1 / 2 / 3 |
| Oldest item age | grows unbounded for B/C | bounded by one rotation |

Correction: reuse `tenant_work_scheduler` in the claim ordering and upsert the
cursor in the same SQL statement. No parallel scheduler, no commercial weights.
Ownership, per-item authorization, idempotency and attempt fencing are
unchanged (25 bulk tests green, including multiprocess claim). Scaled 10x from
the brief's 1800/150/50 and documented.

## 16. Fairness between work classes

| Requirement | State | Evidence / limit |
| --- | --- | --- |
| Individual vs campaign vs bulk, same tenant/line | **PI** | Shared bucket, semaphore and cursor; no strict class priority. Within a tenant the outbox serves by age, so a large campaign backlog delays newer individual messages but does not starve them. No sustained mixed-load experiment was executed |
| No unlimited strict priority | **IV** | No class priority exists |
| Different lines of one tenant | **IV** | Tenant budget shared, line slots independent |

The selector is **not** claimed to guarantee class fairness beyond the shared
budget and rotation.

## 17. Backpressure

| Requirement | State | Evidence |
| --- | --- | --- |
| Atomic admission | **IV** | `outbox-admission.postgres`: advisory lock + derived count in the producer transaction |
| Accepted work is not lost | **IV** | Rejection rolls back; no counter to repair |
| No duplicated intent | **IV** | Idempotency anchor on message + outbox key |
| Normal deferral does not consume provider error budget | **IV** | Rate/concurrency deferrals do not increment provider retryCount |
| No uncertain state without an external attempt | **IV** | Uncertain requires a recorded send attempt |
| No aggressive busy loop | **IV** | Poll interval + bounded parking backoff |
| Owners and actors preserved | **IV** | Admission only counts; it does not rewrite ownership |
| Partial campaign preparation | **IV** | Durable resumable intents under the per-tenant cap |

## 18. HTTP sessions (SI-03)

| Case | State | Evidence |
| --- | --- | --- |
| Valid JWT + active session | **IV** | `require-active-session.test` |
| Revoked / expired session, wrong or foreign `sid` | **IV** | same + PostgreSQL suite |
| Logout individual / global | **IV** | `authorization-invalidation` producers |
| Refresh rotation | **IV** | Rotation invalidates the old jti |
| Admin password change | **IV** | `admin-password-session-revocation.postgres` |
| Suspended user | **IV** | HTTP policy test |
| PostgreSQL failure | **IV** | 503 fail closed |
| Revoked session cannot create work or obtain a new signed URL | **IV** | Export routes re-check the session |

Service/provider authentication is preserved (OIDC on internal endpoints is a
transport boundary, separate from user sessions).

## 19. Distributed invalidations

| Requirement | State | Evidence / limit |
| --- | --- | --- |
| Commit and rollback | **IV** | Row written in the mutation transaction |
| Duplicate / out-of-order / delayed events | **IV** | Idempotent handlers re-read state; no snapshot application |
| Lost event | **IVC** | PostgreSQL poller catch-up, heartbeat, TTL, `bypassCache`; bounded convergence |
| Restart | **IV** | Cursor starts at head; revalidation covers downtime |
| Redelivery / relay failure / dead letter | **IV** | Relay retries with backoff; stale `publishing` reclaim |
| Late commit beyond holdback | **Reproduced as residual** | `authorization-invalidation.late-commit.postgres`: holdback catches it; without holdback it is skipped (evidence); bounded tail recheck catches it while inside the depth |
| 30 s holdback + finite recheck guarantee everything | **Not claimed** | Explicitly documented as a bound |
| HTTP / heartbeat / TTL / bypassCache keep security if the event is lost | **IV** | Per-request authority; 60 s WS nominal; 60 s line TTL; sensitive paths bypass |

No additional broker was introduced.

## 20. WebSocket and caches (SI-08 / SI-09)

| Requirement | State | Evidence |
| --- | --- | --- |
| Two real gateways + Pub/Sub emulator | **IV** | `websocket-gateway.adapter.fanout` (real Socket.IO clients, two instances) and `realtime-ingress` "two Socket.IO replicas" 13/13 |
| Session revocation, membership/permission/role change, capability, tenant suspension | **IV** at unit level | `websocket-gateway-invalidation.test` (5) + domain tests |
| No effective private delivery after authorization removal | **IV** for room removal before emit; bounded by heartbeat | Room revalidation; not an instant guarantee |
| Two line-config resolvers, alias invalidation, credential rotation, disabled line, lost event, bypass, no fallback | **IV** | `communication-line-cache.test`, `authorization-invalidation.test` |

The full multi-tenant socket matrix with real clients was not executed; that is
a verification limitation, not a claimed guarantee.

## 21. Bulk actions (SI-01)

| Requirement | State | Evidence |
| --- | --- | --- |
| Mandatory scope, actor and membership | **IV** | `bulk-scope.test`, `tenant-bulk-actions` |
| Job/item ownership, idempotency per tenant | **IV** | Owner-scoped key; migration 87 |
| Per-item authorization | **IV** | Re-read actor/membership/tenant/permission/capability/resource |
| `send_message` via Outbox | **IV** | Exactly one intent test |
| `close_tickets` via TicketService | **IV** | FSM close, foreign ticket untouched |
| Attempt token, lease, recovery, late write | **IV** | Migration 88; multiprocess fence |
| Partial results | **IV** | Per-item terminal states |
| Legacy containment | **IV** | Historical worker refuses private rows |
| Effect persisted but item result lost | **IV** (safe direction) | Lease expiry → `uncertain`, no replay |
| Original ticket closed, new ticket active | **IV** | Persisted target intent |
| Two workers on the same item | **IV** | Multiprocess claim disjoint |
| Revocation during execution | **IV** | Blocked, no resurrection |
| Retry / restart | **IV** | Multiprocess |
| `activate_bot` / `deactivate_bot` | **BL** until 2.8 | Rejected at creation and execution |

## 22. Consent and exclusions

| Requirement | State | Evidence |
| --- | --- | --- |
| Tenant exclusion blocks a pertinent bulk send | **IV** | `tenant-bulk-actions` |
| Exclusion does not affect another tenant with the same phone | **IV** | Tenant-scoped normalized destination |
| Recovery does not bypass the exclusion | **IV** | Trigger/predicate on execution path |
| Exclusion after budget/slot acquisition is respected before send | **IV** for the bulk guard; general outbox path revalidates campaign consent | Guard re-read before effect |
| Uncertain results are not resent | **IV** | Quarantine |

Technical rules are not a consent policy. The absence of an operational opt-out
policy remains a commercial blocker (D-CONSENT, D-OPTOUT).

## 23. Exports (SI-12)

| Requirement | State | Evidence |
| --- | --- | --- |
| Closed administrative dataset | **IV** | Module enum + `platform_admin` classification; global citizen query pinned to historical |
| Contextualized filters | **IV** | Scoped query builders |
| Historical queries without private rows | **IV** | `tenantId = null` pin |
| Actor revoked before / during generation | **IV** | Worker re-reads; token issuance re-reads |
| Authorized download, single-use token, expiry | **IV** | Hashed token, consumed atomically, TTL |
| 15-minute signed URL by default | **IV** | `EXPORT_SIGNED_URL_TTL_MS` default 900 s, bounded |
| No new URL after revocation | **IV** | HTTP session guard |
| Private storage | **IV** | GCS private object path |
| A signed URL is not single use | Documented, **not claimed** | Only the download token is single use |
| Private tenant exports | **BL** | No product contract; no tenant owner |

## 24. Recovery and reconciliation (SI-10)

| Requirement | State |
| --- | --- |
| Original identity preserved | **IV** (attempt token + persisted intent) |
| Local effects verifiable | **IV** |
| Original intentions preserved | **IV** (`result.intent`) |
| Terminal states protected | **IV** |
| Uncertain in quarantine | **IV** |
| Revoked actor gets no new authorization | **IV** |
| Consent/exclusions respected | **IV** for registered exclusions |
| No cross-tenant recovery | **IV** |
| GenericJobAdmin | Not created |
| Arbitrary result marking | Not implemented |
| Uncertain resend | Not enabled |
| Administrative recovery | **BL** pending approved policy; procedure in `JOB_RECOVERY_AND_RECONCILIATION.md` §7 |

## 25. Retention and maintenance (SI-05 / SI-06)

| Requirement | State | Evidence |
| --- | --- | --- |
| Dry-run non-destructive | **IV** | `retention-maintenance.postgres` |
| Selection by state and age | **IV** | State-specific predicates |
| Protected references | **IV** | Campaign-linked and uncertain evidence excluded |
| Predicate revalidated on delete | **IV** | `deleteMany` re-applies the full `where` |
| Bounded batches | **IV** | `batchSize` × `maxBatches` |
| Two concurrent runs | **IV** | Duplicate work only, never harmful deletion |
| Worker active + cleaner concurrent | **IV** | Conditional delete on observed state |
| Crash / retry | **IV** | Idempotent |
| Protected states: uncertain, pending, locked, valid holds, partially consumed buckets | **IV** | Tests + conditional bucket delete |

### 25.1 Idempotency after cleanup

| Scenario | Analysis | State |
| --- | --- | --- |
| Outbound intent completes → retention deletes the sent outbox row → same request repeats | `messages.idempotency_key` is retained and unique; the replay finds the message, then requires the outbox row and fails with `409 OUTBOUND_INTENT_INCONSISTENT`. No second intent or send is created | **IV** (safe conflict, not silent success) |
| Inbox | Terminal processed rows only; duplicate webhook after purge re-enters idempotent ingestion anchored on wamid/message identity | **IVC**: retention periods must stay below provider redelivery windows |
| Realtime outbox | Projections are idempotent; a lost duplicate is harmless | **IV** |
| Bulk | Bulk jobs/items are not eligible for retention | **IV** |
| Duplicate receipts | Status projection is monotonic and keyed by wamid; a duplicate cannot regress or duplicate the message | **IV** |

No unique evidence needed to recognize a previous effect is deleted by these
policies; the message row (the tombstone for outbound) is never deleted.

### 25.2 Scheduled maintenance

Handlers exist and are locally tested (`/tasks/cron/cleanup-rate-limits`,
`/tasks/cron/retention-maintenance`), protected by private Cloud Run ingress +
IAM/OIDC at the platform layer. No Scheduler job exists in the repository, so
nothing runs automatically in production. Documenting a configuration is not a
deployed Scheduler. See `DATA_RETENTION_AND_MAINTENANCE.md` §5.

## 26. Storage orphan objects

| Requirement | State | Evidence |
| --- | --- | --- |
| Owned referenced object | **IV** | Protected |
| Foreign / historical public / manipulated namespace | **IV** | Protected / rejected |
| Active upload, age unknown, too young | **IV** | In-flight and minimum-age guard |
| Failed compensation | **IV** | Object stays; next run deletes |
| Replaced object | **IV** | Generation precondition |
| Storage failure | **IV** | Reported, evidence kept |
| Dry-run / repeated deletion | **IV** | No destructive op in dry-run; repeat safe |
| Adversarial interleaving (reference created after inventory, before delete) | **IV only when `refreshReferences` is provided** | Unit test "rechecks references immediately before deleting" |
| Runtime wiring | **None** | Effective deletion is disabled in production; ambiguous cases cannot be deleted |

A generation precondition protects against replacement, not against a
concurrent new PostgreSQL reference; that is why runtime deletion remains
unwired.

## 27. Observability

| Layer | State |
| --- | --- |
| Structured logging contract (bounded labels, truncation, no secrets/phones/bodies) | **IV** (`operational-observability.ts`, unit tests) |
| Consumers actually instrumented | **PI**: inbox, outbox, realtime, invalidation, retention, rate limit, bulk have boundary logs/counters; not every path |
| Derived metrics | **PI**: counters/gauges/histograms through the contract, no external backend |
| Alerts proposed | Documented only |
| Alerts configured | **None** |
| Correlation ID, job ID, tenant, operation, state, duration, attempt, defer reason, result | **PI**: present in the instrumented boundaries; not a uniform schema on every log |

No new observability platform was introduced.

## 28. Load and performance (summary)

Full design, scenario matrix and metrics: `INFRASTRUCTURE_LOAD_TEST_REPORT.md`.

- Rate limiter: 1/2/4 processes, 50/100/200 requests, all admitted exactly once
  per budget, p50 1.6–2.6 ms, p95 2.9–19.9 ms across 10 runs.
- Semaphore: max persisted occupancy 2/2 in every run; p95 53–82 ms.
- Fair selection: min share 0.315–0.333; p95 41–50 ms.
- Bulk fairness: 150/0/0 → 50/50/50.
- Invalidation convergence: p50 733–739 ms, p95 1463–1498 ms.
- No deadlock observed; PostgreSQL connections per process were not
  instrumented.
- Executed scenarios: A (partial), B, D, F, G (partial), H. Not executed as
  sustained load: C, E, I. Impact: capacity and tail-latency confidence only.

## 29. ADR-003 evaluation

Updated with 2.7C–H evidence. PostgreSQL remains the coordination authority for
the tested scope; Redis is not introduced. Re-evaluation would be justified by
sustained p99 > ~250 ms, lock-wait growth with worker count, connection
pressure, a hot single global key, or a materially larger production workload.
No such condition is demonstrated. See ADR-003 §"Phase 2.7E–H validation".

## 30. Internal infrastructure security

| Control | State |
| --- | --- |
| Private Cloud Run ingress + IAM/OIDC on worker routes | **Platform-level, IVC** (code does not re-authenticate; documented) |
| Cloud Tasks / Scheduler caller identity | **PE** in the repository (RB-IDENTITY) |
| Payload validation (strict Zod, UUID, bounded body) | **IV** (`taskBodySchema`, `batchTaskBodySchema`) |
| Closed operation catalog | **IV** (durable context) |
| Persisted ownership, no credentials in payloads | **IV** |
| An authenticated internal caller cannot choose arbitrary destructive operations | **IV** for the app routes (fixed operation per route); platform IAM must still be least-privilege |

Transport authentication is not effect authorization: the task id selects a row, and the worker re-reads ownership and revalidates before the effect.

## 31. Legacy containment

Historical messaging, campaigns, templates, bulk, administrative exports,
direct Prisma queries, raw SQL, workers, pollers, reconcilers and AI paths were
inventoried in earlier phases. Within the tested private paths, access by UUID,
phone, wamid, job id, idempotency key, WABA or manipulated payload is denied or
contained. Historical consumers outside the new coordination are explicitly
documented (inbox/realtime fairness, campaign poller, AI paths); universal
coverage is **not** claimed.

## 32. Migrations

| Check | Result |
| --- | --- |
| Fresh full migration | **IV**: every PostgreSQL run creates a fresh DB and applies all 89 migrations |
| Real upgrade from a previous schema | **IV**: `campaign-tenant-upgrade`, `durable-job-upgrade`, `fairness-upgrade`, `rate-limit-upgrade` |
| Historical fixtures preserved | **IV** in the upgrade suites |
| Immutability | **IV**: no previously applied migration was modified in 2.7H |
| Integrity | **IV**: Prisma validate passes |
| New grants / capabilities / automatic backfill | None added in 2.7H |

No new migration was created in 2.7H.

## 33. Integral regression record

| Command | Exit | Suites | Passed | Failed | Skipped | Duration | Observation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `prisma validate` | 0 | — | — | — | — | — | Schema valid |
| `prisma generate` | 0 | — | — | — | — | 578 ms | Client v5.22.0 |
| Fresh migration (per PG run) | 0 | 89 migrations | — | — | — | in run | Disposable DB only |
| Real upgrade suites | 0 | 4 | included | 0 | 0 | in PG runs | From previous schemas |
| Backend typecheck | 0 | — | — | — | — | — | `tsc --noEmit` |
| Backend test typecheck | 0 | — | — | — | — | — | `tsconfig.test.json` |
| Backend lint | 0 | — | — | — | — | — | 0 errors, 3 pre-existing warnings |
| Backend build | 0 | — | — | — | — | — | `tsc` + runtime assets |
| Unit/integration (with Pub/Sub emulator) | 0 | 207 | 2029 | 0 | 0 | in log | Includes real fanout |
| PostgreSQL integral run 1 | 0 | 57 | 697 | 0 | 1 | 423.7 s | Pre-2.7H-new-suite |
| PostgreSQL integral run 2 | 0 | 58 | 699 | 0 | 1 | 129.6 s | Includes bulk-fairness |
| Multiprocess repetitions | 0 | 40 runs | 40 | 0 | 0 | ~10 min | 4 suites × 10 |
| Pub/Sub emulator (realtime ingress, conditional test) | 0 | 1 | 13 | 0 | 0 | 3.6 s | Two Socket.IO replicas |
| Frontend tests (structure + vitest) | 0 | 111 files | 674 | 0 | 0 | in log | Baseline preserved |
| Frontend typecheck | 0 | — | — | — | — | — | |
| Frontend build | 0 | — | — | — | — | 6.4 s compile | Next.js production build |

Domain suites included in the PostgreSQL runs: auth/sessions, TenantContext,
RBAC, CRM, tickets, messaging, campaigns, templates, media, inbox, outbox,
realtime, bulk, exports, rate limiting, semaphores, fairness, backpressure,
recovery, retention, storage fake and observability. The single skipped test in
each PG run is the emulator-conditional case in `realtime-ingress`, executed
separately with the emulator (13/13).

## 34. Modified files and Git review

`git status --short` at the end of the phase: 95 modified tracked files + the
untracked Phase 2.7 migrations, tests, documentation and `docker_nuke.sh`.
Classification:

| Class | Examples |
| --- | --- |
| Phase 2.7 code | services, repositories, middlewares, controllers, routes, worker/server, schema |
| Migrations | 82–88 (new directories, untracked) |
| Tests | new PostgreSQL/unit suites, modified existing suites |
| Documentation | multi-tenancy docs, ADRs, odd task and acceptance records |
| Personal/foreign | `docker_nuke.sh`, `.atl` skill-registry cache files |

Proposed local consolidation (not executed, needs explicit authorization):
group by work unit (migrations, infrastructure code, domain code, tests, docs),
never `git add .`, and keep `docker_nuke.sh` and `.atl` personal files out.
No secret is included in this report.

## 35. Independent review

The accumulated package (2.1–2.4, 2.5A–G, 2.6A–H, 2.7A–H) is listed in
`INDEPENDENT_SECURITY_REVIEW.md`. No independent reviewer or external agent is
available in this environment; a self-audit is **not** presented as an
independent review. Commercial authorization therefore remains blocked
(D-REVIEW).

## 36. Contracts for Phase 2.8

Documented only in `AI_WORKFLOW_INFRASTRUCTURE_HANDOFF.md`: existing contracts
(tenant context, durable job context with `ai` reserved, outbox, rate limiter,
semaphore, fairness cursor, invalidation, revocation, attempt fencing,
quarantine, observability) versus future ones (AI run ownership, per-tool
authorization, AI quotas, run revocation, document/browser execution ownership,
handover, multicotizador, WhatsApp result delivery). The AI agent is not a
global privileged user, and `infrastructure` is not reusable as commercial
authorization. No AI tool is enabled on private resources in this phase.

## 37. Rollout conditions

Consolidated in `COMMERCIAL_ROLLOUT_BLOCKERS.md` with ID, origin, risk,
containment, required owner, pending decision, destination phase, acceptance
criterion and whether it blocks rollout. Technical acceptance does not lift
those blockers.

## 38. Five independent verdicts

### A. Functional implementation of the infrastructure mechanisms

**APPROVED WITH EXPLICIT CONDITIONS.** Ownership, authorization, idempotency,
fencing, rate limiting, concurrency, fairness, invalidation, revocation, bulk,
retention and recovery mechanisms are implemented and verified within their
documented scope. Conditions: SI-05 remains partial, SI-10 blocked, Inbox and
realtime fairness are not covered, and convergence bounds are not instant
guarantees.

### B. Technical acceptance of Phase 2.7

**APPROVED WITH EXPLICIT CONDITIONS.** Two integral PostgreSQL runs, 2029
unit/integration tests, 40/40 multiprocess repetitions, frontend and static
gates are green; no critical concurrency defect remains open. Conditions: the
load evidence is bounded and local, and the residual risks in §5–§7 remain
tracked.

### C. Performance acceptance

**APPROVED WITH EXPLICIT CONDITIONS.** The executed experiments show bounded
latency and correct capacity behavior on this hardware. They do **not**
certify production capacity: sustained mixed load (C), sustained backpressure
(E) and crash-under-load (I) were not executed. No SLA is claimed.

### D. Continuation toward Phase 2.8

**APPROVED WITH EXPLICIT CONDITIONS.** The existing infrastructure contracts are
sufficient to begin the isolation design for AI agents and workflows. Conditions:
2.8A must be design-first, define AI run ownership and per-tool authorization,
and must not enable any tool on private tenant resources until its own matrix is
tested. No AI feature is authorized by this verdict.

### E. Commercial authorization

**BLOCKED BY INSUFFICIENT EVIDENCE.** No independent review, no approved consent
or opt-out policy, no approved retention periods, no production Scheduler or
service identities, no production capacity plan, and open recovery/export/bot
decisions. No tenant may be enabled.

## 39. Recommendation for Phase 2.8A

Start with a **design-only** checkpoint: AI run ownership model, tool
authorization matrix (per call, never per run only), quota dimensions, run
revocation and uncertain-effect recovery policy, and evidence requirements.
Reuse `TenantContext`, `DurableJobContext(kind: 'ai')` as a label (never a
grant), the outbox/rate-limit/semaphore chain and attempt fencing. First
implementation after the design should be a single private-resource tool with a
test matrix equivalent to `tenant-bulk-actions.postgres.test.ts`. Commercial
rollout stays blocked independently of 2.8 progress.
