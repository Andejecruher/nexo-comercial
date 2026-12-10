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
