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

## Open items (why 2.4 is not complete)

1. **2.4C HTTP isolation** — CRM/messaging HTTP handlers still build
   `historicalPlatformCrmScope`; `tenantCrmScope` is not wired into the HTTP
   flow (Authentication → TenantContext → Membership → Module Availability →
   Tenant Permission → Service → Repository). Tenant-owned messaging rows are
   not yet reachable through the tenant HTTP path, so operational messaging
   remains blocked.
2. **2.4D repository scope** — `MessageRepository` and the conversation/meta/
   read/status/attachment/assignment repositories still expose unscoped read
   methods. They are not a cross-tenant leak when called with a historical scope
   (that scope only sees `tenant_id IS NULL`), but they cannot enforce tenant
   reads. Full scope threading and call-site adaptation are pending.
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

Commercial operation (outbound sending, campaigns, workers) remains disabled for
tenant-owned data.
