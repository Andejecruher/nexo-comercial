# Fail-closed rollout and verification ledger

**Do not market or enable isolated operational workspaces yet.**
Account activation, membership state, tenant state and module enablement are four
separate decisions. Never grant `SUPER_ADMIN` to an owner as a shortcut.

## Checkpoint evidence

| Checkpoint                        | Observed state                                                                                                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh baseline audit              | 60 models / 39 enums / 62 migrations at `4ff5f20`                                                                                                                       |
| Additive membership schema        | Prisma validate and generate succeeded with pinned Prisma 5.22.0                                                                                                        |
| Empty database migration          | Full chain to 63 migrations applied on an explicitly disposable PostgreSQL 16 database; focused suite creates a separate random migrated DB                             |
| Membership RED                    | 3 failures / 1 pass before implementation; missing `tenant_memberships` relation                                                                                        |
| Membership/security GREEN          | 11/11 real PostgreSQL tests after schema, atomic provisioning, owner binding, transaction atomicity and default-deny panel access checks                             |
| Backfill RED                      | Test module could not resolve the not-yet-implemented backfill service; no behavioral verdict at that stage                                                             |
| Backfill GREEN                    | Dry-run and exact-owner CLI apply exercised on a synthetic owner/tenant only                                                                                            |
| Production / real-data backfill   | Not run; no claim about real ownership or data completeness                                                                                                             |
| Prior-schema upgrade              | Baseline 62 migrations applied; synthetic user/tenant/branding seeded; current migration 63 applied; counts unchanged (1/1/1/0) and expected table/FKs/indexes present  |
| RLS                               | Not implemented; no policy or privilege tests performed                                                                                                                 |
| Backend typecheck / lint / build  | All three passed after the final code correction                                                                                                                        |
| Full backend Jest suite           | 180 passed suites, 2 failed, 1 skipped; 1793 passed tests, 10 failed, 2 skipped                                                                                         |
| Baseline comparison of failures   | All 10 reproduced before this change: 6 provisioning-unit and 4 tenant-route integration failures                                                                       |
| Full PostgreSQL suite             | 13/14 suites passed, 83/87 tests passed, 1 skipped; 3 stale tenant-management tests reproduced on a fresh exact 62-migration baseline                                   |
| Frontend baseline                 | Build/typecheck pass; lint, structure test and Vitest fail before any Phase 2 frontend edits                                                                            |
| Independent security verification | Incomplete: verifier setup was repaired and 62-migration proof established, but two verifier launches exhausted runtime usage before behavioral probes; do not claim independent verification |
| Non-independent auth review        | Parent reviewed JWT, global RBAC, permission/scope middleware and route guard usage; 37 auth/authorization/scope Jest tests and 11 PostgreSQL checks passed. Not independent approval. |
| 2.4F outbound/Outbox/worker        | Implemented and technically verified on a disposable PostgreSQL database: unit 183 suites / 1821 tests, PostgreSQL 19 suites / 187 tests. Module availability defaults to off; commercial operation not authorized. |
| 2.4F independent review           | Unavailable (runtime/usage limit). The review performed locally is non-independent. |
| 2.4G media/delivery/realtime      | Implemented and technically verified: send-attempt fence, contextual delivery receipts, realtime owner columns + trigger, tenant-routed dispatch, subscription authorization and 60 s revalidation. Unit 183 suites / 1832 tests; PostgreSQL 20 suites / 195 tests (1 skipped); both typechecks, lint and build pass. Commercial operation still disabled. |
| 2.4G core seed                   | Fixed and verified on a disposable database: `core` seed succeeds and a second run is idempotent (7 departments, no duplicates). |
| 2.4G independent review          | No dedicated security reviewer is available. The review performed locally is non-independent and is not claimed as approval. |

| 2.4I capability enablement        | Implemented and technically verified: persisted `TenantCapability` (migration 71), closed catalog, global-gate precedence, audited `SUPER_ADMIN` administration, enforcement in TenantContext/HTTP/outbound worker/media worker/realtime, tenant-scoped attachment download, frontend workspace transition, fencing residual fixed. Unit 183 suites / 1841 tests; PostgreSQL isolated suites green (2 new). Pub/Sub distributed verification, dedicated media concurrency suite, exhaustive legacy route audit and independent review remain blocked/pending. No tenant enabled. |
| 2.8D.0 workflow architecture      | Design only; no code, schema, migration or flag changed. Produced the authenticated producer design, bounded PostgreSQL engine architecture (ADR-007), ownership/versioning, execution/recovery contract, authorization/trigger policy and security/test matrix. Verified: only `historical_compat` has a production producer; `human_initiated` has none; `AILogger` remains a second `AiRun` writer; no 90→91 upgrade suite exists; `ai_runs.source_message_id` uniqueness limits the MVP to one AI step per execution. Gates, capability and permission remain off/ungranted. |

## Outbound messaging activation gates (2.4F)

Technical implementation is **not** authorization to operate. All of the
following must hold before `TENANT_OUTBOUND_MESSAGING_ENABLED` can be turned on
for a tenant in a real environment:

1. Independent security review completed with no open high/critical finding.
2. Historical ownership strategy decided (backfill stays pending today).
3. `tenant.messaging.send` granted explicitly to the intended tenant roles; the
   Owner does not receive it automatically.
4. A specific tenant and line verified end-to-end with fake provider tests plus
   staging credentials.
5. Delivery/read receipt processing (2.4G) planned so provider acceptance is not
   confused with delivery.
6. Rollback: disable the module flag (new sends stop; queued intents park) and
   keep the outbox rows for reconciliation.

The default is `false` in every environment; checkpoints 2.4G and later are not
started by this work.

## Per-tenant enablement strategy (2.4G recommendation)

The current gate is one server-side boolean (`TENANT_OUTBOUND_MESSAGING_ENABLED`).
A per-tenant switch must stay independent from the global gate, tenant status,
membership and RBAC:

1. Keep the global flag as a kill switch; a tenant can never be enabled while it
   is off.
2. Add an explicit per-tenant capability record (for example
   `TenantModuleCapability(tenantId, module, enabledBy, enabledAt)`) written only
   by platform administration, never by tenant request input.
3. Evaluate: global kill switch **and** per-tenant capability **and** active
   tenant **and** active membership **and** the RBAC permission. Any false value
   denies.
4. Do not introduce commercial plans or billing in this checkpoint.
5. Enable one tenant at a time with recorded evidence, and be able to disable it
   without losing queued intents.

This requires a schema and rollout checkpoint of its own; it is not implemented
in 2.4G and commercial operation remains blocked.

## Documented exposure windows

- Signed media URLs: valid until expiry (15 minutes); no immediate revocation.
- Realtime authorization: revalidated every 60 seconds.
- An uncertain outbound send is never retried automatically; it needs an
  operator reconciliation with an unambiguous provider reference.

The disposable PostgreSQL 16 instance is created specifically for this work;
never let the existing integration-test fallback select an unrelated local database.
Pass an explicit `DATABASE_URL` for the disposable instance. The test helper creates
and drops only its randomly named isolated databases.

## Isolation/security acceptance still pending

Tenant operational roles and same-tenant resource constraints; context-validated
reads/writes/counts/analytics; JWT revocation and refresh checks; worker and webhook
tenant routing; media/export authorization; socket rooms and revocation; AI tools;
frontend workspace switching, cache invalidation and branding reset; platform separation.
None is marked done because membership tests pass.

Phase 2.4G progress: delivery receipts, media worker ownership and durable
realtime ownership/authorization now have tenant-scoped implementation and
tests. Still open: Attachment tenant ownership, signed-URL revocation, frontend
workspace switching, per-tenant enablement, backfill and independent review.

## RLS decision gate

Keep application checks and composite foreign keys regardless of RLS.
Before introducing policies, prove non-owner/non-superuser/non-BYPASSRLS application
roles, distinct migration authority, transaction-local context, pool isolation,
`USING`/`WITH CHECK`, missing-context denial, raw SQL and worker behavior, and
administrative execution paths in real PostgreSQL.
Current global Prisma clients and unscoped SQL/worker paths are not ready for a
safe all-table RLS rollout. No session-persistent tenant setting is introduced.

## Progressive activation

1. Deploy additive structures without changing tenant status or legacy operations.
2. Backfill only confirmed primary-owner memberships, with saved reports.
3. Introduce validated workspace context and scoped RBAC without operational access.
4. Migrate one coherent module including routes, SQL, relations, files and jobs.
5. Require two-company positive and negative tests plus concurrency evidence.
6. Enable only that verified module for explicitly authorized tenants.
7. Contract only after counts, ownership and cross-tenant integrity are validated.

## Phase 2.4I staged rollout

No stage beyond Stage 0 is executed in this checkpoint.

| Stage | Environment | Data | Capabilities | Exit criteria | Rollback |
| --- | --- | --- | --- | --- | --- |
| 0 Development | Disposable | Synthetic | All off | Tests green | n/a |
| 1 Security review | Disposable | Synthetic | All off | Independent review, high/critical closed, full suites | Revert code |
| 2 Staging | Separate | Synthetic | Selective, one tenant | Observability + capability audit verified | Disable capability; global gate off |
| 3 Internal pilot | Authorized test tenant | Synthetic/controlled | Limited | Written authorization + security sign-off | Disable tenant capability; global gate off |
| 4 Controlled pilot | Explicitly authorized customers | Customer | Limited | Security + operations approval | Same as 3 |
| 5 General availability | Production | Real | Commercial | All production conditions met | Global kill switch |

Advancement conditions: no open high/critical finding; all distributed and
concurrency suites executed; legacy route matrix complete. Regress immediately
on any cross-tenant exposure, unexpected capability, fencing loss, or audit gap.

Operational controls required in every stage: global kill switch, per-tenant
disable, append-only capability audit, alerts on capability changes and outbox
uncertain states, reconciliation runbook, incident handling and data protection.

Accepted limitations (not commercial acceptance): 60 s realtime revalidation
window; signed-URL exposure until expiry; attachment historical rows without
owner stay inaccessible. These require an explicit decision before GA.

Still-blocked dependencies: Pub/Sub emulator verification, dedicated media
two-worker suite, legacy HTTP attachment suite, exhaustive route audit,
independent review, inbound capability enforcement, full workspace UI.

### Manual checks for this increment

- Register a company using the current password-based registration flow.
- Verify one owner, pending company, branding and active membership exist together.
- Verify no platform role or operational records were copied.
- Reuse one existing user as explicit owner of a second test company through the
  repository API; both memberships must coexist.
- Try duplicate and unknown-user memberships; database constraints must reject them.
- Inspect dry-run on an unowned historical test tenant; it must remain unresolved.
- Apply an exact owner binding twice; the second result must preserve the row.
- Suspend the membership, repeat apply and confirm suspension remains.

Remaining checkpoints continue in the feature task document. Publication and
production migration require separate explicit authorization.

## Phase 2.4J acceptance checkpoint

- Inbound capability enforced (ingestion + inbox consumer) with four PostgreSQL tests.
- Attachment HTTP matrix (tenant-scoped) and legacy 404 test added.
- Dedicated media worker PostgreSQL suite added (four concurrency/ownership cases).
- Credential rotation negatives added (five unit tests).
- Pub/Sub distributed suites executed against the local emulator (fan-out 2/2,
  ingress 13/13), emulator stopped afterwards.
- Frontend workspace provider mounted with a minimal switcher.
- Real 70→71 upgrade and core seed idempotency verified on disposable databases.
- Still open: exhaustive route audit, independent review, historical backfill.
- Commercial operation remains disabled; no tenant enabled.

## Phase 2.4 residual gate

- InboxEvent retention/quota defaults are configurable and **not** contractual;
  final values require approval before any tenant enablement.
- Parked events are dead-lettered with an explicit reason, never silently
  dropped; operators must review `PARKED_EVENT_RETENTION_EXPIRED` and
  `PARKED_EVENT_QUOTA_EXCEEDED` rows before enabling inbound processing.
- Pub/Sub distributed verification is blocked until the emulator component is
  installed; emulator-conditional tests skip rather than claim success.
- Independent security review is still pending. No tenant rollout starts
  before it.

## Phase 2.5D tickets

- Ticket HTTP authorization, RBAC and the `tickets` capability are implemented
  and technically verified. This does **not** start a rollout: no tenant has the
  capability, and the Owner has no ticket permission by default.
- Enabling `tickets` is an explicit audited `SUPER_ADMIN` action and must be
  paired with an explicit tenant role grant of `tenant.tickets.read` and/or
  `tenant.tickets.manage`. The capability alone grants nothing.
- Assignment/transfer (2.5E), tenant notifications, analytics, AI/bulk
  processing (2.5F) and the independent review (2.5G) remain blockers before any
  commercial enablement.
- Keep `TENANT_OUTBOUND_MESSAGING_ENABLED=false`; ticket work does not change it.

## Phase 2.5F

- Tenant ticket notifications, ticket realtime rooms and orchestrator
  atomicity are implemented and technically verified.
- Distributed push revocation, bulk-action ticket items and AI/handover
  consumers are **not** ready. Do not enable `tickets` for a tenant while those
  remain blocked for that tenant's operating model.
- Keep `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.
- Independent review (2.5G) is still required before any commercial
  enablement.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
Commercial authorization stays blocked: no tenant enabled, no backfill, no independent review.

## Phase 2.6A campaign domain audit

Audit and design only: no migration, no code change, no backfill, no tenant
enabled and no real WhatsApp send.

- Deliverables: [campaign audit](CAMPAIGN_DOMAIN_AUDIT.md),
  [isolation plan](CAMPAIGN_ISOLATION_PLAN.md),
  [security matrix](CAMPAIGN_SECURITY_MATRIX.md).
- Verified inventory: 65 models, 41 enums, 78 migration directories; campaign
  domain tables `campaigns`, `campaign_recipients`, `campaign_attachments`,
  `managed_templates`, `template_status_events`.
- Confirmed: six High defects (global campaign list/detail, foreign line on
  create, unscoped citizen audience, public/unowned media, ungated worker,
  historical message projection), ten Medium and one Low.
- Existing controls: per-recipient atomic claim, `uncertain` never auto-resent,
  HMAC per line, line unique phone number id, provider acceptance separated
  from delivery.
- Blocked dependencies: no two-tenant campaign fixtures, no Meta sandbox, no
  real GCS migration authorization, no independent security reviewer.
- Marketing capabilities/checkpoints 2.6B–2.6H are designed but not started.
- Keep `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Campaigns remain disabled for
  tenants.

## Phase 2.6B update

Campaign data ownership and containment are technically implemented, but this
does not open the campaign module to any tenant:

- `campaigns` / `templates` are still absent from the TenantCapability catalog.
- No tenant-assignable campaign permission exists.
- No tenant campaign route exists; the legacy routes are historical-only.
- The campaign worker does not execute tenant-owned campaigns.
- `TENANT_OUTBOUND_MESSAGING_ENABLED` remains `false`.

Campaign rollout stays blocked until 2.6D-2.6H, independent review and an
explicit commercial authorization. 2.6C is technically implemented but not a
commercial enablement.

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
- No rollout step is unlocked by 2.6E: capabilities default off, permissions are not granted and execution is blocked.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

Campaign execution stays behind the execute/send permissions, campaigns/messaging_outbound capabilities and the global gate. No tenant is enabled and no real send is authorized.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

2.6G does not change rollout: no tenant is enabled, no real send is allowed, and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Private template SSE remains blocked (409). Distributed rate limiting and full invalidation remain Phase 2.7 dependencies.


## Phase 2.6H update

Rollout conditions are not met. Commercial authorization is **BLOCKED BY
INSUFFICIENT EVIDENCE** until: independent review, an operational opt-out/consent
mechanism, distributed rate limiting and fairness, administrative reconciliation,
guaranteed revocation, and a rollout decision exist. `TENANT_OUTBOUND_MESSAGING_ENABLED`
stays `false`; no tenant is enabled. Technical acceptance does not equal
commercial authorization.

## Phase 2.7B update

- No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED` stays `false`.
- Bulk execution remains historical-only; private bulk jobs stay pending.
- Exports remain platform-admin only; private exports are not available.
- The inbox boundary now parks consistently across transports.
- 2.7C (distributed limits experiments) is the next checkpoint; 2.7B did not implement rate limiting.

## Phase 2.7C update

No commercial rollout change. `TENANT_OUTBOUND_MESSAGING_ENABLED` stays false.
New technical configuration (`OUTBOUND_LINE_*`, `OUTBOUND_TENANT_*`,
`RATE_LIMIT_*_RETENTION_HOURS`) has internal defaults and does not enable any
tenant. The cleanup cron is a maintenance task, not an enablement.

## Phase 2.7D rollout constraints

- No tenant is enabled by this phase and `TENANT_OUTBOUND_MESSAGING_ENABLED`
  remains false.
- New capacities are technical defaults; they must be reviewed with load
  evidence before any commercial rollout.
- A capacity change during deployment is safe: decreases apply immediately,
  increases only after the resource drains.
- Required before enabling: independent review, scheduled maintenance wiring,
  retention policy, remaining 2.7 checkpoints and general load evidence.

## Phase 2.7E rollout notes

- The HTTP session policy invalidates every access token without `sid` at most
  one token lifetime after deploy; users must sign in again. This is the
  documented rollout decision, not a silent format change.
- Rolling deploys are safe for rate-limit capacity: the persisted effective
  capacity/refill only decreases (`LEAST`), so a stale larger instance cannot
  raise shared budget. A legitimate increase requires an explicit
  administrative step (deferred to 2.7G).
- The authorization-events topic and push subscription must be provisioned by
  deploy; the code creates the topic only outside production.
- Invalidation delivery loss degrades to the 60 s WebSocket heartbeat and the
  60 s line TTL; sensitive line paths still bypass the cache.
- `cleanup-rate-limits` still needs a scheduled invocation (2.7G).
- No tenant is enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

## Phase 2.7G status

- `cleanup-rate-limits`: handler exists and is locally verified; the Scheduler
  job is still **not** in the repository. This item is now documented with the
  intended `gcloud scheduler jobs create http` contract in
  `DATA_RETENTION_AND_MAINTENANCE.md` §5, not deployed.
- `retention-maintenance`: new handler, dry-run by default, same scheduling gap.
- Migration 88 is additive (`attempt_token`); fresh and upgrade paths must pass
  before any deployment.
- No tenant is enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

## Phase 2.7H (final)

Phase 2.7 infrastructure acceptance is recorded in
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`; stability evidence in
`INFRASTRUCTURE_STABILITY_REPORT.md`; bounded load evidence in
`INFRASTRUCTURE_LOAD_TEST_REPORT.md`; rollout blockers in
`COMMERCIAL_ROLLOUT_BLOCKERS.md`. No tenant is enabled, no commercial
authorization is granted, and Phase 2.8 has not started.

## Phase 2.8A (AI domain audit)

No rollout step is unlocked. Phase 2.8A is an audit and design checkpoint:
no code, schema, migration or capability changed, no tenant enabled and
`TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

Effective state:

- AI configuration (agents, topics, prompts, tools, bindings) is platform-global with no tenant owner.
- AI execution is historical-only. Tenant-owned inbound is blocked before the AI engine (`TENANT_AWARE_INBOUND_BLOCKED`).
- AI tools execute under process-wide historical scopes and trust model-supplied resource IDs.
- AI replies bypass the tenant outbound chain and write tenant-null outbox events.
- No AI tenant permission, capability, quota, principal, workflow engine, RAG, browser or multicotizador exists.
- No AI provider was called and no WhatsApp message was sent during the audit.

Conditions before any AI enablement for a tenant:

1. 2.8B configuration ownership and admin boundary are implemented and negatively tested.
2. 2.8C AI principal, execution context and per-call tool authorization are implemented; no private-resource tool is enabled before its two-tenant matrix passes.
3. 2.8E AI messaging uses the tenant outbound chain; consent/opt-out policy is approved.
4. 2.8F AI quotas, provider credentials and external-effect recovery are in place.
5. Independent review, approved retention and the remaining commercial blockers are closed for rollout.

Details: `AI_DOMAIN_AUDIT.md`, `AI_SECURITY_MATRIX.md` and
`AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md`.

---

## Phase 2.8B update

- 2.8B is implemented at the configuration ownership and containment level.
- AI execution, quotas, workflows, documents, credentials per tenant and final verification
  remain for 2.8C–2.8H.
- No tenant was enabled and no AI capability was created.
- Commercial rollout remains blocked by D-REVIEW, D-CONSENT/D-OPTOUT and D-RET.

## Phase 2.8C checkpoint

The historical runtime now has durable identity, tool authorization and scoped batch admission. Phase 2.8C is partial against the full private-principal and recovery matrix. Keep private AI and outbound messaging disabled. No rollout or Phase 2.8D work was started. See [acceptance](AI_EXECUTION_SECURITY_ACCEPTANCE.md).

## Phase 2.8C.1 checkpoint

The private execution boundary now admits `human_initiated` behind `TENANT_PRIVATE_AI_EXECUTION_ENABLED=false`,
the catalogue-only `tenant.ai.execution` permission and the `ai_execution` capability. Delegation
is resolved live per step; transaction-bound CRM/ticket/handover adapters and abandoned-run
recovery are implemented. Nothing is enabled: no tenant, capability or grant. 2.8D may start only
on the conditions in [delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md); commercial rollout remains blocked.

## Phase 2.8D.1 checkpoint

The authenticated manual producer, legacy-writer containment and tenant-owned workflow
configuration/versioning are implemented. Configuration publishes immutable versions and grants
no execution; there is no workflow runtime and no durable AI consumer, so the producer returns
`503` and creates no run. `TENANT_PRIVATE_AI_EXECUTION_ENABLED` and
`TENANT_OUTBOUND_MESSAGING_ENABLED` remain `false`, and no capability or permission is granted.
Phase 2.8D.2 may start only with the consumer, `pending`/claim lifecycle and runtime
revalidation; commercial rollout remains blocked. See
[2.8D.1 acceptance](WORKFLOW_PHASE_2.8D.1_ACCEPTANCE.md).

Phase 2.8D.2 delivered the deterministic workflow execution runtime (tenant-owned executions,
pinned versions, durable admission, claims/leases/fencing, checkpoints, recovery, cancellation,
revocation, fairness and backpressure). Gates, capability and permissions remain off and no tenant
is enabled. The next checkpoint is 2.8D.3 (AI consumer and domain tools), which is not started.
Commercial rollout remains blocked pending independent review. See
[2.8D.2 acceptance](WORKFLOW_PHASE_2.8D.2_ACCEPTANCE.md).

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

Durable waits and authorized resume are implemented behind the existing default-off
controls. No tenant, workflow, bot or trigger is enabled by this phase. Commercial
WhatsApp campaign functionality is unchanged. Enabling waits commercially requires a
later rollout decision and the still-open RB-WF-AUTONOMY policy work for autonomous
triggers.

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.

<!-- phase-2.8d.5.1 -->
## Phase 2.8D.5.1 corrective checkpoint

- Technical fairness defect corrected (cursor partitioned by work class).
- Consumer wiring exists behind default-off gates, but the rollout remains
  blocked: no deployed consumer, no approved capacity, no independent review,
  no commercial authorization.
- No tenant, bot, workflow, provider or automation was enabled.
- Evidence: `WORKFLOW_PHASE_2.8D.5.1_ACCEPTANCE.md`,
  `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`.

<!-- phase-2.8e.0 -->
## Phase 2.8E.0 architecture checkpoint

Design-only; the rollout remains blocked and no stage is enabled. Phase 2.8E is
planned as 2.8E.1 inbound events/resource binding → 2.8E.2 handover/human
control → 2.8E.3 private document pipeline → 2.8E.4 structured extraction →
2.8E.5 quotation DAG with fake adapters → 2.8E.6 security acceptance
(`AI_PHASE_2.8E_IMPLEMENTATION_PLAN.md`). 2.8E.1 was not started. Every
checkpoint inherits the open blockers and requires its own scope and approvals;
technical design does not authorize a rollout.

<!-- phase-2.8e.1 -->
## Phase 2.8E.1 checkpoint

2.8E.1 is implemented technically with every gate off and is not a rollout. No
tenant, line, workflow, bot or provider is enabled; no stage advances. The
production gate `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` stays false and no
capability or permission was granted. The next checkpoint (2.8E.2) inherits the
remaining handover/approval conditions. Commercial authorization remains
blocked.

## Phase 2.8E.2

The human-control boundary is implemented and tested without enabling anything.
Return of control is an explicit audited transition, not a workflow resume.
Commercial authorization remains blocked; the next checkpoint (2.8E.3, private
document pipeline) has not started. See `AI_PHASE_2.8E.2_ACCEPTANCE.md`.

## Phase 2.8E.3 update (2026-12-14)

The private document pipeline is implemented behind
`TENANT_DOCUMENT_PROCESSING_ENABLED` and `DOCUMENT_PROCESSING_WORKER_ENABLED`,
both default-off, with no new permission, capability or grant. It cannot be
rolled out commercially while native/OCR engines, parser isolation and
retention remain unresolved. See `AI_PHASE_2.8E.3_ACCEPTANCE.md`.


## Phase 2.8E.6

Phase 2.8E is technically accepted with explicit conditions. Commercial rollout remains blocked; no tenant is enabled.


## Phase 2.8F.0 (2026-12-14)

Phase 2.8F.0 is architecture only. Commercial rollout remains blocked. No
provider is approved and no tenant is enabled.

Proposed order (dependency-driven, not numerical): 2.8F.1 credentials and
identities → 2.8F.2 budgets, usage ledger and fairness → 2.8F.3 tool and
external-effect boundary → 2.8F.4 reconciliation and human approval → 2.8F.5
parser, OCR and authorized adapters → 2.8F.6 security and acceptance.

Rollout rule: one tenant, one operation, one provider, gates default-off,
capability default-false, canary with a kill switch, and no Owner auto-grant.
A real adapter cannot be enabled before the effect identity, budget and
reconciliation paths are accepted. Commercial authorization stays BLOCKED BY
INSUFFICIENT EVIDENCE until providers, independent review, retention,
identities and capacity exist. See `AI_PHASE_2.8F_IMPLEMENTATION_PLAN.md`.

## Phase 2.8F.1 note

The credential boundary does not enable a rollout. All gates are default-off, no
provider secret is productive, no tenant capability or permission is granted and
no tenant is enabled. It is a prerequisite for later provider work, not an
enabler by itself.

## Phase 2.8F.2

Budgets are default-off by absence: a tenant with no active policy is denied,
not unlimited. Migration 103 creates no policy, no grant and no capability.
The `quotation` work class only matters when the existing quotation consumer
gates are enabled, and the in-flight bound default is a conservative value, not
an approved production limit. No tenant, bot, workflow or provider is enabled.
