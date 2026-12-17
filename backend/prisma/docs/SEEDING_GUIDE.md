# Seeding guide

The single entrypoint is `../seed/index.ts`. It requires an empty-database baseline already
migrated with `prisma migrate deploy`; it never migrates, resets or pushes.

## Profiles

| Argument | Purpose |
| --- | --- |
| `core` (default) | Global RBAC catalogs, platform routing departments and the neighborhood catalog. |
| `demo` | Local SaaS dataset: plans, platform admin, Alfa/Beta workspaces, inventory and storefronts. |
| `scenarios` | Expired Gamma, suspended Delta and a rejected checkout. |
| `all` | `core`, then `demo`, then `scenarios`. |
| `verify` | Read-only consistency check; exits non-zero on any inconsistency. |
| `status` | Read-only dataset status. |
| `test` | Validates a disposable `nexo_seed_*` test destination; Jest suites own their fixtures. |

`prisma db seed -- <profile>` is the official command; `package.json` exposes
`db:seed:<profile>` shortcuts. Unknown arguments fail instead of falling back.

From the repository root, `pnpm saas:doctor` validates local prerequisites without printing
values and `pnpm saas:setup` runs migrations, `all` and `verify` through
`scripts/local/saas-local.sh`. The helper reads local passwords from `.env.saas-dev`
(`NEXO_SEED_*`, or the historical `NEXO_LOCAL_FIXTURE_*` names) and never prints or rewrites them.

## Destination policy

Writes require `NODE_ENV=development|test`, a loopback PostgreSQL URL, the database name in
`NEXO_SEED_DATABASE`, and the owner-placed comment `nexo:seed:local:v1` on that database.
`core` also requires `NEXO_SEED_ALLOW_CORE=1`; `demo`/`scenarios`/`all` require
`NEXO_SEED_ALLOW_DEMO=1` and outbound messaging, AI, workflow and external-effect gates
explicitly disabled. Demo passwords come from `NEXO_SEED_ADMIN_PASSWORD`,
`NEXO_SEED_OWNER_PASSWORD` and `NEXO_SEED_MEMBER_PASSWORD`; they are hashed with the
application password utility and never printed.

Detailed commands, accounts and recovery: `docs/saas/DATABASE_SEEDING_GUIDE.md`,
`docs/saas/DEMO_ENVIRONMENT_GUIDE.md` and `docs/saas/DEMO_USERS_AND_PERMISSIONS_MATRIX.md`
at the repository root.

## Idempotency

- New rows use deterministic identifiers derived from the dataset namespace.
- Existing tenants keep their slug, status, users, password hashes and capability overrides.
  If `nexo-demo-*` is taken, the new fixture uses `-local`; if both are taken, it aborts.
- Core catalogs insert missing rows only; they never rewrite operator edits.
- Inventory movements are replayed through their idempotency keys, and balances only change
  through `InventoryService`.
- Catalog images are written once through the local storage adapter and reused when the
  deterministic object already exists with the same content.
- A database-local advisory lock serializes seeder runs.

PostgreSQL integration tests create their own disposable databases and install the active
baseline; they do not load the demo dataset.
