# Campaign domain final acceptance (Phase 2.6H)

Status: **verification and defect closure only.** No functional expansion, no
tenant enabled, no real WhatsApp send, no Meta production account, no bucket or
ACL change, no commit or deployment. `TENANT_OUTBOUND_MESSAGING_ENABLED` stays
`false` in the real configuration.

Phase 2.7 was **not** started. This document closes the campaign domain with
verifiable evidence, keeps unsafe paths blocked and moves cross-cutting
responsibilities to the Phase 2.7 registry.

## 1. Repository state (recovered, not assumed)

| Item | Verified value |
| --- | --- |
| Branch | `develop` |
| HEAD | `7226a1d697ecf69b036a1068ad9f0866f33fcdc9` (`refactor(frontend): relocate register form under registro`) |
| Commits ahead of `origin/develop` | 16 |
| Working tree | 44 modified, 16 untracked, 0 staged, 0 deleted |
| `git diff --check` | clean (no whitespace errors) |
| Prisma models / enums | 68 / 42 |
| Migration directories | 83 |
| Last migration | `00000000000082_campaign_execution_and_outbox_intents` |
| Real gate | `TENANT_OUTBOUND_MESSAGING_ENABLED=false` |

No local change was discarded. This phase modified the campaign execution guard
and its PostgreSQL test (see §6) and added documentation only elsewhere.

## 2. Validation gate (executed in this phase)

All PostgreSQL runs used the disposable database created by
`postgres-global-setup.js` (or a per-suite isolated database); the shared
development database was never migrated.

| Check | Command | Result |
| --- | --- | --- |
| Prisma validate | `npx prisma validate` | PASS |
| Prisma generate | `npx prisma generate` | PASS |
| Fresh migration | global setup `prisma migrate deploy` on an empty DB | PASS (every PostgreSQL run) |
| Upgrade migration | `campaign-tenant-upgrade.postgres.test.ts` | PASS |
| Backend typecheck | `pnpm typecheck` | PASS |
| Backend test typecheck | `pnpm typecheck:test` | PASS |
| Backend lint | `pnpm lint` | 0 errors, 3 pre-existing warnings (`department.repository.ts`) |
| Backend build | `pnpm build` | PASS |
| Unit suite | `pnpm test` | 196 suites passed, 1 skipped; **1941 passed, 2 skipped** |
| PostgreSQL suite | `pnpm test:postgres` | 39 suites passed; **564 passed, 1 skipped** |
| Pub/Sub fan-out | `websocket-gateway.adapter.fanout.test.ts` with emulator | **2 passed** |
| Pub/Sub ingress | `realtime-ingress.postgres.test.ts` with emulator | **13 passed** |
| Frontend suite | `pnpm test` | 111 files; **673 passed** |
| Frontend typecheck | `pnpm typecheck` | PASS |
| Frontend build | `pnpm build` | PASS |

Campaign-specific PostgreSQL suites included in the 39-suite run:
`campaigns`, `campaign-tenant-integrity`, `campaign-tenant-upgrade`,
`campaign-scoped-repository`, `tenant-campaigns-http`, `campaign-execution`,
`campaign-delivery`, `outbox-fencing`, `tenant-outbound-messaging`,
`tenant-templates-http`, `template-media-ownership`.

The Pub/Sub emulator was started from `docker-compose.dev.yml`
(`pubsub-emulator` + one-shot `pubsub-init`) and the realtime tests ran with
`PUBSUB_EMULATOR_HOST=localhost:8680` and `GOOGLE_CLOUD_PROJECT=nexo-comercial-dev`.
The ingress suite exercises two Socket.IO replicas through real Pub/Sub.

## 3. Original findings matrix (Phase 2.6A)

The 23 original elements were recovered from
[CAMPAIGN_DOMAIN_AUDIT.md §24–25](CAMPAIGN_DOMAIN_AUDIT.md). IDs and original
severity are unchanged; current severity is justified by the effective code.

Status vocabulary: **CORRECTED**, **CONTAINED**, **PENDING**, **DISCARDED BY
EVIDENCE**, **BLOCKED**.

| ID | Original finding | Orig. sev. | Current sev. (justification) | Checkpoint | File / function | Test / evidence | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C-01 | Cross-tenant campaign list/detail by UUID | High | High (unchanged: private data exposure if regressed) | 2.6C/E | `campaign.repository.ts`, `tenant-campaigns.controller.ts` | `campaign-scoped-repository`, `tenant-campaigns-http` (foreign UUID 404) | CORRECTED |
| C-02 | Campaign creation against a foreign line | High | High | 2.6C/E | `campaign.service.ts`, `campaign-scope.ts` | HTTP matrix (line B rejected), `campaign-tenant-integrity` | CORRECTED |
| C-03 | Cross-tenant citizen audience | High | High | 2.6C | `campaign.service.ts` citizen branch, scoped citizen repo | HTTP matrix, `campaign-scoped-repository` | CORRECTED |
| C-04 | Public unowned campaign media | High | High (historical public objects remain) | 2.6D | `campaign-media.service.ts`, `private-tenant-media.store.ts` | `template-media-ownership`, HTTP media matrix | CORRECTED for tenant media; historical public objects documented |
| C-05 | Send without gate/capability/tenant/membership | High | High | 2.6F/H | `campaign-execution.service.ts`, `campaign-execution.guard.ts`, `outbox-processor.service.ts` | `campaign-execution` (30), `outbox-fencing` | CORRECTED |
| C-06 | Tenant campaign projected into historical conversation | High | High | 2.6C/F | `campaign-message.service.ts` | `campaign-scoped-repository`, execution suites | CONTAINED (fails closed for private campaigns) |
| C-07 | Stale credential / deactivated line | Medium | Medium | 2.6D/F | `outbox-processor.service.ts` (`bypassCache: true`), guard line read | code + `outbox-fencing` | CORRECTED |
| C-08 | Delivery status applied to wrong campaign | Medium | Medium | 2.6G | `campaign-delivery.ts`, `delivery-status.service.ts` | `campaign-delivery` | CORRECTED (wamid + tenant + line correlation) |
| C-09 | Dangling attachment creator/line/template refs | Medium | Medium | 2.6B | migration 78, `campaign-tenant-integrity` | `campaign-tenant-integrity` | CORRECTED |
| C-10 | Global idempotency index | Medium | Medium | 2.6B/C | migrations 79, 82 | `campaign-tenant-integrity`, execution concurrency | CORRECTED |
| C-11 | Template ops on a foreign line/WABA | Medium | Medium | 2.6D/E | `template-management.service.ts`, `tenant-templates.routes.ts` | `tenant-templates-http` | CORRECTED |
| C-12 | Template status stream cross-company | Medium | Medium | 2.6D/E | `tenant-templates.routes.ts` | `tenant-templates-http` (409 `TEMPLATE_OPERATION_BLOCKED`) | CONTAINED (private stream blocked) |
| C-13 | `message_id` not linked to Message | Medium | Medium | 2.6B/G | migration 78 wamid trigger, `campaign-delivery.ts` | `campaign-delivery`, `campaign-tenant-integrity` | CONTAINED (agreement when a projection exists) |
| C-14 | No per-tenant fairness | Medium | Medium | 2.6F | `campaign-worker.service.ts`, poller | none (load/fairness pending) | PENDING (Phase 2.7) |
| C-15 | Cross-tenant attachment reuse without Message | Medium | Medium | 2.6D | `message.service.ts`, `private-tenant-media.store.ts` | `template-media-ownership` | CORRECTED |
| C-16 | No opt-out / pre-send eligibility | Medium | Medium | 2.6F | `campaign-eligibility.service.ts`, `campaign_exclusions` | `campaign-eligibility` (unit), `campaign-execution` | CORRECTED |
| C-17 | Uncertain dispatch without attempt token | Low | Low | 2.6F/G | `outbox-processor.service.ts` (`send_attempt_token`), `campaign-delivery.ts` | `campaign-execution`, `outbox-fencing` | CORRECTED |
| P-01 | Meta status of line A applied to campaign B | Potential | Low (correlation now requires wamid + tenant + line; line unique index) | 2.6G | `campaign-delivery.ts` | `campaign-delivery` | DISCARDED BY EVIDENCE (residual: shared provider identifiers are global) |
| P-02 | Public media URL guessed by a third party | Potential | Low for tenant media; **still real for historical public objects** | 2.6D | private store | `template-media-ownership` | DISCARDED for tenant media; historical bucket policy unchanged |
| P-03 | WABA shared by two companies | Potential | Low | 2.6D | `waba_ownerships`, migration 80/81 | `campaign-tenant-integrity`, `tenant-templates-http` | CONTAINED (a shared WABA cannot be privately owned; policy documented) |
| P-04 | Same template name resolves differently after rotation | Potential | Low | 2.6F/H | guard `assertOwnership` + id/language recheck | `campaign-execution` | CONTAINED (pre-send template identity recheck); provider evidence still external |
| P-05 | Realtime leak through historical conversation | Potential | Low | 2.6G | `realtime-event.contracts.ts`, gateway campaign room | `websocket-gateway-campaign-rooms`, delivery suite | CONTAINED (campaign room is tenant-scoped; historical stays platform) |
| P-006 | Rate-limit counter growth / DB pressure | Potential | Low | 2.6F | `PostgresRateLimiter` | none (load test pending) | PENDING (Phase 2.7) |

Original severity distribution (unchanged): 6 High (C-01…C-06), 10 Medium
(C-07…C-16), 1 Low (C-17). No new Critical was found.

## 4. Later findings (2.6B–2.6G)

| # | Finding | Confirmed | Corrected | Verified |
| --- | --- | --- | --- | --- |
| L-01 | Global `(created_by, idempotency_key)` index incompatible with per-tenant idempotency | yes | yes (migration 79) | `campaign-tenant-integrity`, upgrade suite |
| L-02 | Pre-existing line without `WabaOwnership` claimable by another tenant | yes | yes (migration 81) | `campaign-tenant-integrity` |
| L-03 | Concurrent WABA claims | yes | yes (upsert trigger) | `campaign-tenant-integrity` |
| L-04 | Template read scope could persist registry rows / accept a foreign provider id | yes | yes (read/write scopes) | `tenant-templates-http` |
| L-05 | Provider template id already registered to another tenant | yes | yes (scoped registry) | `tenant-templates-http` |
| L-06 | Cross-tenant attachment reuse without `Message` | yes | yes (2.6D) | `template-media-ownership` |
| L-07 | Storage compensation leaving orphans | yes | partial (exact object deletion; concurrent upload loser is a documented orphan) | media suites + code |
| L-08 | Concurrent execution preparation | yes | yes (unique execution + replay) | `campaign-execution` concurrency test |
| L-09 | Missing private delivery projection | yes | yes (2.6G) | `campaign-delivery` |
| L-10 | Authorization window during media materialization | yes (campaign/messaging capability and global gate were not re-read) | yes (2.6H, §6) | new barrier test |

## 5. Pre-send revalidation (mandatory priority)

Effective order in `OutboxProcessorService.processTenantEvent`:
1. claim (`claimOutboxEvent`), 2. re-read of the claimed state, 3. send-attempt
fence (`beginSendAttempt`), 4. ownership reconstruction (`loadTenantOwnership`),
5. `CampaignExecutionGuard.prepare` (ownership, execution/recipient state, line,
tenant, actor membership/user/permissions, global gate, capabilities, consent,
template identity/approval, media materialization), 6. final revalidation
(`revalidateBeforeSend`), 7. provider send, 8. token-fenced final transaction.

The fence is taken before the guard so only one execution can cross the external
boundary; every non-send guard outcome releases it (`settleCampaignGuard`), and
every final write is conditional on the attempt token.

Dedicated evidence added in 2.6H
(`campaign-execution.postgres.test.ts`, "final pre-send revalidation window"):
a barrier holds the template lookup open; a **second PostgreSQL connection**
mutates state; the barrier is released; the provider send must not start.
Verified blocked for: `tenant.campaigns.execute` removal,
`tenant.messaging.send` removal, membership suspension, user deactivation,
tenant suspension, consent withdrawal, opt-out exclusion, line deactivation,
execution revocation, campaigns capability, `messaging_outbound` capability,
`messaging_media` capability (media upload barrier) and global gate. A lease
theft test proves the stale worker never finalizes the outbox row or marks the
recipient accepted.

Corrections made in this phase (`campaign-execution.guard.ts`):
- final revalidation now re-reads the global gate and the `campaigns` /
  `messaging_outbound` capabilities;
- campaign media now requires the `messaging_media` capability before upload
  and re-checks it after the upload window.

**Residual, not eliminated:** the provider call is not transactional. A
revocation that lands after the final read but before the HTTP request can still
send one message. Credential rotation is mitigated because the provider resolves
the line with `bypassCache: true` at send time. Template approval is checked
against the provider response before media, not re-fetched after it. The TOCTOU
window is narrowed, not closed, and no exactly-once guarantee is claimed.

## 6. Failure matrix

Mapping of the required scenarios to effective evidence. "Covered" means an
existing PostgreSQL/unit test exercises it; "partial" means the mechanism exists
but the exact scenario is not individually asserted.

| Scenario | Mechanism | Evidence | State |
| --- | --- | --- | --- |
| Crash before claim | no state change; row pending | outbox-fencing | Covered |
| Crash after claim | lease + `lockedAt` recovery | outbox-fencing | Covered |
| Crash before `send_attempted_at` | fence not consumed; retry | outbox-fencing | Covered |
| Crash after attempt recorded | `sendAttemptedAt && !wamid` → uncertain | `campaign-execution` | Covered |
| Crash before starting the send | no external call; retry | execution suite | Covered |
| Provider accepts, persistence fails | wamid checkpoint before final tx; never resend | `campaign-execution` | Covered |
| Incomplete response | missing wamid → uncertain | code + execution suite | Covered |
| Timeout / transport error | uncertain, no auto resend | `outbox-fencing`, code | Covered |
| Definitive rejection | terminal failed | `tenant-outbound-messaging` | Covered |
| Throttling | bounded retry + backoff | unit `campaigns`, outbox | Covered |
| Lease loss | token-fenced writes; `OutboxLeaseLostError` | `outbox-fencing` + new lease test | Covered |
| Late write | conditional `updateMany` | `outbox-fencing` | Covered |
| Media materialization failure | retry, no send | `campaign-execution` | Covered |
| Upload success without persisted media id | `CAMPAIGN_MEDIA_PERSIST_FAILED` retry | code | Partial |
| Revocation during materialization | final revalidation | 2.6H barrier test | Covered |
| Partial preparation failure | `preparing` + replay resumes | `campaign-execution` | Partial (no dedicated crash-injection test) |

State coherence (Campaign, CampaignExecution, CampaignRecipient, OutboxEvent,
Message, MessageStatus) is enforced by migration 82 triggers and by the
token-fenced final transaction. An uncertain recipient never returns to
`pending`.

## 7. Fencing and intent ownership (migration 82)

Verified in `00000000000082_campaign_execution_and_outbox_intents/migration.sql`:

- One execution per campaign: `uq_campaign_executions_tenant_campaign`.
- Tenant-scoped idempotency: `uq_campaign_executions_tenant_idempotency`.
- Composite FKs execution→campaign and execution→line (tenant included).
- `campaign_executions_revocation_consistent` and `_prepared_consistent` checks.
- `campaign_recipients.execution_id` FK + `enforce_campaign_recipient_execution_ownership`
  trigger and an immutability trigger.
- One outbox intent per recipient: `uq_outbox_events_campaign_recipient_id` +
  ownership trigger + campaign-origin immutability trigger.
- `campaign_exclusions` unique `(tenant, channel, identity)`.
- Provider media ownership trigger on `campaign_attachments`.

`send_attempted_at`, `send_attempt_token`, `locked_at` and `locked_by` are
updated only through conditional `updateMany`. No webhook or reconciliation path
clears the fence: delivery projection never touches outbox attempt columns.

## 8. Partial preparation and concurrency

`CampaignExecutionService.prepare` persists intents per recipient and, on a
failure, leaves the execution in `preparing`; a replay with the same key resumes
only recipients without an execution id. The unique execution and the
`(tenant, idempotency)` index prevent duplicate executions. Verified: concurrent
execution produces one execution and one intent; replay returns `replayed`;
manage does not grant execute; execute does not replace `messaging.send`.
A revoked execution is replayed as `revoked` and is never resumed automatically.

## 9. HTTP execution boundary

`tenant-campaigns-http.postgres.test.ts` (real Express + disposable PostgreSQL)
covers: authorized actor 202, manage≠execute, execute without send denied, Owner
without permissions denied, platform admin without membership denied, gate false,
capability disabled, suspended membership/tenant, foreign campaign 404, dual-user
context, replay without duplicate intents, CSV without evidence blocked, and that
HTTP 202 means prepared intents, not delivery. The request never performs an
external send; the worker processes the intents later.

## 10. Consent, opt-out and exclusions

`CampaignEligibilityService` evaluates stored consent, `consentAt` evidence, the
actor attestation, tenant-scoped exclusions and current eligibility. A CSV
recipient without individual evidence is never eligible. Exclusions are looked
up by `(tenant, channel, normalized identity)`, so Tenant A's opt-out cannot
affect Tenant B. A changed phone, withdrawn consent, missing citizen or
cross-tenant citizen is blocked both at preparation and before send.
`consentConfirmedAt` alone is explicitly **not** sufficient evidence.

Semantics and limits: consent is a stored boolean plus a timestamp; there is no
versioned consent record, no proof of the channel, and no legal or Meta-policy
compliance is claimed.

## 11. Operational opt-out registration

Current mechanism: `campaign_exclusions` rows, written only by trusted code or
tests; **there is no tenant HTTP endpoint or UI to register an opt-out**. Who may
register, how it is authorized, how evidence is audited and how unauthorized
deletion is prevented are therefore **not operationally solved**. This is a
commercial blocker, not a technical campaign defect.

## 12. WABA ownership

`waba_ownerships` + upsert trigger (migrations 80–81): one unambiguous owner per
private WABA, same-tenant lines may share it, another tenant or a historical line
cannot claim it, and concurrent claims preserve exclusivity. Historical lines
without a row are protected against cross-tenant claims. No historical owner is
assigned automatically and no cross-tenant shared account was implemented.

## 13. Templates

`TemplateRepositoryScope` is mandatory and separates read/write. External
identity is contextualized by the owning line/WABA; name and language are not
authorization. The pre-send guard re-checks template id, language, approval and
variables against the owning WABA. No PostgreSQL/provider atomicity is assumed;
a partially persisted remote result cannot transfer ownership.

## 14. Media

`Attachment`, `CampaignAttachment`, `PrivateTenantMediaStore` and
`GcsMediaStorage`: private bucket, tenant namespace, signed access, explicit
ownership, immutable owner/line/template, provider media id bound to the line,
and compensation that deletes only the exact created object. Storage keys are
not exposed. Revocation during materialization is covered by §5. Issued signed
URLs keep their documented validity window; historical public objects are not
claimed to be private.

## 15. Delivery states

`campaign-delivery.ts` correlates wamid + tenant + communication line, applies a
monotonic transition matrix, keeps `uncertain` in quarantine, records
append-only milestones and runs inside the message-status transaction.
Duplicate and out-of-order events do not degrade a terminal state. Acceptance is
never presented as delivery. A webhook for another line or tenant cannot update
the recipient.

## 16. Early or unknown receipts

Unknown wamids are not guessed by phone or time proximity. The durable webhook
log stays retryable until the intent exists; exhausted retries remain inspectable
with their error. Not every unknown receipt can be reconciled: the final state
and the operational inspection procedure remain the durable log plus recipient
error codes.

## 17. Reconciliation of uncertain results

An `uncertain` result never returns to `pending`, never releases its fence,
never creates another intent, is never auto-resent, never becomes `delivered`
without evidence and never changes owner. There is no administrative
reconciliation endpoint; no evidence-backed manual reconciliation mechanism was
implemented. The procedure stays: inspect the outbox row, the recipient and the
provider evidence, and decide out-of-band. `platform:admin` cannot substitute
tenant authorization.

## 18. Recovery of revoked executions

A revoked execution is terminal for the current implementation: it is replayed
as `revoked`. There is no audited re-authorization flow that preserves original
intents and the original actor as historical evidence. It is kept **blocked**
rather than implementing a partial product feature. Restoring permissions or
capabilities never resumes it automatically.

## 19. Metrics

`CampaignAnalyticsService` exposes mutually exclusive current buckets and
separate cumulative counts; denominators are explicit, division by zero is
guarded, and the aggregate stays tenant-scoped. Delivered and read are not
summed twice. Processing completion is not delivery completion. No pagination or
export expansion was added.

## 20. Realtime

Campaign events use `tenant:{tenantId}:campaigns` with minimum payloads (no
phone, media or message body). The gateway verifies membership, session,
`tenant.campaigns.read` and the `campaigns` capability, and separates
campaigns from messaging, tickets and templates. `platform:admin` is excluded.
`websocket-gateway-campaign-rooms` and the delivery suite cover room separation.

## 21. Distributed revocation

The heartbeat is nominally 60 s. The Pub/Sub emulator was available and the
distributed realtime tests passed (13 ingress + 2 fan-out). Revocation of a
session, membership, permission, capability or tenant is guaranteed only at the
next revalidation/heartbeat: **revocation is not immediate**. Complete
distributed invalidation belongs to Phase 2.7.

## 22. Template SSE

The private template stream stays blocked with `409 TEMPLATE_OPERATION_BLOCKED`.
No executable harness proves authentication, TenantContext, templates capability,
`tenant.templates.read`, own line/WABA, event ownership, revalidation during the
connection, close on revocation, reconnection and a contextualized
`Last-Event-ID`. Keeping the block is the correct outcome; JWT is never placed in
a query string.

## 23. Distributed limits and fairness

Effective limits: per-process messages/second (`CAMPAIGN_MESSAGES_PER_SECOND`),
a shared per-line per-second counter (`PostgresRateLimiter`), batch size,
per-batch concurrency, per-recipient retry backoff + jitter and `MAX_RECIPIENTS`.
There is **no global or per-tenant fairness**, no backpressure and no quota. Two
workers can exceed the aggregate rate because the counter is per line per
second, not a global token bucket. Row-number fairness alone is not global
fairness. Rate limiting and fairness are formally deferred to Phase 2.7.

## 24. Legacy containment

The legacy `/api/v1/campaigns` and `/api/v1/templates` routes, worker, poller,
reconciler, status webhook, message projection, status stream and analytics are
contained to historical (tenant NULL) rows and never fall back to a tenant-owned
resource. The containment is verified by the campaign PostgreSQL suites and the
documented legacy audit. Historical paths not covered by the global gate remain
documented in `LEGACY_ROUTE_SECURITY_AUDIT.md`.

## 25. Migrations

Migrations 78–82 are additive, never reassign ownership and never backfill.
Fresh migration and the real upgrade path both pass in the disposable database.
No previously applied migration was modified and no `migrate reset`/`db push`
was used.

## 26. Security matrix (38 guarantees)

Every guarantee in the phase brief maps to at least one of: the campaign
PostgreSQL suites (564 tests), the realtime suites, the unit suite (1941 tests)
or the barrier test in §5. Guarantees that are **not** fully demonstrated:
operational opt-out registration (§11), administrative reconciliation (§17),
revoked-execution recovery (§18), global fairness/limits (§23), immediate
distributed revocation (§21) and a real independent review (§27). They are
listed as blocked/pending rather than counted as passed.

## 27. Independent review

**Unavailable.** No independent reviewer exists in this environment, so the
accumulated review package (2.1–2.6H) is prepared but not reviewed. A self-audit
is not an independent review; campaign acceptance and commercial authorization
remain conditionally blocked.

## 28. Frontend

Full suite 111 files / 673 tests passed, typecheck and build passed. HTTP 202 is
not rendered as delivered. Gap: there are **no dedicated frontend tests** for
`tenant-campaigns-api.ts` or `tenant-templates-api.ts` (only typecheck/build and
the general suite); this is recorded as implemented without direct test
verification.

## 29. Residual risks

- TOCTOU between the final revalidation and the provider call (narrowed, not
  eliminated).
- No exactly-once external delivery; uncertain outcomes need manual handling.
- Historical public media objects remain public.
- No global fairness/backpressure/quota.
- Revocation is eventual (heartbeat/revalidation), not immediate.
- No operational opt-out endpoint, reconciliation tool or revoked-execution
  recovery.
- Frontend campaign/template API modules lack dedicated tests.
- Pending load evidence for rate-limit counter growth.

## 30. Phase 2.7 dependency registry

| ID | Problem | Consumer | Risk | Current containment | Existing test | Required guarantee | Acceptance criterion |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D-01 | No distributed rate limiting | worker/poller | Line and global burst | Per-line Postgres counter | none | Global token bucket per tenant/line | Two workers never exceed the configured aggregate |
| D-02 | No global fairness | worker | One tenant monopolizes | Global poll of 10 | none | Weighted fair scheduling | Tenant A cannot starve B under load |
| D-03 | No quotas/backpressure | worker | DB/worker saturation | Batch limits | none | Tenant quotas + backpressure | Queue depth bounds and sheds load |
| D-04 | Eventual revocation | realtime/worker | Revoked access until heartbeat | 60 s heartbeat + per-send revalidation | realtime ingress | Distributed invalidation | Revocation propagates within a documented bound |
| D-05 | Session revocation | realtime | Stale session | heartbeat | realtime ingress | Session deny-list/version | Revoked session closes promptly |
| D-06 | Membership/capability/permission revocation | realtime | Stale authorization | revalidation | campaign-execution | Distributed authorization version | Revocation visible to every instance |
| D-07 | Bulk tenant-aware operations | campaigns/CRM | Partial writes | none | none | Idempotent bulk envelope | Atomic per tenant or resumable |
| D-08 | Generic workers | platform | Coupled workers | per-domain workers | none | Worker ownership/leases | No cross-tenant work stealing |
| D-09 | Event retention | outbox/realtime | Unbounded growth | dead-letter | none | Retention policy | Bounded retention with audit |
| D-10 | Job recovery | outbox | Stuck uncertain work | manual quarantine | campaign-execution | Audited reconciliation | Evidence-based recovery without resend |
| D-11 | Observability | ops | Blind failures | structured logs | none | Metrics + traces | SLO dashboards and alerts |
| D-12 | Multi-instance tests | all | Single-instance assumptions | emulator tests | realtime ingress | Multi-instance harness | Two gateways, two workers, two tenants |

Phase 2.7 was not implemented.

## 31. Verdicts

### A. Functional implementation of campaigns
**APPROVED WITH EXPLICIT CONDITIONS.** Create, list, detail, media, execution
preparation, delivery projection, analytics and campaign realtime meet their
contracts in tests. Conditions: no commercial enablement, no real send, no
Meta production account.

### B. Technical acceptance of Phase 2.6
**APPROVED WITH EXPLICIT CONDITIONS.** Ownership, authorization, integrity,
execution, results and regression are verified by 1941 unit, 564 PostgreSQL, 13
+ 2 distributed realtime and 673 frontend tests, with typecheck/lint/build
passing. Conditions: TOCTOU remains narrowed, not eliminated; no exactly-once;
frontend campaign API modules lack dedicated tests.

### C. Continuation toward Phase 2.7
**APPROVED WITH EXPLICIT CONDITIONS.** The residual risks are corrected or
sufficiently contained to develop transversal infrastructure: every unsafe path
fails closed or parks, and the pending guarantees are registered in §30.

### D. Commercial authorization
**BLOCKED BY INSUFFICIENT EVIDENCE.** Missing: independent review, an operational
opt-out/consent mechanism, distributed limits and fairness, administrative
reconciliation, guaranteed revocation, and a rollout decision. Technical
acceptance is not commercial authorization.

`TENANT_OUTBOUND_MESSAGING_ENABLED` remains `false`. No tenant was enabled.
