# 04.4-B — Receive-only PostgreSQL principal

**Scope:** T3, S1 and S7. Catalog and behavioral evidence against disposable PostgreSQL 16, not a future deployed host or production credential audit.

## Effective catalog

Authenticated `current_user` and `session_user` were both `nexo_receive`. The test checks role attributes, incoming role memberships and object ownership dependencies. The role has no inheritance/memberships, object ownership, superuser, RLS bypass, replication, database creation or role creation. In the disposable SaaS database the role can connect, cannot create or use temporary objects, has `USAGE` but not `CREATE` on `saas`, and has neither on `public`.

The complete effective **application** routine allowlist in `saas` was exactly:

| Signature | Owner | Mode |
| --- | --- | --- |
| `accept_receive_only_whatsapp_delivery(jsonb)` | `nexo_migrator` | `SECURITY DEFINER` |
| `claim_receive_only_whatsapp_batch(uuid, integer)` | `nexo_migrator` | `SECURITY DEFINER` |
| `process_receive_only_whatsapp_batch(uuid, uuid)` | `nexo_migrator` | `SECURITY DEFINER` |
| `read_receive_only_whatsapp_directory(uuid)` | `nexo_migrator` | `SECURITY DEFINER` |
| `retry_receive_only_whatsapp_batch(uuid, uuid)` | `nexo_migrator` | `SECURITY DEFINER` |

All five have fixed `search_path=pg_catalog, saas, pg_temp` and direct `EXECUTE` to `nexo_receive` from the owner, without grant option, `PUBLIC` or another grantee. The effective routine inventory excludes dispatch, receipt processing, media, shared simulation and platform/admin operations. **Indirect access observed:** 36 extension members of `pgcrypto` in the `saas` namespace are invoker functions reachable via `PUBLIC EXECUTE`; these are not app ports or direct receive grants. PostgreSQL built-ins in system namespaces are outside this application ACL inventory.

Effective checks found no table, column or sequence privileges in `saas` or `public`. `nexo_migrator` owns the `saas` schema and the checked credential, conversation/meta/message, inbox/batch, send, media and pilot tables; these tables have RLS enabled and forced. The test also separates the receive functions' scope from runtime data access: two tenants each have a projected contact matching the same phone. On one reused `nexo_runtime` pool connection (same backend PID), no request context sees neither contact; each tenant sees only its own contact; the wrong membership receives `403 tenant_access_denied`; tenant and session settings reset after the transaction. The focused receive suite also exercises pilot-scoped batch recovery, contention, and restart.

## Reproduction and observed results

Use the cached `postgres:16-alpine`, `nexo-comercial-dev-api:latest` and `gcr.io/google.com/cloudsdktool/google-cloud-cli:emulators` images over `docker --host unix:///var/run/docker.sock`, with `--pull=never`. PostgreSQL ran in a new `--network none` namespace without published ports; the test/emulator containers joined **only that namespace**. PostgreSQL and Pub/Sub listened on loopback (`127.0.0.1:5432`, `127.0.0.1:8680`). Source inputs were read-only and copied to a temporary directory inside the runner, with explicit disposable URLs and no project env files.

1. **Fresh (exit 0):** On the empty disposable `nexo_phase01_saas_test` DB, load `backend/prisma/saas/roles.sql` as bootstrap; run `./node_modules/.bin/prisma migrate deploy --schema prisma/saas/schema.prisma` as `nexo_migrator` (21 applied); load `seed-catalog.sql`, `tests/core.sql` and `seed-dev.sql` from `backend/prisma/saas/`.
2. **Populated upgrade (exit 0):** In a separate disposable cluster, apply the base SaaS SQL/migrations from `23747b93cedb18585495b20d84c5bacd2fe17c3d` (20 applied) and seed the catalog and dev fixtures. Verify `nexo_receive` does not yet exist; apply `backend/prisma/saas/prepare-receive-role.sql` as bootstrap twice. Apply the candidate with the same Prisma command (21 applied). Compare the original two tenant/citizen rows before and after; both matched exactly.
3. **Both setups:** Check the prepared role is `NOLOGIN NOINHERIT` before assigning only a fixture login. In the separate disposable `nexo_phase01_legacy_test` database, run `./node_modules/.bin/prisma migrate deploy --schema prisma/schema.prisma` (60 legacy migrations applied, unchanged). Generate both clients with `./node_modules/.bin/prisma generate --schema prisma/schema.prisma` and `./node_modules/.bin/prisma generate --schema prisma/saas/schema.prisma`. Supply the usual SaaS test role URLs plus `SAAS_TEST_LEGACY_DATABASE_URL` pointing to the loopback fixture database as `nexo_migrator` with `schema=public`. Run the exact focused command in [Inbound side-effects validation](INBOUND_SIDE_EFFECTS_VALIDATION.md). Each mode passed all 9 selected cases including the live catalog check; 27 cases per run were not selected.

The SQL permissions inventory is limited to the disposable SaaS DB and named schemas; the separate legacy fixture proves no observed cross-persistence automation, not a general PostgreSQL cluster isolation guarantee. No production role, migration, credential, or external provider was changed or tested.
