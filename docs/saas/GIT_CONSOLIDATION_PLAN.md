# Phase 7.4 — Git consolidation plan

**Repository:** `Andejecruher/nexo-comercial` · **Branch:** `develop`
**Initial HEAD:** `98cea06` (`docs(saas): document phase 2.8 AI and workflow evidence`)
**Remote reference:** `origin/develop` at the time of the audit, 45 commits behind
the local branch before this consolidation (not re-fetched).

The working tree accumulated the whole 2.9C → 7.3 SaaS transformation without
intermediate commits. Historical per-phase states cannot be reconstructed
faithfully, so the commits below follow the **effective current state**,
grouped by responsibility and ordered by dependency. No historical state is
invented.

## Ordering principle

1. Schema and migrations first: everything depends on the Prisma models.
2. Tenant core before the modules that consume its context and capabilities.
3. Commercial domains (billing, platform admin, inventory, catalog) before
   the routing/runtime wiring that imports them.
4. Seeders after schema and domains.
5. Test alignment after the behavior it covers.
6. Frontend after the backend contracts it consumes.
7. Local environment and documentation last, because they describe the result.

## Commits

| # | Hash | Message | Responsibility | Depends on | Verification |
| - | ---- | ------- | -------------- | ---------- | ------------ |
| 1 | `825b245` | `feat(prisma): add billing, inventory, catalog and capability-source schema` | `backend/prisma/schema.prisma`, migrations 108–111 | — | `prisma validate`, fresh `migrate deploy` in the PostgreSQL suite |
| 2 | `e76e1db` | `feat(tenancy): enforce the owner permission policy and capability gates` | tenant services, repositories, controller, tenant/user routes, tenant OpenAPI, invalidation consumer, owner-policy unit suites | 1 | backend typecheck, tenant suites |
| 3 | `a20d842` | `feat(billing): add plans, subscriptions, checkout and simulated payments` | `backend/src/services/billing/*`, billing routes, billing/entitlement/domain suites | 1, 2 | billing and entitlement PostgreSQL suites |
| 4 | `fc4ec0b` | `feat(platform-admin): add the central administration API` | `platform-admin.service.ts`, platform routes, platform PostgreSQL suite | 1, 2 | platform-admin PostgreSQL suite |
| 5 | `f1907b4` | `feat(inventory): add multi-tenant inventory management` | inventory service, controller, routes, inventory suites | 1, 2, 3 | inventory PostgreSQL and contract suites |
| 6 | `b40e5e8` | `feat(catalog): add the commercial catalog and public storefront` | catalog service, image storage, tenant/public controllers and routes, catalog suites | 1, 2, 5 | catalog PostgreSQL and contract suites |
| 7 | `e687d17` | `feat(email): persist fake provider messages to a local outbox` | `fake-email.provider.ts`, its unit suite | 1 | unit suite |
| 8 | `a29146a` | `feat(api): wire SaaS modules into the server, worker and routes` | `routes/index.ts`, `server.ts`, `worker.ts`, `env.config.ts`, `swagger.config.ts` | 2–7 | backend typecheck and build |
| 9 | `1ab2678` | `feat(seed): centralize local database seeding` | `backend/prisma/seed/**`, seeding guide, seed scripts in `backend/package.json`, local mailbox, seeding PostgreSQL suite | 1–8 | `db:seed:verify`, idempotent replay |
| 10 | `ca216ac` | `test(backend): align suites with capability gates and migration snapshots` | Prisma mock, test env, existing tenant/upgrade/authorization suites | 1–9 | full backend suite |
| 11 | `c27179f` | `feat(frontend): integrate the SaaS workspace modules` | tenant admin pages, workspace components/hooks, tenant API clients, workspace suites | 8 | frontend typecheck and suite |
| 12 | `29f0467` | `feat(frontend): add the platform administration and billing consoles` | platform pages/components/hooks/clients, platform suite | 8 | frontend typecheck and suite |
| 13 | `d37771e` | `feat(frontend): add the public catalog, landing and onboarding surfaces` | storefront routes, catalog/landing components, register and owner welcome, public API clients and suites | 8, 11 | frontend typecheck and suite |
| 14 | `581d5c1` | `build(local): add the local SaaS stack and developer setup` | `docker-compose.saas-local.yml`, `scripts/local/*`, root scripts, Makefile, `.gitignore`, Dockerfile, `prod-migrate.sh`, env example | 8, 9 | `docker compose config`, local setup/smoke |
| 15 | `109c14e` | `docs(saas): record the local SaaS MVP evidence and guides` | phase acceptance reports, quickstart, seeding/demo guides, roadmap, checklist, backlog, README and `odd/` evidence | 1–14 | review only |
| 16 | `9b74507` | `style(frontend): format consolidated tenant API clients` | Prettier on `tenant-bulk-api.ts` and `tenant-campaigns-api.ts` | 11 | frontend lint delta |

A final documentation commit adds this plan, the Phase 7.4 report and the MVP
release notes.

## Excluded paths

| Path | Reason |
| ---- | ------ |
| `.atl/.skill-registry.cache.json`, `.atl/skill-registry.md` | Agent tooling cache/registry, not SaaS product work; `.atl/` is already ignored. |
| `skills-lock.json` | Skill installation lockfile owned by the agent tooling, not attributable to the authorized SaaS work. |
| `frontend/next-env.d.ts` | Generated by Next.js on every build. |
| `frontend/tsconfig.tsbuildinfo` | TypeScript incremental build artifact (already tracked, but generated). |
| `docker_nuke.sh` | Untracked destructive host-wide helper; must not be modified and is not a project deliverable. |

## Safety checks applied to every commit

- Explicit path staging, never `git add .` or `git add -A`.
- `git diff --cached --check` before each commit.
- Secret scan over all candidate files before the first commit.
- No `--no-verify`, no history rewrite, no reset, no push.
