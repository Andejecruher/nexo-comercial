# Refreshed Phase 2 database and application audit

Audit baseline: `4ff5f20` on `develop`, inspected on 2026-12-09.
No deployed database, production data or remote service was inspected.

## Previous-phase reality

| Capability                           | Verified state at the baseline                                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| Commercial landing                   | Exists; the root is no longer the old unconditional dashboard redirect                  |
| Tenant and branding                  | Present; `TenantStatus` is pending/active/inactive/suspended                            |
| Logos                                | Tenant-prefixed local/GCS branding services exist                                       |
| Owner identity                       | Atomic owner/tenant/branding provisioning exists                                        |
| Owner privileges                     | Active password-authenticated account, `isSuperuser: false`, no automatic platform role |
| Primary owner                        | Nullable `Tenant.ownerId`; historical unowned companies are possible                    |
| Invitations                          | Global `UserInvitation` exists; resend flow supports inactive owners                    |
| Main signup                          | Requires a password and immediately activates the identity, not the tenant              |
| Membership                           | Absent before this increment                                                            |
| Tenant RBAC                          | Absent; role name/slug and user-role assignments are global                             |
| Operational tenant columns           | Absent from CRM, conversations, campaigns, workers and AI tables                        |
| Tenant context / workspace switching | Absent at the baseline                                                                  |
| RLS                                  | No tenant policies in the migration chain; not implemented or verified                  |

Source anchors: `backend/prisma/schema.prisma`, `TenantRepository.createProvisionedTenant`,
`TenantProvisioningService.provision`, `tenant.contract.ts`, `tenants.routes.ts`,
and `frontend/components/shared/ProtectedRoute.tsx`.
The exact location of frontend protection can evolve; source, not old documentation,
is authoritative.

## Actual inventory

At the baseline: **60 models**, **39 enums**, **62 migration SQL files**.
The two post-consolidation migrations are:

- `00000000000060_create_tenants`
- `00000000000061_add_tenant_owner`

The older database-refactor documents correctly describe their historical 58-table,
60-migration snapshot, not this checkout. Do not overwrite the historical audit.
The new membership migration is additive and does not edit those files.
The current working tree adds a 63rd migration, `00000000000063_add_tenant_context_rbac`,
with three membership-scoped role models. The working-tree inventory is now **64 models,
40 enums and 64 migrations**; this is schema content in an uncommitted checkpoint,
not evidence that any hosted database has been migrated.

## Access-surface map

Every row below remains a migration/review surface, not an assertion of isolation.
The table classification links each model to one of these review groups.

| Group          | Main access surfaces                                                                                           | Independent paths that must also be checked                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Identity       | auth, user, roles-permissions and scope services/repositories; auth/permission/panel-role middleware           | refresh sessions, account activation, password reset, invitation acceptance, platform admin |
| Tenant         | tenant and tenant-branding repositories, tenant provisioning/branding/logo services, tenants controller/routes | public registration, owner welcome, admin creation, logo replacement and compensation       |
| CRM            | citizen, neighborhood and tag repositories/services/routes                                                     | public forms, searches, exports, metrics and user assignments                               |
| Messaging      | conversation/message/attachment repositories; inbox/outbox and WhatsApp services                               | raw SQL, nested writes, provider media, delivery callbacks, bulk jobs and retries           |
| Support        | ticket and department repositories/services/routes                                                             | schedules, exceptions, transfers, history and assignment                                    |
| Marketing      | campaign, template and newsletter services/routes                                                              | scheduled sends, recipients, provider template callbacks, attachments and exports           |
| AI             | admin-ai repository, AI agents/prompts/topics/tools/run services and tool executors                            | internal/HTTP tools, credentials, retrieval, external calls and conversation history        |
| Events         | event/attendance services, registrations and check-ins                                                         | public registration, visibility, organizer checks and analytics                             |
| Infrastructure | workers, worker-app, realtime relay, realtime gateway, task/pubsub dispatchers                                 | locks/leases, dedupe, redelivery, notifications, socket joins and global broadcasts         |

Known direct/raw SQL surfaces include `audit.repository.ts`, `message.repository.ts`,
`conversation.repository.ts`, `admin-ai.repository.ts`, tenant-branding row locking,
readiness probes and workers. Prisma extensions cannot cover this set alone.
The application exposes multiple Prisma clients (`database/prisma.ts`, `PrismaService`,
scripts and seeders); securing one instance would not secure the others.

## Baseline failures reproduced before source changes

Command:

```sh
pnpm --dir backend test -- --runTestsByPath src/__tests__/unit/tenant-provisioning.service.test.ts
```

Observed: **6 failed, 6 passed**. Old fixtures omit the password required by the current
registration contract; assertions still expect inactive users and an invitation.
The baseline integration suite `src/__tests__/integration/tenants.routes.test.ts`
was also reproduced from a `git archive 4ff5f20` scratch copy: **4 failed, 23 passed**,
with the same registration requests returning 400 instead of 201. The first scratch
launch through pnpm refused its symlinked dependency layout before running tests;
invoking the installed Jest executable directly then reproduced the failures.
The real-PostgreSQL `tenant-management.postgres.test.ts` suite reports **3 failures**
because its fixtures also omit the required password. The same 3 failures were
reproduced against a fresh PostgreSQL 16 database with all 62 migrations from exact
baseline `4ff5f20`. This is pre-existing test drift, not a Phase 2 regression.

Additional documentation drift:

- `docs/architecture/multi-tenancy.md` says there is no Tenant; this is now false.
- Older tenant-management/OpenAPI prose says registration accepts no password.
- The baseline signup receipt reported `invitationStatus: sent` without sending one;
  this continuation changes it to `not_required` for password-authenticated signup.
- The baseline registration form/client omitted the backend-required password and the
  optional-logo multipart limit was too small after adding the password field; both
  are corrected and covered by tests in this continuation.
- Login marketing text claims complete multi-tenant isolation; that is not proven.

These facts are recorded separately from regressions introduced by Phase 2. Do not
weaken assertions, grant legacy panel roles or reactivate tenants to make tests pass.

## Remaining audit work

The inventory and architectural map are complete at a model/family level.
A line-by-line operation inventory across all repositories, SQL, nested relations,
transactions, jobs, storage and cache remains pending. No operational module is
marked complete on the strength of this map.
