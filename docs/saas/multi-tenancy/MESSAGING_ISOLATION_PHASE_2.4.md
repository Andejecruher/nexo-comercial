# Phase 2.4 — Messaging & Inbound Tenant Isolation (partial)

Status: **partially implemented and verified**. Phase 2.4 is **not** complete and
must not be declared so. This document records exactly what is enforced by the
database and application code today, what remains open, and how it was verified.

## Scope delivered in this checkpoint

### 2.4B — Messaging persistence ownership

Migration `00000000000066_harden_messaging_tenant_isolation` (expand phase):

- Adds tenant ownership columns:
  - `conversations.conversation_tenant_id`
  - `conversation_meta.tenant_id`
  - `messages.tenant_id`
  - `assignments.tenant_id`
  - `inbox_events.tenant_id` and `inbox_events.communication_line_id`
- Adds supporting indexes and `uq_conversations_tenant_id_id` /
  `uq_communication_lines_tenant_id_id` unique indexes required by composite FKs.
- Adds `uq_communication_lines_whatsapp_phone_number_id` so the provider routing
  key resolves to exactly one line before any tenant is known.
- Replaces `ON DELETE SET NULL` tenant FKs (`citizens`, `tags`, `departments`)
  with `ON DELETE RESTRICT`, and adds RESTRICT FKs for the new messaging columns.
- Adds the `enforce_tenant_owner_not_nulled` trigger to every tenant-owned
  messaging table: a row that already has a tenant cannot be updated back to
  `NULL` (which would otherwise turn it into a "historical" row).
- Adds `NOT VALID` composite FKs plus consistency triggers so a child row cannot
  reference a parent that belongs to another tenant, including the `NULL`
  weakness of `MATCH SIMPLE` foreign keys.

Migration `00000000000065_add_tenant_to_communication_line` was corrected in
place (it was untracked and never applied; it referenced a non-existent quoted
`"externalIdentifier"` column). `(channel, external_identifier)` remains the
globally unique provider routing identity from migration 59; tenant ownership is
recorded separately and is never part of the external routing uniqueness.

No historical row is assigned to any tenant. There is no "first tenant"
fallback. Rows without an owner stay `NULL` and are unreachable from tenant
scopes.

### 2.4E — Inbound / webhook tenant derivation

- `ConversationRepository.resolveInboundLine(phoneNumberId)` resolves the
  receiving line from `whatsapp_phone_number_id` or `external_identifier`,
  requires exactly one active match, and returns its `tenantId`. Zero matches
  and ambiguous matches fail closed.
- `InboundIngestionService.ingest` resolves the line **before** any write,
  derives the scope from the resolved line (`verifiedTenantCrmScope` for owned
  lines, explicit historical scope only for legacy ownerless lines), and
  persists `tenant_id` and `communication_line_id` on the inbox event.
- Citizen, conversation, conversation meta, message and assignment rows are
  created with the line tenant. Retried `wamid`/line mismatches throw instead of
  reassigning ownership.
- The webhook fallback path (when eager ingestion is disabled) now resolves the
  line and persists tenant/line too; an unknown line fails closed with a 500 so
  Meta retries instead of persisting an ownerless event.
- The AI orchestration path is explicitly blocked for tenant-owned lines
  (`TENANT_AWARE_INBOUND_BLOCKED`) until the AI runtime is tenant-aware. This is
  intentional: the orchestrator still writes through historical scopes.

Signature verification (`metaSignature.middleware.ts`) already validates the
HMAC over the raw body for every line and every WABA in a batched payload, with
no historical-secret fallback. No change was required there.

## Verified evidence

- `prisma validate`: passes.
- `prisma migrate deploy` on a fresh disposable PostgreSQL database
  (`phase24_verify`): all 66 migrations apply cleanly.
- PostgreSQL Jest suite: **16/16 suites, 110 passed, 1 skipped, 111 total**.
- New real-PostgreSQL suite `messaging-tenant-isolation.postgres.test.ts`
  proves: same phone can exist in two tenants; reused `whatsapp_phone_number_id`
  is rejected; cross-tenant conversation/message/inbox references are rejected;
  clearing a conversation tenant is rejected; inbound ingestion derives ownership
  from the line; a retried `wamid` cannot change tenant; line resolution is
  unambiguous.
- Unit Jest suite: **182/182 suites passed, 1807 passed, 2 skipped, 1809 total**.
- `tsc --noEmit`, `tsc --noEmit -p tsconfig.test.json`, `npm run build` pass.
- `npm run lint`: 0 errors, 3 pre-existing warnings in
  `department.repository.ts`.

## 2.4C / 2.4D closure (messaging persistence integrity + mandatory scopes)

Implemented on `develop`, additive only, commercial operation still disabled.

**Mandatory repository scopes (2.4D).** New
`backend/src/repositories/messaging-scope.ts` defines runtime-validated,
branded scopes with no default and no optional `tenantId`:

- `tenant` — built only from an authorized `TenantContext` plus a `read`/`write`
  capability; validated against `tenant.messaging.read` and, for writes,
  `tenant.conversations.manage`.
- `verified-tenant` — issued only by trusted server code that already resolved
  the tenant from a verified row (inbound line, worker-owned record).
- `platform-historical` — explicit legacy compatibility; only ever sees
  `tenant_id IS NULL`.
- `infrastructure` — routing/identity lookups before the tenant is known; cannot
  read or write messaging records.

`MessageRepository` and `ConversationRepository` require this scope in their
constructor; every data method validates it at runtime before touching Prisma.
A plain object or JSON payload cannot impersonate a scope because only the
factories attach the private brand. `withCrmScope`/tenant merges apply the
tenant filter last, and the legacy consumers (`routes/index.ts`, worker, outbox,
campaigns, AI runtime, webhook fallback) pass explicit historical scopes, so
their historical behavior is preserved while unadapted consumers stay blocked.

**Tenant HTTP boundary (2.4C).** `tenant-messaging.controller.ts` and
`tenant-messaging.routes.ts` mount `/api/v1/tenant/messaging` separately from the
legacy `/conversations` router. Every request runs
JWT → `resolveTenantContext` → `requireTenantPermission` → controller →
scoped repository. The tenant is never read from the URL, query or body.
Reads require `tenant.messaging.read`; writes require
`tenant.conversations.manage`. `POST /conversations/:id/messages` is an explicit
403 (`TENANT_MESSAGING_SEND_NOT_ENABLED`): no outbound send exists and
`tenant.messaging.send` is never created. Owner does not auto-receive the new
permissions.

**Persistence integrity (migration 67).** Additive: the owner-immutability
function now rejects reassignment (not just clearing), `message_statuses`
cannot change parent message, `attachments` cannot bridge message/citizen
tenants, `conversation_reads` require an active member of the owner tenant, and
`assignments` require an active membership. The two messaging permissions are
inserted into the catalogue idempotently and never granted to a role.

**Verified evidence (this change):**

- `tsc --noEmit`: 0 errors. `tsc --noEmit -p tsconfig.test.json`: 0 errors.
- Unit Jest: **182/182 suites passed, 1807 passed, 2 skipped, 1809 total**
  (matches the pre-change baseline exactly).
- PostgreSQL Jest: **18/18 suites, 153 passed, 1 skipped, 154 total**
  (baseline was 16/16, 110 passed; +2 suites / +43 tests).
- New `tenant-messaging-http.postgres.test.ts` runs the full 28-case HTTP matrix
  on a freshly migrated disposable database: 401/400 context errors; no
  membership, suspended membership, suspended tenant, platform SUPER_ADMIN
  without membership and Owner without grant all get 403; A/B/dual-membership
  reads never cross partitions; a `tenantId` query filter cannot widen scope; a
  foreign conversation returns 404 on detail, messages and writes; cross-tenant
  assignee is 422; own-tenant assign/transfer/read/status succeed; POST messages
  is rejected without writing even with a foreign `tenantId` in the body.
- New `messaging-child-integrity.postgres.test.ts` proves (against real
  PostgreSQL) each migration-67 rule plus runtime scope enforcement: missing or
  forged scopes throw, infrastructure cannot read/write, read cannot write, and
  a historical scope never returns tenant-owned rows.
- Note: the former `conversation-cycle.postgres.test.ts` dependency on a seeded
  active WhatsApp line was fixed in 2.4F by owning the fixture line inside the
  suite.

## 2.4F — Outbound messaging, Outbox and worker isolation

Implemented on `develop`, additive only. Commercial operation is still
disabled. Full detail: [OUTBOUND_MESSAGING_ISOLATION.md](OUTBOUND_MESSAGING_ISOLATION.md),
[WORKERS_AND_EVENTS.md](WORKERS_AND_EVENTS.md) and
[SECURITY_MATRIX.md](SECURITY_MATRIX.md).

- **Send authorization.** `tenant.messaging.send` was added to the permission
  catalogue, `TENANT_ASSIGNABLE_PERMISSION_SLUGS`, the seed and migration 68.
  It is not granted to Owner or to any platform role.
- **Operational availability.** `TenantOutboundMessagingGate` reads
  `TENANT_OUTBOUND_MESSAGING_ENABLED` (server config, default `false`). A
  permission alone never enables the module. The gate is checked before the
  service and the HTTP boundary stays closed by default.
- **Outbox ownership.** Migration 68 adds `tenant_id`, `message_id`,
  `communication_line_id`, `actor_user_id` and `correlation_id` to
  `outbox_events`, with composite `ON DELETE RESTRICT` FKs to
  conversations/messages/lines, owner-consistency and immutability triggers,
  and per-partition idempotency indexes. Historical events stay `NULL`.
- **Transactional persistence.** `TenantOutboundMessagingService` validates the
  context, conversation, contact and line, then writes `Message` and
  `OutboxEvent` in one transaction with an advisory lock on the tenant-scoped
  idempotency key. No provider call happens inside the transaction.
- **Worker isolation.** `OutboxProcessorService` routes tenant events to a
  separate path that rebuilds ownership from rows, revalidates tenant,
  membership, user, permission and line, and resolves credentials only for the
  event line with `allowDefault: false`. Historical events keep the legacy path.
- **Idempotency and recovery.** Scoped keys prevent cross-tenant collisions;
  the atomic claim/lease prevents concurrent processing; retries preserve
  ownership; ambiguous provider outcomes are quarantined as `uncertain` and are
  never resent automatically.

**Verified evidence (this change):**

- Unit Jest: **183/184 suites (1 skipped), 1821 passed, 2 skipped**. Baseline was
  182/1807; +1 suite and +14 tests.
- PostgreSQL Jest on a fresh disposable database: **19/19 suites, 191 passed,
  1 skipped**. Baseline was 18/18, 153 passed; +1 suite and +34 tests
  (`tenant-outbound-messaging` 36, HTTP +2).
- `tsc --noEmit`, `tsc --noEmit -p tsconfig.test.json`, `npm run build` and
  `npm run lint` (0 errors, 3 pre-existing warnings) pass.
- Permission seed on a disposable database: idempotent (76 permissions twice),
  `tenant.messaging.send` present, 0 tenant-role grants and 0 platform-role
  grants. The full `core` seed entrypoint currently fails to compile on a
  pre-existing `departments.seed.ts` unique-key type error unrelated to this
  change; permissions were seeded directly.
- `conversation-cycle.postgres.test.ts` no longer depends on an ambient seeded
  line: it creates and owns its fixture line and passes with an extra active
  historical line present.

## Open items (why 2.4 is not complete)

3. **AI runtime tenant awareness** — tenant-owned inbound events are blocked,
   not processed. The runtime must resolve tenant context before this is opened.
4. **Backfill** — no historical ownership backfill exists because there is no
   trustworthy ownership source. Historical rows remain `NULL`; any future
   backfill must be explicit, idempotent and dry-run first.
5. **Independent security review** — unavailable in this environment; the
   review performed here is non-independent.
6. `prisma migrate diff` still reports pre-existing baseline drift (raw FKs and
   `dbgenerated` defaults introduced by earlier migrations). This is not used as
   a gate.

Commercial operation (outbound sending, campaigns, workers) remains disabled
for tenant-owned data. 2.4F implements the outbound/outbox/worker path
technically; it does not authorize operating it.

## Phase 2.4G update

2.4G adds three isolated surfaces without changing the 2.4B–2.4F guarantees:

- **Delivery receipts** are bound to the receiving line and tenant. The
  repository rejects a receipt from another line, and `read` cannot be degraded
  by a late failure. See `DELIVERY_STATUS_AND_RECONCILIATION.md`.
- **Media** workers rebuild ownership from rows, verify line/message/conversation
  tenancy before downloading and store new objects under
  `tenants/{tenantId}/messages/...`. See `MEDIA_ISOLATION.md` and
  `STORAGE_ISOLATION.md`.
- **Realtime** outbox events have a persisted, immutable tenant owner; dispatch
  goes to tenant rooms; subscriptions require membership, tenant status and
  `tenant.messaging.read`; authorization is revalidated every 60 seconds. See
  `REALTIME_ISOLATION.md`.

Still open: Attachment tenant ownership for unbound uploads, frontend workspace
switching, per-tenant enablement, historical media backfill, independent security
review. Phase 2.4 is still **not** complete and commercial operation stays
disabled.
