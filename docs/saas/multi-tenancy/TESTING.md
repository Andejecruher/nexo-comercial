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
