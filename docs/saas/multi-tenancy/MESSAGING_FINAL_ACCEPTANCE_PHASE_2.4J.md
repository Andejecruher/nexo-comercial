# Messaging final acceptance — Phase 2.4J

Status: **technical closure candidate, not accepted**. Phase 2.4 is not
declared complete. No tenant is enabled, `TENANT_OUTBOUND_MESSAGING_ENABLED`
stays `false`, and no commit/push/merge/deploy was performed.

## Acceptance matrix

| Criterion | Initial state | Implementation | File | Test | Result | Remaining blocker |
| --- | --- | --- | --- | --- | --- | --- |
| Inbound capability enforcement | Pending (catalogued only) | Gate at ingestion and inbox consumer; parked event keeps owner, no commercial effects; resumable idempotently | `inbound-ingestion.service.ts`, `inbox-processor.service.ts` | `inbound-capability.postgres.test.ts` (4) | **Implemented and verified** | Inbound policy for retention/limits not coded |
| CRM capability enforcement | Catalogued, no enforcement | Verified that no tenant-aware CRM route exists: `crm` cannot be enforced without CRM isolation (out of scope) | `routes/*` | route-context inventory | **Parcialmente implementado** (catalog only) | CRM tenant isolation not in scope; tenant access stays blocked |
| Attachment HTTP matrix | Pending | Tenant-scoped download with opaque 404, namespace check, capability/permission checks; storage injectable | `tenant-messaging.routes.ts` | `tenant-messaging-http` attachment matrix (7) + legacy 404 integration (1) | **Implemented and verified** | Some listed cases (explicit revoked membership, unbound attachment) covered indirectly |
| Media worker PostgreSQL suite | Pending | Two workers, capability park, foreign line rejection, storage failure recovery on real PostgreSQL | `media-worker-capability.postgres.test.ts` | 4 | **Implemented and verified** | Full case list (rotation, tampered payload, file integrity) not exhaustive |
| Credential rotation negatives | Pending | Rotation bypass, alias invalidation, no fallback, inactive line | `communication-line-cache.test.ts` | 5 | **Implemented and verified** | HMAC secret rotation covered by the same alias path, not separately |
| Legacy route audit | Partial | Family-level mounted inventory with classifications | `LEGACY_ROUTE_SECURITY_AUDIT.md` | n/a | **Parcialmente implementado** | Per-endpoint matrix incomplete |
| Pub/Sub distributed | Blocked | Emulator available locally; fan-out and ingress suites executed | `docker-compose.dev.yml` | `websocket-gateway.adapter.fanout` (2) + `realtime-ingress` (13) | **Implemented and verified** | Environment-dependent; emulator stopped after the run |
| Frontend workspace | Provider not mounted | Provider mounted in the admin layout plus a minimal switcher; generation-guarded store | `app/(admin)/layout.tsx`, `tenant-workspace-switcher.tsx` | store (8) + provider/switcher (3) | **Implemented and verified** (unit/integration with mocked HTTP) | No full commercial dashboard |
| Migration upgrade | Not executed | Real 70→71 upgrade on a disposable DB with fixtures; constraints/enum/defaults checked | `00000000000071_tenant_capabilities` | upgrade script (ad hoc, evidence below) | **Implemented and verified** | n/a |
| Core seed | Previously verified | Full core seed twice on the upgraded DB | `prisma/seed` | 7 departments, 76 permissions, 5 roles, 0 capabilities | **Implemented and verified** | n/a |
| Backfill historical | Blocked | No reliable ownership source; unchanged | n/a | n/a | **Bloqueado** | Authorized mapping required |
| Independent review | Blocked | Package updated, not executed | `INDEPENDENT_SECURITY_REVIEW.md` | n/a | **Bloqueado** | No independent reviewer |

## Evidence

### Upgrade (real, disposable)
1. Created a disposable database and deployed migrations 1–70 from a copy of
   the schema/migrations directory without migration 71.
2. Inserted a synthetic tenant, user and branding row.
3. Deployed migration 71.
4. Verified: fixture preserved, `tenant_capabilities` rows = 0 (no implicit
   enablement), constraints `tenant_capabilities_*`, indexes
   `uq_tenant_capabilities_tenant_capability`,
   `idx_tenant_capabilities_tenant_enabled`,
   `idx_tenant_capabilities_capability`, and the six enum values.
5. Ran the core seed twice: 7 departments (second run 0 created / 7 updated), 76
   permissions, 5 roles, 0 capabilities.
6. Dropped the disposable database. The shared local database was not touched
   (it remains four migrations behind).

### Distributed realtime
- Started the existing `pubsub-emulator` compose service (local emulator image,
  port 8680). No production service was used.
- `websocket-gateway.adapter.fanout.test.ts`: 2/2 (two gateway instances,
  room emit and namespace broadcast). The stale fixture role `admin` was
  corrected to `SUPER_ADMIN` (panel roles are a closed set).
- `realtime-ingress.postgres.test.ts` against a freshly migrated disposable DB:
  13/13, including "delivers eager ingress through real Pub/Sub, the push
  handler and two Socket.IO replicas".
- Emulator stopped and disposable DB dropped afterwards.

### Attachment legacy route
- Integration test proves the legacy `content` and `signed-url` routes return
  404 for a tenant-owned attachment and never call signing or storage.

## Still open

- Exhaustive per-endpoint legacy audit (the matrix is family-level).
- Independent security review.
- Historical backfill (no reliable ownership source).
- Frontend pre-existing typecheck and structure-test failures in untouched
  files (`RegisterForm.tsx`, register/registro path) were not fixed: they are
  unrelated to the workspace flow and the workspace tests pass.

## Final classification

- Implementación técnica: substantial, with the inbound gate, HTTP matrix,
  media concurrency, rotation, Pub/Sub and upgrade now verified.
- Validación de pruebas: green for the executed suites (see `TESTING.md`).
- Verificación distribuida: **executed successfully** in this environment.
- Revisión independiente: **blocked**.
- Migración histórica: **blocked**.
- Autorización comercial: **not granted**.
