# Outbound messaging isolation (Phase 2.4F)

Status: **implemented and verified technically; commercial operation remains
disabled**. This is not the completion of Phase 2.4 and not a security approval.

The goal of this checkpoint is that one outbound message is authorized,
persisted, scheduled, processed and sent using only its company's rows and
credentials.

## What is enforced

| Control | Where |
| --- | --- |
| Tenant and membership resolved from JWT + `X-Tenant-ID` | `tenant-context.middleware.ts`, `TenantContextService` |
| `tenant.messaging.send` permission (never auto-granted) | `tenant-membership.repository.ts`, migration 68, seed |
| Module availability independent from RBAC | `tenant-messaging-availability.ts` + `TENANT_OUTBOUND_MESSAGING_ENABLED` (default `false`) |
| Conversation ownership | `ConversationRepository` with a mandatory tenant scope |
| Line ownership, channel and configuration | `TenantOutboundMessagingService.assertUsableLine` |
| Message + outbox atomicity | one Prisma transaction in `TenantOutboundMessagingService.send` |
| Persistent outbox owner | `outbox_events.tenant_id/message_id/communication_line_id/actor_user_id` |
| Cross-tenant references rejected by PostgreSQL | composite FKs + owner-consistency triggers (migration 68) |
| Worker context rebuilt from rows | `OutboxProcessorService.processTenantEvent` |
| Credentials strictly from the event line | `WhatsAppProvider.send(payload, { lineId, allowDefault: false })` |
| Idempotency per tenant | scoped key `tenant:<tenantId>:<clientKey>` + partial unique indexes |
| Lease / concurrency | atomic `updateMany` claim with `locked_at` / `locked_by` |
| Revocation before send | tenant, membership, user, permission and line revalidated |

## HTTP sequence

```mermaid
sequenceDiagram
  participant C as Client
  participant M as Middleware
  participant Ctl as TenantMessagingController
  participant S as TenantOutboundMessagingService
  participant DB as PostgreSQL

  C->>M: POST /api/v1/tenant/messaging/conversations/:id/messages<br/>JWT + X-Tenant-ID + Idempotency-Key
  M->>M: authMiddleware
  M->>DB: resolve TenantContext (user, tenant, membership, roles)
  M->>M: requireTenantPermission(tenant.messaging.send)
  M->>Ctl: send
  Ctl->>Ctl: module gate (server config, default disabled)
  Ctl->>S: send(context, conversationId, body, key)
  S->>S: active membership, active tenant, send permission
  S->>DB: conversation scoped by tenant
  S->>DB: line scoped by tenant (active, WhatsApp, configured)
  S->>DB: BEGIN; advisory lock(scoped key)
  S->>DB: replay lookup by (tenant_id, idempotency_key)
  S->>DB: INSERT message (tenant from scope)
  S->>DB: INSERT outbox event (owner + message + conversation + line + actor)
  S->>DB: COMMIT
  S-->>Ctl: { messageId, outboxEventId, isReplay }
  Ctl-->>C: 201 (or 200 on replay)
```

The tenant is never read from the body, query or job payload. `X-Tenant-ID` is
only a request for context; the server verifies the membership.

## Outbox model

`outbox_events` is a tenant-owned delivery intent. Tenant events persist:

- `tenant_id` — immutable owner, set once from an authorized context.
- `message_id` and `conversation_id` — the exact rows the intent belongs to.
- `communication_line_id` — the only line the worker may use.
- `actor_user_id` — the member whose authorization was checked at enqueue.
- `correlation_id` / `idempotency_key` — the tenant-scoped key.

The JSON payload keeps only the WhatsApp payload and a line hint. It is never
the source of ownership: the worker ignores its `lineContext` for routing.
Historical events keep `tenant_id = NULL` and remain on the legacy path.

PostgreSQL guarantees (migration 68):

- `(tenant_id, conversation_id)` → `conversations(conversation_tenant_id, id)`
- `(tenant_id, message_id)` → `messages(tenant_id, id)`
- `(tenant_id, communication_line_id)` → `communication_lines(communication_line_tenant_id, id)`
- all `ON DELETE RESTRICT`, `NOT VALID` for historical rows but enforced on new writes;
- owner-consistency trigger closes the `MATCH SIMPLE` NULL gap and requires
  message, conversation and line for every tenant event;
- owner is immutable (cannot be cleared or reassigned);
- message/conversation/line/actor links are immutable;
- idempotency is unique per partition (historical vs each tenant).

## Worker sequence

```mermaid
sequenceDiagram
  participant P as OutboxProcessor
  participant DB as PostgreSQL
  participant W as WhatsAppProvider

  P->>DB: load event by id
  P->>P: terminal/lease check
  P->>P: module availability (park if disabled)
  P->>DB: atomic claim (status=sending, locked_at, locked_by)
  P->>DB: tenant, line, message, conversation by id AND tenant_id
  P->>DB: membership + user + permission of actor_user_id
  alt ownership or revocation invalid
    P->>DB: dead_letter + message deliveryState (no provider call)
  else valid
    P->>W: send(payload, { lineId, allowDefault: false })
    W-->>P: wamid (or error)
    P->>DB: checkpoint wamid
    P->>DB: TX bind message.externalMessageId + event sent
  end
```

If the provider already returned a `wamid`, a later local failure retries only
the checkpoint: the message is never resent. Ambiguous transport outcomes
(`AbortError`, `TimeoutError`, `TypeError`) are terminal with
`deliveryState = uncertain` and are not retried automatically.

## Credential resolution

Only `WhatsAppLineConfigResolver` is used, with the event's
`communication_line_id` and `allowDefault: false`. Therefore:

- no default/global line fallback;
- no fallback to another line of the same tenant;
- no historical line fallback;
- no credentials in Cloud Tasks payloads, logs or DTOs;
- the line cache is keyed by line id and has a TTL, so rotation is picked up
  after expiry (documented limitation: no active invalidation in this path).

## Idempotency semantics

Three different duplicate risks are distinguished:

1. **Intent duplication** (double click, HTTP retry, timeout): prevented by the
   tenant-scoped key, the advisory lock and the message/outbox unique indexes.
   Replays return the original ids; a reused key with different content is 409.
2. **Internal processing duplication** (duplicate Cloud Task, worker restart):
   prevented by the atomic outbox claim and lease.
3. **External provider duplication**: *not* guaranteed. If the process dies
   after Meta accepted the message and before the `wamid` checkpoint, the
   outcome is ambiguous. The system does not promise exactly-once delivery; it
   documents at-least-once intent with an uncertain-outcome quarantine.

Delivery semantics: provider API success means **accepted**, not delivered.
Delivery/read receipts remain the webhook `MessageStatus` timeline and are
completed in a later checkpoint.

## Revocation and suspension policy

For commercial sends started by a user, the worker revalidates before sending:

| Condition revoked after enqueue | Result |
| --- | --- |
| User inactive / membership suspended | `dead_lettered`, `ACTOR_MEMBERSHIP_REVOKED` or `ACTOR_USER_INACTIVE` |
| Send permission removed | `dead_lettered`, `MESSAGING_SEND_PERMISSION_REVOKED` |
| Tenant suspended | `dead_lettered`, `TENANT_NOT_ACTIVE` |
| Line inactive / not WhatsApp / not configured | `dead_lettered`, explicit reason |
| Line missing | `dead_lettered`, never falls back |
| Module availability disabled | parked (`pending`), not sent; revalidated when enabled |

Once a provider call is in flight it cannot be cancelled; the system never
promises cancellation of an external call that was already sent.

## Message states

Existing models are reused: `OutboxEventStatus` (`pending`, `sending`, `sent`,
`failed`, `dead_lettered`) plus `messages.meta.deliveryState`
(`failed`, `uncertain`, `cancelled`) and `MessageStatus` for provider receipts.
No new enum was invented.

## Tests

- Unit: `tenant-outbound-authorization.test.ts` (14) covers the gate, context
  guards, send capability and tenant-scoped keys.
- PostgreSQL: `tenant-outbound-messaging.postgres.test.ts` (36) covers
  authorization, idempotency, atomic rollback, cross-tenant constraints,
  immutability, RESTRICT deletes, worker line isolation, payload tampering,
  no-fallback, revocation, module pause, concurrency, expired lease, uncertain
  result and retry ownership.
- HTTP: `tenant-messaging-http.postgres.test.ts` (30) keeps the send boundary
  closed and proves permission vs. availability separation.

## Blocked consumers

Campaigns (non-isolated), AI-initiated sends, automations, tickets, attachments,
templates without verified ownership, bulk operations and realtime events remain
blocked for tenant-owned data. They may not reach the new send path indirectly.

## Limitations

- No historical ownership backfill exists.
- Independent security review is still unavailable; the review here is
  non-independent.
- Exactly-once provider delivery is not claimed.
- The line credential cache is TTL-based for ordinary reads; security-sensitive
  paths (HMAC verification, tenant send, media download) bypass it and re-read
  the line, and invalidation clears every alias.
- Commercial operation stays disabled until the remaining security and rollout
  checkpoints are complete.

## Phase 2.4G update

- Recovered leases are fenced by `send_attempted_at`/`send_attempt_token`
  (migration 69). A worker that recovers a lease whose previous attempt may have
  reached the provider quarantines it as uncertain; it does not resend.
- A definitive provider rejection still follows the bounded retry policy; an
  ambiguous transport error does not.
- The wamid checkpoint remains before the final transaction.
- Delivery/read receipts are now contextualized by line and tenant, closing the
  loop opened in 2.4F (provider acceptance is not delivery).
- Per-tenant enablement is not implemented; the strategy is in `ROLLOUT_PLAN.md`.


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



## Phase 2.6F update

Campaign-origin outbox events now carry `campaign_recipient_id`; the same tenant outbox worker revalidates the campaign execution before send. No second dispatcher exists.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).

## Phase 2.7C update

Individual tenant messaging and campaign intents now share a per-line token
bucket plus a per-tenant quota. The destination anti-spam counter is scoped by
line and hashed. The historical campaign worker and direct provider callers
remain outside the shared budget; no global coverage is claimed.
