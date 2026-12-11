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
