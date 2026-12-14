# Verification commands and observed results

These results cover the membership increment, not all Phase 2 acceptance criteria.
Use an explicitly configured, disposable local PostgreSQL database.

## Executed

```sh
pnpm --dir backend exec prisma format
pnpm --dir backend exec prisma validate
pnpm --dir backend prisma:generate
pnpm --dir backend typecheck
pnpm --dir backend lint
pnpm --dir backend test
pnpm --dir backend build
pnpm --dir backend exec jest --config=jest.postgres.config.js --runInBand \
  --runTestsByPath src/__tests__/postgres/tenant-membership.postgres.test.ts
pnpm --dir backend tenants:backfill-owner-memberships --help
```

`DATABASE_URL` was overridden with a newly initialized PostgreSQL 16 instance,
never an ambient configured database.
Prisma 5.22.0 schema validation/generation passed on the final schema. Backend
typecheck, lint, build and CLI help passed after the final correction. The focused
real-PostgreSQL suite passed **11/11** tests. The two additional non-independent probes
verify that active roleless Owners are denied by the panel guard, user deletion is
restricted by membership, and tenant deletion cascades membership rows. Earlier cases
also cover dry-run owner-binding validation and atomicity when an explicit full Prisma
client is supplied.
The full backend suite is **not green**: 1793 passed, 10 failed, 2 skipped
(180 passed suites, 2 failed, 1 skipped). Failures were independently reproduced
on the unchanged `4ff5f20` baseline:

- `unit/tenant-provisioning.service.test.ts`: 6 failed, 6 passed.
- `integration/tenants.routes.test.ts`: 4 failed, 23 passed.
- Real PostgreSQL `tenant-management.postgres.test.ts`: 3 failures reproduced on a
  fresh PostgreSQL 16 database migrated with the exact 62-migration `4ff5f20` baseline.

These fixtures describe pre-password signup and are not silently rewritten here.
No new failure was observed by these backend checks.

The full PostgreSQL run used an explicitly disposable PostgreSQL 16 database:
**13/14 suites passed, 83/87 tests passed, 1 skipped**. The only failing suite was the
stale tenant-management registration test above; all nine other suites, including the
membership tests, passed. A first run against an empty disposable database failed
because existing suites require the baseline schema; the database was then migrated
before rerunning.

## Phase 2.4F results (outbound, Outbox, worker)

Executed on `develop` with an explicitly disposable PostgreSQL database migrated
from an empty database with the complete chain (69 migration directories).

```sh
pnpm --dir backend typecheck
pnpm --dir backend typecheck:test
pnpm --dir backend lint
pnpm --dir backend test
pnpm --dir backend build
DATABASE_URL=... pnpm --dir backend test:postgres
```

| Check | Result |
| --- | --- |
| Prisma validate / generate | PASS |
| Migration from empty database | PASS (all migrations) |
| Unit Jest | 183/184 suites (1 skipped), 1821 passed, 2 skipped |
| PostgreSQL Jest | 19/19 suites, 191 passed, 1 skipped |
| Typecheck (code / tests) | PASS / PASS |
| Lint | 0 errors, 3 pre-existing warnings |
| Build | PASS |

New evidence:

- `tenant-outbound-messaging.postgres.test.ts` (36): authorized persistence
  with full ownership; no-send, suspended membership/tenant, foreign
  conversation, inactive line, missing credentials and disabled gate rejection;
  idempotent replay, content conflict, cross-tenant same key, concurrent intent,
  transactional rollback, per-tenant unique index; cross-tenant outbox
  references and owner/link reassignment rejected; RESTRICT deletes; worker line
  selection, payload tampering, no historical fallback, revocation, module
  pause, two-worker concurrency, expired lease, uncertain result, retry
  ownership and legacy event compatibility.
- `tenant-outbound-authorization.test.ts` (14): gate default/deny/allow, context
  guards, send capability in scopes, historical send denial, tenant-scoped keys.
- `tenant-messaging-http.postgres.test.ts`: now 30 cases (added permission vs.
  availability separation).
- `conversation-cycle.postgres.test.ts`: deterministic fixture line; passes even
  with an extra active historical line.
- Permission seed: idempotent (76 permissions twice), `tenant.messaging.send`
  present, zero automatic grants. The `core` seed entrypoint has a pre-existing
  TypeScript error in `departments.seed.ts`; permissions were seeded directly.

Not proven: independent security review, real-data backfill, end-to-end provider
delivery, and every module outside direct outbound messaging.



## Focused negative tests

The suite uses a fresh randomly named database and the complete migration chain.
It checks atomic owner membership, no platform-role grant, two companies for one
identity, duplicate membership rejection, nonexistent user rejection, transaction
rollback, explicit backfill binding, no-write dry-run, unresolved ownership,
idempotence and preservation of a suspended membership.

## Not yet proven

Real-data backfill; all operational tenant reads/writes and compound relationships;
role escalation;
HTTP tenant switching; refresh revocation; realtime/worker/webhook/storage/AI
boundaries; RLS under a nonprivileged application role; frontend end-to-end behavior.
Passing membership tests must not be used as evidence for any of these.

## Migration upgrade and CLI evidence

Applied all 62 baseline migrations, created one synthetic user, tenant and branding
row, then applied the new 63rd migration. Existing counts remained 1/1/1/0 for
users/tenants/branding/citizens; the new table started empty with the expected two
foreign keys and five indexes. A synthetic CLI dry-run reported the explicit owner
as missing, then exact-owner `--apply` created one active membership. No customer data
or production database was accessed.

## Frontend starting baseline

Ran in an isolated scratch copy of `4ff5f20`; the working tree and the user's
`frontend/next-env.d.ts` remained unchanged.

- `next build`: PASS; Next 16.2.3, 46 static pages and 8 dynamic routes.
- frontend TypeScript `--noEmit`: PASS after build-generated route types existed.
- ESLint: FAIL; 200 Prettier errors and 2 React Hook Form `watch()` warnings.
- structural test: FAIL 1 case; `components/register/RegisterForm.tsx` imports
  `lib/registro/model.ts` across the `register`/`registro` section boundary.
- Vitest: FAIL 2 tests in `tests/registro/lib/tenant-registration.test.ts`;
  fixtures violate the existing password minimum of 8.

These are pre-existing frontend baseline failures, not effects of Phase 2.

## Independent-review limitation

The required independent verifier could not complete its isolated probe run.
Its first copy excluded dependency runtime files; after the parent restored those
files and proved all 62 migrations in the same scratch database, the verifier
continuation hit the runtime usage limit before behavioral probes. This checkpoint
has parent-run functional evidence but **no independent verdict**.

The verifier was retried for this continuation and again hit the runtime usage limit
before returning a report. As explicitly allowed, the parent then ran a non-independent
technical review and the checks above. This does not substitute for independent security
approval; the checkpoint remains pending that approval.

## Phase 2.4G results (media, delivery status, realtime)

Executed on `develop` with an explicitly disposable PostgreSQL 16 container
database. No production database, credentials or customer files were used.

```sh
pnpm --dir backend prisma:generate
pnpm --dir backend typecheck
pnpm --dir backend typecheck:test
pnpm --dir backend lint
pnpm --dir backend test
pnpm --dir backend build
DATABASE_URL=postgresql://.../phase24g_pgtest pnpm --dir backend test:postgres
DATABASE_URL=postgresql://.../phase24g_verify pnpm --dir backend prisma migrate deploy
DATABASE_URL=postgresql://.../phase24g_verify pnpm --dir backend prisma:seed:core   # twice
```

Results:

- Unit: **183 suites passed, 1 skipped** (184); **1832 passed, 2 skipped**.
  The skipped suite/tests are the conditional Pub/Sub emulator cases
  (`websocket-gateway.adapter.fanout.test.ts` and the emulator-only ingress case);
  they were not executed and are not claimed as passing. +11 tests versus 2.4F.
- PostgreSQL: **20/20 suites**, **195 passed, 1 skipped**. The new
  `phase24g-ownership.postgres.test.ts` (4) proves same-tenant cross-line receipt
  rejection, cross-tenant rejection, realtime owner consistency and immutability.
  The 1 skipped test is the emulator-only ingress case.
- Migration 69 applied from an empty database and as an upgrade from the 68
  checkpoint with pre-existing synthetic rows preserved (new columns NULL).
- Core seed: first run created 7 departments; second run updated them with no
  duplicates (7 rows, 7 distinct slugs).
- Lint: 0 errors, 3 pre-existing warnings. Build and both typechecks pass.

New/changed unit coverage: recovered-lease quarantine, attempt-fence loss,
read-terminal status, cross-line status rejection, realtime payload/row tenant
mismatch, tenant-room dispatch, and tenant subscription authorization.

## Phase 2.4H results (security hardening)

Executed on `develop` against a disposable PostgreSQL 16 database
(`phase24h_verify`) created inside the local compose container. No production
database, credentials, customer files or real WhatsApp sends were used.

```sh
cd backend
npx prisma validate
npx prisma generate
docker exec <pg> psql -U nexo -d postgres -c 'CREATE DATABASE phase24h_verify;'
DATABASE_URL=postgresql://nexo:secret@localhost:5432/phase24h_verify npx prisma migrate deploy
NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=6144" npx jest --runInBand
DATABASE_URL=postgresql://nexo:secret@localhost:5432/phase24h_verify \
  NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=6144" \
  npx jest --config=jest.postgres.config.js --runInBand
npx tsc --noEmit
npx tsc --noEmit -p tsconfig.test.json
NODE_OPTIONS="--max-old-space-size=6144" npx eslint "src/**/*.{ts,tsx}"
npm run build
```

Results:

- Migrations: **72/72** applied from an empty database, including
  `00000000000071_tenant_capabilities` (additive: enum, table, indexes, FKs,
  CHECK).
- Unit: **183 suites passed, 1 skipped** (184); **1842 passed, 2 skipped**.
  +3 tests versus 2.4H (realtime capability disabled/fail-closed, outbound
  capability parking).
- PostgreSQL: isolated-database suites green, including two new suites
  (`tenant-capabilities`, 12 tests; `outbox-fencing`, 1 test). Seven shared-DB
  suites fail only when the local dev database is behind on migrations
  68–71; they pass on a freshly migrated disposable database.
- Frontend: 109 test files, 663 tests passed (+11 workspace store/provider/switcher).
- Typechecks (code and tests), lint (0 errors, 3 pre-existing warnings) and build
  pass. The frontend typecheck/structure failures are pre-existing in files not
  touched by this checkpoint.

Phase 2.4I: capabilities are persisted and default to disabled. Commercial
operation remains disabled and no tenant was enabled.

### Pub/Sub distributed suites (2.4J)

The local emulator image was available, so the previously blocked suites were
executed:

- `websocket-gateway.adapter.fanout.test.ts`: **2/2 passed**.
- `realtime-ingress.postgres.test.ts` against a disposable migrated database:
  **13/13 passed**, including eager ingress through real Pub/Sub and two
  Socket.IO replicas.

The emulator was started only for the run and stopped afterwards. Without
`PUBSUB_EMULATOR_HOST` these tests skip.

### Skipped / blocked

- The emulator-conditional tests are skipped when the emulator is not running;
  they are never claimed as passing without execution.
- Exact reproduction once an emulator is available:

```sh
gcloud beta emulators pubsub start --project=test-project --host-port=localhost:8085
export PUBSUB_EMULATOR_HOST=localhost:8085
export PUBSUB_PROJECT_ID=test-project
NODE_OPTIONS="--experimental-vm-modules" npx jest \
  src/__tests__/unit/realtime/websocket-gateway.adapter.fanout.test.ts --runInBand
DATABASE_URL=... NODE_OPTIONS="--experimental-vm-modules" npx jest \
  --config=jest.postgres.config.js src/__tests__/postgres/realtime-ingress.postgres.test.ts --runInBand
```

- Distributed scenarios still to add when the emulator exists: two gateway
  instances, two tenants, concurrent events, separate subscriptions, fan-out,
  revocation, retry, duplicate events, historical events, manipulated payloads.

### Phase 2.3.2 — tenant CRM HTTP boundary

- `tenant-crm-http.postgres.test.ts`: **23/23 passed** on a freshly migrated
  disposable PostgreSQL database (real JWT, TenantContext, RBAC, `crm`
  capability, services and scoped repositories; no mocks). It covers
  authentication/context denials, Owner without CRM grants, read vs write,
  cross-tenant UUID denial, equal phones across tenants, search/count/pagination
  scoping, context-derived creation, foreign update denial, dual membership,
  manipulated `X-Tenant-ID` and body `tenantId`, blocked deletion, tag isolation
  and cross-tenant assignment rejection, department isolation, and the
  read-only Neighborhood catalog.
- Unit suite: **184 suites passed + 1 skipped, 1847 passed, 2 skipped**.
- Backend typecheck (code and tests), lint (0 errors, 3 pre-existing warnings)
  and build passed. `prisma validate` passed.
- Full PostgreSQL suite: 18/25 suites passed, including the new CRM suite. The
  7 failing suites connect to the outdated shared local database and fail on
  missing `tenant_id` columns from migrations 69-70; that database was
  intentionally not migrated. They are environmental, not caused by CRM.
- Frontend: `tenant-crm-api.ts` added (typed client); Vitest **109 files / 663
  tests passed**. The frontend structure test and `RegisterForm` typecheck
  failure are pre-existing in files not touched here.

## Phase 2.4 residual acceptance (post-2.4J)

| Validation | Result |
| --- | --- |
| Full PostgreSQL suite on a disposable DB with all migrations | **25/25 suites, 255 passed, 1 skipped** |
| Media worker PostgreSQL suite | **9/9** (adds concurrent tenant contexts, hash mismatch, immutable owner, inactive line, lease recovery) |
| HMAC secret rotation | **5/5** (`meta-signature-rotation.test.ts`) |
| InboxEvent retention policy | **8/8** (`inbox-event-retention.test.ts`) |
| Backend unit suite | **186 suites passed + 1 skipped; 1860 passed, 2 skipped** |
| Backend typecheck (code/tests), lint, build | PASS / PASS / 0 errors (3 pre-existing warnings) / PASS |
| Frontend real-HTTP workspace | **4/4** (`tenant-workspace-http.test.ts`, local HTTP server, no fetch mock) |
| Frontend Vitest | **110 files / 667 passed** |
| Pub/Sub distributed suites | **Blocked**: the `pubsub-emulator` gcloud component is not installed and the CLI component manager is disabled |

The full PostgreSQL run used a temporary database created from the local
server, migrated with every migration, and dropped afterwards. The shared
`nexocomercial` database was not migrated or modified.

### Pub/Sub block (reproducible)

```sh
gcloud beta emulators pubsub start --project=test-project --host-port=localhost:8085
# ERROR: You need the [pubsub-emulator] component ... apt-get install google-cloud-cli-pubsub-emulator
```

Unblock condition: install `google-cloud-cli-pubsub-emulator` (or provide an
equivalent image) and export `PUBSUB_EMULATOR_HOST=localhost:8085` +
`PUBSUB_PROJECT_ID=test-project`. Without it the emulator-conditional tests skip.

### InboxEvent retention defaults (not contractual)

`INBOX_EVENT_RETENTION_INTERVAL_MS=3600000`,
`INBOX_EVENT_TERMINAL_RETENTION_DAYS=30`,
`INBOX_PARKED_EVENT_RETENTION_DAYS=90`,
`INBOX_PARKED_EVENT_MAX_PER_TENANT=5000`,
`INBOX_PARKED_EVENT_ALERT_PERCENT=80`,
`INBOX_EVENT_RETENTION_BATCH_SIZE=500`.

Parked events are never deleted by the policy: expired or over-quota rows move
to `dead_lettered` with `PARKED_EVENT_RETENTION_EXPIRED` /
`PARKED_EVENT_QUOTA_EXCEEDED`, keeping tenant, line and payload. Final values
require approval.

## Phase 2.5B ticket ownership and integrity

Environment: a disposable database created from the local PostgreSQL server,
migrated with every migration, and dropped afterwards. The shared
`nexocomercial` database was not migrated or modified.

| Validation | Command | Result |
| --- | --- | --- |
| Prisma validate / generate | `npx prisma validate`, `npx prisma generate` | PASS |
| Fresh migration chain | `prisma migrate deploy` on an empty database | PASS |
| Real upgrade 73 → 74 | `ticket-tenant-upgrade.postgres.test.ts` | 3/3 |
| Ticket integrity suite | `ticket-tenant-integrity.postgres.test.ts` | 32/32 |
| Legacy containment unit suite | `ticket-ownership-containment.test.ts` | 6/6 |
| Full PostgreSQL suite | `DATABASE_URL=<disposable> pnpm test:postgres` | 27/27 suites, 290 passed, 1 skipped |
| Backend typecheck (code/tests) | `npx tsc --noEmit`, `npx tsc --noEmit -p tsconfig.test.json` | PASS / PASS |
| Backend lint | `pnpm lint` | 0 errors (pre-existing warnings) |
| Backend build | `pnpm build` | PASS |
| Backend unit suite | `pnpm test` | 187 suites passed + 1 skipped; 1866 passed, 2 skipped |

The two new PostgreSQL suites are `ticket-tenant-integrity` and
`ticket-tenant-upgrade`. The direct-connection PostgreSQL suites must run with
`DATABASE_URL` pointing at a disposable, fully migrated database; the shared
local database is intentionally stale.

The read-only ownership report is `pnpm tickets:ownership-report`
(`--json` for machine output). It rejects `--apply`.

## Phase 2.5C ticket scoped repositories

Disposable PostgreSQL database, migrated and dropped in the same run.

| Validation | Result |
| --- | --- |
| `ticket-scoped-repository.postgres.test.ts` | 16/16 (covers the 23 required cases) |
| `ticket-tenant-integrity.postgres.test.ts` | 33/33 (2.5B guarantees preserved) |
| `ticket-tenant-upgrade.postgres.test.ts` | 3/3 (now includes migration 75 and the notification regression) |
| Full PostgreSQL suite | 28/28 suites, 307 passed, 1 skipped |
| Backend unit suite | 187 suites passed + 1 skipped; 1871 passed, 2 skipped |
| Backend typecheck / test typecheck / lint / build | PASS / PASS / 0 errors (3 pre-existing warnings) / PASS |

Migration count is now 76 directories (74 baseline + ticket ownership +
notification relation).

## Phase 2.5D ticket HTTP authorization and capabilities

Disposable PostgreSQL database, migrated and dropped in the same run.

| Validation | Result |
| --- | --- |
| `tenant-tickets-http.postgres.test.ts` | 39/39 (auth/context, capability, RBAC, reads, mutations, blocked operations, legacy containment, inbound with tickets disabled) |
| `ticket-ownership-containment.test.ts` | 13/13 (scope RBAC added) |
| `tenant-capability-catalog.test.ts` | 4/4 |
| `tenant-capabilities.postgres.test.ts` | snapshot now includes `tickets: false` |
| Full unit suite | 188 suites passed + 1 skipped; 1877 passed, 2 skipped |
| Isolated PostgreSQL suites (tickets, CRM, messaging HTTP, capabilities, context, integrity, upgrade) | PASS |
| Full PostgreSQL suite | 21/29 suites passed, 8 failed. The 8 failing suites connected directly to the intentionally stale shared local database (`realtime_outbox_events.tenant_id`/`conversation_id` missing). 2.5E later proved the cause: all 29 pass on a freshly migrated disposable database. |
| Backend typecheck / test typecheck / lint / build | PASS / PASS / 0 errors (3 pre-existing warnings) / PASS |
| Prisma validate / generate | PASS |
| Fresh migration + upgrade | PASS (`ticket-tenant-upgrade`, isolated suites) |
| Core seed twice on a disposable DB | 2 ticket permissions, 0 ticket capability rows, 0 grants (idempotent) |
| Frontend shared tests | 58 files / 431 tests passed |
| Frontend typecheck | One pre-existing error in `RegisterForm.tsx` (unrelated file); the new client typechecks |

Migration count is now 77 directories (76 + ticket capability and permissions).


## Phase 2.5E assignment, transfer and membership lifecycle

Validation gate: `jest.postgres.config.js` now runs `postgres-global-setup.js`,
which creates one uniquely named local database, applies `prisma migrate deploy`
and exports its URL; `postgres-global-teardown.js` drops only that database. No
suite depends on the shared development database any more.

| Validation | Result |
| --- | --- |
| `tenant-tickets-http.postgres.test.ts` | 62/62 (2.5D matrix + assignment, reassignment, unassignment, foreign/no-membership/suspended/disabled assignee, dual member, department transfer, foreign/inactive/closed department, suspension traceability, read-only denial, capability denial, Owner denial, body tenantId, foreign UUID, concurrency, FSM race, module boundary) |
| Full PostgreSQL suite | 29/29 suites, 369 passed, 1 skipped, 0 failed |
| Backend unit suite | 188 suites passed + 1 skipped; 1877 passed, 2 skipped |
| Backend typecheck / test typecheck / lint | PASS / PASS / 0 errors (3 pre-existing warnings) |
| Prisma validate / generate | PASS |
| Migration count | 77 (unchanged; 2.5E required no migration) |
| Frontend tickets client | types + `assignTenantTicket` / `transferTenantTicket` added |

The previously failing eight suites now pass in the disposable database; their
failures were caused by an outdated shared schema, never by weakened
assertions.


## Phase 2.5F notifications, realtime domains and async processing

Validation gate: the same disposable PostgreSQL runner from 2.5E
(`postgres-global-setup.js` → `prisma migrate deploy` → per-suite isolated
databases → `postgres-global-teardown.js`). The baseline was reproduced before
any change: 29 suites / 369 passed / 1 skipped.

| Validation | Result |
| --- | --- |
| `tenant-notifications-http.postgres.test.ts` (new) | 11/11 (recipient-only feed, reassigned ticket excluded, dual user per workspace, counts, owned mark-as-read, foreign UUID opaque 404, mark-all isolation, no ticket permission, Owner, suspended membership, suspended tenant, disabled capability, global admin without membership, unauthenticated/missing context, recipient membership trigger) |
| `ticket-notification-production.postgres.test.ts` (new) | 4/4 (outbox + addressed notification in one mutation, reassignment keeps both historical rows, ineligible assignee rolls back ticket and notification, status update event) |
| `notification-projector.service.test.ts` | 6/6 (recipient active, suspended, foreign tenant, missing ticket permission, idempotent projection) |
| `ticket-event.builder.test.ts` | assigned/updated builders + closed patch |
| `websocket-gateway-ticket-rooms.test.ts` (new) | 5/5 (ticket room vs messaging room, platform:admin exclusion, ticket-only subscription, capability disabled) |
| `ticket.service.test.ts` | 24/24 (includes combined get-or-create + attach single transaction) |
| Full PostgreSQL suite | 31/31 suites, 384 passed, 1 skipped, 0 failed |
| Full backend unit suite | 188 suites passed + 1 skipped; 1886 passed, 2 skipped |
| Backend typecheck / test typecheck / lint | PASS / PASS / 0 errors (3 pre-existing warnings) |
| Backend build | PASS |
| Frontend shared tests | 59 files / 437 passed |
| Pub/Sub emulator distributed tests | NOT RUN — emulator environment unavailable in this workspace; no revocation/distributed claim |
| Migration count | 78 directories (77 + notification recipient/read state) |

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
2.5G baseline: 1895 unit, 389 PostgreSQL, 67 HTTP tickets, 11 HTTP notifications, 673 frontend, 3 Pub/Sub emulator tests.

## Phase 2.6B verification (campaign ownership)

Executed on a disposable PostgreSQL database created by the existing Jest
global setup; the shared development database was not migrated or touched.

| Gate | Result |
| --- | --- |
| `prisma validate` | Passed |
| `prisma generate` | Passed |
| Fresh migration (all migrations from zero) | Passed (integrity suite) |
| Upgrade 77 → 78 with legacy fixtures | Passed (3 tests) |
| Backend typecheck / test typecheck | Passed |
| Backend lint | 0 errors, 33 warnings |
| Backend build | Passed |
| Unit suite | 189 suites passed, 1 skipped; 1896 passed, 2 skipped |
| PostgreSQL suite | 33 suites passed; 419 passed, 1 skipped |

New suites:

- `src/__tests__/postgres/campaign-tenant-integrity.postgres.test.ts` (27):
  two tenants, a dual user, independent lines/WABAs/contacts/messages, private
  and historical campaigns, templates, attachments, CSV recipients and status
  events. Integrity rejections come from PostgreSQL; containment uses the real
  database with fake provider/storage.
- `src/__tests__/postgres/campaign-tenant-upgrade.postgres.test.ts` (3):
  preservation of 77-era fixtures, installed constraints/triggers, no
  capability enabled, and a post-upgrade cross-tenant rejection.

Existing campaign units (26) and PostgreSQL campaign tests (4) still pass. The
template unit suites were updated only to include the new containment
predicates; no assertion was weakened.

## Phase 2.6C update

| Check | Result |
| --- | --- |
| Prisma validate / generate | Passed |
| Backend typecheck / test typecheck | Passed |
| Backend lint | 0 errors, 3 pre-existing warnings (`department.repository.ts`) |
| Backend build | Passed |
| Unit suite | 190 suites passed, 1 skipped; 1905 passed, 2 skipped |
| PostgreSQL suite | 34 suites passed; 444 passed, 1 skipped |

New suites:

- `src/__tests__/unit/campaign-scope.test.ts` (9): mandatory, branded,
  runtime-validated, immutable scopes; read/write separation; infrastructure
  denial; explicit historical partition; reserved 2.6E permission checks.
- `src/__tests__/postgres/campaign-scoped-repository.postgres.test.ts` (25):
  two tenants, dual user, independent lines/WABAs/citizens, private and
  historical campaigns, attachments, CSV and Citizen audiences, cross-tenant
  rejection, scoped counts/pagination/detail, per-tenant replay, requestHash
  conflict, concurrent idempotency, concurrent attachment claim, transactional
  rollback and containment.

The 2.6B integrity suite (27 tests) remains green with the 2.6C idempotency
contract; the upgrade suite (3 tests) remains green.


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


### Phase 2.6D evidence

| Check | Result |
| --- | --- |
| Prisma validate / generate | Passed |
| Backend typecheck / test typecheck | Passed |
| Backend lint | 0 errors, 3 pre-existing warnings (`department.repository.ts`) |
| Backend build | Passed |
| Unit suite | 193 suites passed, 1 skipped; 1923 passed, 2 skipped |
| PostgreSQL suite | 35 suites passed; 453 passed, 1 skipped |

New against the 2.6C baseline: 3 unit suites / 18 tests and 1 PostgreSQL
suite / 9 tests. The PostgreSQL runner now has a 60 s infrastructure
`testTimeout`; Jest has no hook-specific timeout and a cold disposable database
plus 80 migrations exceeded the 5 s default in `beforeAll`.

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
- 2.6E adds `tenant-campaigns-http.postgres.test.ts` (25), `tenant-templates-http.postgres.test.ts` (16) and 7 ownership cases in `template-media-ownership.postgres.test.ts`. Latest: 193 unit suites passed (1 skipped), 1925 unit tests passed (2 skipped); 37 PostgreSQL suites passed, 501 tests passed (1 skipped). Lint: 0 errors, 3 pre-existing warnings.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

2.6F adds `campaign-eligibility` and `campaign-execute-scope` unit suites and a 16-case `campaign-execution.postgres` suite, and re-runs the existing campaign/template/outbound/outbox PostgreSQL suites.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

2.6G added `campaign-delivery.postgres.test.ts` (20 cases) and `websocket-gateway-campaign-rooms.test.ts` (5 cases), and extended `tenant-campaigns-http.postgres.test.ts` with the execution HTTP matrix and the results endpoint. Baseline regression was preserved (see the 2.6G final report).


## Phase 2.6H results

Disposable PostgreSQL only; shared development database never migrated.

| Check | Result |
| --- | --- |
| Backend typecheck / test typecheck | PASS / PASS |
| Backend lint | 0 errors, 3 pre-existing warnings |
| Backend build | PASS |
| Unit Jest | 196 suites passed, 1 skipped; 1941 passed, 2 skipped |
| PostgreSQL Jest | 39 suites passed; 564 passed, 1 skipped |
| Pub/Sub fan-out (emulator) | 2 passed |
| Pub/Sub ingress, two replicas (emulator) | 13 passed |
| Frontend suite | 111 files, 673 passed |
| Frontend typecheck / build | PASS / PASS |

The Pub/Sub emulator came from `docker-compose.dev.yml` (`pubsub-emulator` +
`pubsub-init`), with `PUBSUB_EMULATOR_HOST=localhost:8680` and
`GOOGLE_CLOUD_PROJECT=nexo-comercial-dev`.

## Phase 2.7B results

Executed on disposable PostgreSQL and the local Pub/Sub emulator:

- Unit/integration backend: **1957 passed, 2 skipped, 198 suites** (baseline 1941/2).
- PostgreSQL: **584 passed, 1 skipped, 41 suites** (baseline 564/1/39).
- Pub/Sub fan-out: **2/2**.
- Pub/Sub realtime ingress (two replicas): **13/13**.
- Backend typecheck and test typecheck: passed.
- Frontend: not modified in 2.7B.

New suites:

- `inbox-execution-parity.postgres.test.ts` (13) — SI-02 transport parity.
- `durable-job-upgrade.postgres.test.ts` (3) — real upgrade from 82 to 83.
- `durable-job-context.test.ts` (10) — context contract.
- `require-active-session.test.ts` (4) — bounded SI-03 producer check.
- `bulk-actions.postgres.test.ts` extended to 7 tests (owner scoping, private containment, SQL integrity).

## Phase 2.7C update

New suites: `rate-limit-policy.test.ts` (18 unit),
`distributed-rate-limiter.postgres.test.ts` (19),
`distributed-rate-limiter.multiprocess.postgres.test.ts` (3, real child
processes), `rate-limit-upgrade.postgres.test.ts` (2), plus 2 outbox deferral
cases in `tenant-outbound-messaging.postgres.test.ts`.

Post-2.7C regression on 2026-12-12: unit 1976 passed / 2 skipped (199 suites);
PostgreSQL 608 passed / 1 skipped (43 suites); lint 0 errors / 3 pre-existing
warnings; typecheck, test typecheck and build approved.

## Phase 2.7D test evidence

Environment: local disposable PostgreSQL (jest global setup creates one
database and runs every migration), fake WhatsApp provider, no real send.

```bash
cd backend
pnpm test                    # 200 suites passed, 1 skipped; 1982 passed, 2 skipped
pnpm test:postgres           # 49 suites passed; 652 passed, 1 skipped
npx jest --config=jest.postgres.config.js --runInBand distributed-semaphore
npx jest --config=jest.postgres.config.js --runInBand fair-work-selection
npx jest --config=jest.postgres.config.js --runInBand outbox-admission
npx jest --config=jest.postgres.config.js --runInBand fairness-upgrade
npx jest --config=jest.postgres.config.js --runInBand distributed-concurrency.multiprocess
npx jest --runInBand concurrency-policy
```

New 2.7D suites:
- `__tests__/postgres/distributed-semaphore.postgres.test.ts` (13)
- `__tests__/postgres/fair-work-selection.postgres.test.ts` (9)
- `__tests__/postgres/outbox-admission.postgres.test.ts` (5)
- `__tests__/postgres/fairness-upgrade.postgres.test.ts` (3)
- `__tests__/postgres/distributed-concurrency.multiprocess.postgres.test.ts` (3)
- `__tests__/unit/concurrency-policy.test.ts` (6)

Extended suites: `tenant-outbound-messaging` (+5), `campaign-execution` (+2),
`inbox-execution-parity` (+2).

All counts are actual executed tests. Skipped tests are reported separately and
never counted as passed.

## Phase 2.7E tests

Executed in this environment:

| Suite | Result |
| --- | --- |
| `require-active-session.test.ts` | 10/10 |
| `authorization-invalidation.test.ts` | 11/11 |
| `websocket-gateway-invalidation.test.ts` | 5/5 |
| `authorization-invalidation.postgres.test.ts` | 11/11 |
| `authorization-invalidation.multiprocess.postgres.test.ts` | 2/2 |
| `distributed-rate-limiter.postgres.test.ts` | 20/20 (includes the incompatible-configuration case) |
| `campaign-execution.postgres.test.ts` | 33/33 (includes the post-budget/post-slot opt-out barrier) |

Full runs: unit `202 passed, 2 skipped` suites (`2004 passed, 3 skipped`
tests); PostgreSQL `51 passed` suites (`667 passed, 1 skipped` tests);
frontend `111 passed` files (`674 passed` tests). The Pub/Sub emulator
transport suite is skipped because the emulator image is unavailable; it is not
counted as passed.

Commands:

```bash
cd backend
NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=6144" npx jest --runInBand
NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=6144" \
  npx jest --config=jest.postgres.config.js --runInBand
```

## Phase 2.7F additions

| Suite | Result |
|---|---|
| `tenant-bulk-actions.postgres.test.ts` | 10/10 |
| `authorization-invalidation.late-commit.postgres.test.ts` | 2/2 (reproduces the skip without holdback and the capture with holdback) |
| `admin-password-session-revocation.postgres.test.ts` | 2/2 |
| `bulk-scope.test.ts` | 7/7 |
| `bulk-actions.postgres.test.ts` (historical containment) | 7/7 |

The late-commit guarantee is bounded: the cursor never advances past rows
younger than the holdback (default 30 s), and the tail recheck covers longer
transactions within its depth. Handlers re-read authority, so a missed event
degrades cache freshness, never an authorization decision.

## Phase 2.7G: recovery, retention, storage and observability

New real-PostgreSQL suites:

| Suite | What it proves |
| --- | --- |
| `tenant-bulk-actions.postgres.test.ts` (16) | Includes 2.7G: commercial exclusion blocks a bulk send, close_tickets recovery uses the persisted target and leaves a replacement ticket open, attempt-token fence rejects a late writer |
| `bulk-claim.multiprocess.postgres.test.ts` (2) | Two independent Node processes claim disjoint items; a late writer in another process cannot finish after reassignment |
| `retention-maintenance.postgres.test.ts` (4) | Dry-run is non-destructive; only eligible transport rows are deleted; protected states survive; concurrent runs are safe; campaign predicate |
| `inbox-retention.postgres.test.ts` (4) | Parked events preserved with owner/reason, terminal-only purge, per-tenant cap without deletion, idempotency |

New unit suites:

| Suite | What it proves |
| --- | --- |
| `storage-orphan-cleanup.test.ts` (9) | Namespace, reference, in-flight, age, generation precondition, failed compensation, dry-run |
| `operational-observability.test.ts` (3) | Closed label set, truncation, lifecycle line |

Environment: the disposable PostgreSQL harness creates one database per run,
applies all migrations (including 88) and drops it. The fake storage adapter is
in-memory; no bucket is contacted. The worker cron endpoints are exercised in
`worker-app.test.ts`.

## Phase 2.7H stability and final regression

- **PostgreSQL integral runs:** two consecutive runs green. Run 1: 57 suites,
  697 passed, 1 skipped, exit 0. Run 2 (with `bulk-fairness` added): 58 suites,
  699 passed, 1 skipped, exit 0. The previously intermittent
  `baseline-invariants` teardown timeout did not reproduce; the drop is now
  hardened with `WITH (FORCE)` + bounded retry.
- **Multiprocess repetitions:** 40/40 green (10 each for
  `distributed-concurrency`, `bulk-claim`, `distributed-rate-limiter`,
  `authorization-invalidation`). The crashed-holder test no longer depends on
  child startup latency.
- **Unit/integration:** 207 suites, 2029 tests, all passed with
  `PUBSUB_EMULATOR_HOST` enabled (includes the real two-instance Socket.IO
  fanout over the Pub/Sub emulator).
- **New PostgreSQL suite:** `bulk-fairness.postgres.test.ts` (180/150/50 items,
  predeclared share bounds; 50/50/50 after the correction).
- **Late-commit suite:** holdback catches a late commit; without holdback the
  skip is reproduced as evidence; the bounded tail recheck catches it when the
  row is still inside the recheck depth.
- Full records: `INFRASTRUCTURE_STABILITY_REPORT.md` and
  `INFRASTRUCTURE_LOAD_TEST_REPORT.md`.

---

## Phase 2.8B AI configuration tests

```bash
# unit
pnpm --dir backend test -- --testPathPattern "ai-configuration-scope|external-tool-security|communication-line-cache"

# PostgreSQL (disposable database created by the jest global setup)
pnpm --dir backend test:postgres -- --testPathPattern \
  "ai-configuration-ownership|admin-ai-containment|ai-configuration-upgrade"

# full regression
pnpm --dir backend test
pnpm --dir backend test:postgres
pnpm --dir frontend test
```

Latest counts (Phase 2.8C.1): backend unit/integration 2052 passed (3 skipped); PostgreSQL 764 passed
(1 skipped); frontend 674 passed. No assertion was weakened and no unexecuted test is counted.
The backend count is eight lower than 2.8B because eight direct-runner assertions that dispatched
without an execution scope were replaced by the mandatory-boundary assertions and PostgreSQL
execution regressions.

Phase 2.8C adds `ai-execution-authorization.postgres.test.ts`, expands inbox/outbox and
configuration fixtures, and exercises upgrade 89 → 90. See [Phase 2.8C acceptance](AI_EXECUTION_SECURITY_ACCEPTANCE.md)
for executable evidence, current counts and commands. External providers and payloads are synthetic.

Phase 2.8C.1 adds `ai-private-execution.postgres.test.ts` (12 tests): default-deny gates,
tenant isolation, domain-permission intersection, live permission revocation, atomic rollback,
recovery/quarantine and two-connection fencing. The upgrade suite derives its expected migration count from the migrations directory.
The current full-run counts are recorded in the
[delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md) and
`odd/acceptance-report.md`. No real provider, Meta, HTTP or message call is made.

Phase 2.8D.2 adds `workflow-execution`, `workflow-execution-upgrade` and
`workflow-claim.multiprocess` PostgreSQL suites, plus `workflow-step.executors` and
`workflow-dag.runtime` unit suites. They cover admission/ownership/idempotency, state machines,
branches, joins, skipped propagation, every deterministic step type, limits, prototype pollution,
claim exclusivity, lease loss, obsolete tokens, checkpoints, recovery, cancellation, revocation,
deadline, budget, fairness, backpressure, foreign invisibility, blocked types, fresh/upgrade and
no automatic grants. Counts and residual failures are recorded in
`WORKFLOW_PHASE_2.8D.2_ACCEPTANCE.md`.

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
## Workflow waits (Phase 2.8D.4)

- `workflow-waits.postgres.test.ts`: 31 tests - suspension, ownership, closed
  catalogue, correlation window, replay, no fanout, expiry, cancellation,
  revocation, gate, resume authorization, DTO opacity, multiprocess consumption
  and a killed consumer.
- `workflow-waits-upgrade.postgres.test.ts`: 4 tests - 95 -> 96 upgrade preserves
  execution evidence, seeds only the closed catalogue, grants nothing.
- Unit: wait config schema validation and the wait/runnable type boundary.
- Run with the local disposable PostgreSQL runner:
  `DATABASE_URL=postgresql://... npx jest --config=jest.postgres.config.js --runInBand <file>`.
