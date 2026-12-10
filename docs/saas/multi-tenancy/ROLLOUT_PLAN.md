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
