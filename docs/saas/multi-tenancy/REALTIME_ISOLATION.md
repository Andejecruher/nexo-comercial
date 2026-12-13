# Realtime isolation (Phase 2.4G)

Status: **implemented and technically verified** for durable event ownership,
tenant-routed dispatch, connection/subscription authorization and periodic
revalidation. Frontend workspace switching is documented but not implemented.

## Actual architecture

- Socket.IO, namespace `/admin` (`WebsocketGatewayService`).
- Pub/Sub transport for durable events (`PubSubRealtimeTransport`), with the
  `@socket.io/gcp-pubsub-adapter` optional for multi-replica fan-out.
- `RealtimeOutboxEvent` is the durable outbox; `RealtimeOutboxRelay` publishes it;
  `RealtimeApiSubscriber` receives the push and hands events to the gateway.
- Ephemeral events (typing, AI stream, presence) bypass the outbox.
- No SSE/WebSocket alternative and no global mutable tenant state.

## Producer / consumer matrix

| Producer | Event family | Consumer | Channel after 2.4G | Authorization |
| --- | --- | --- | --- | --- |
| message orchestrator / message service | message created, inbox patch | gateway | `conversation:{id}`, `tenant:{tenantId}` | subscription + tenant room |
| conversations service | conversation updated/handover | gateway | `tenant:{tenantId}`, `user:{id}` (historical only) | tenant room |
| ticket service | ticket created/assigned/closed | gateway | tenant room | tenant room |
| delivery status service | message status changed | gateway | `conversation:{id}` + tenant room | subscription + tenant room |
| media service / outbox processor | conversation updated | gateway | tenant room | tenant room |
| reaction service | message updated | gateway | conversation room + tenant room | subscription |
| AI stream | chunk/done (ephemeral) | gateway | conversation room | subscription |
| presence / typing | ephemeral | gateway | namespace presence / conversation room | authenticated socket |

## RealtimeOutboxEvent ownership

Migration 69 adds `tenant_id`, `conversation_id` and `communication_line_id`:

- The notifier derives the tenant and line from the `conversations` row inside
  the same transaction; the event payload is never the source of ownership.
- A trigger rejects an event whose tenant does not own its conversation, whose
  line does not match the conversation line, or that references a missing
  conversation.
- `tenant_id` is immutable once set.
- Historical/infrastructure events keep `NULL` ownership and the explicit legacy
  behavior.
- The relay re-validates the persisted row against the payload before publishing;
  a payload whose tenant disagrees with the row is dead-lettered, never published.
- Payloads carry `tenantId` only after the row-derived value is applied.

## Connections and subscriptions

Connection:

- JWT access token required (identity + session `sid`).
- A socket is admitted when it has a platform panel role **or** at least one
  authorized tenant membership, and its session is still valid (unrevoked,
  unexpired) for an active user.
- Panel roles join `platform:admin`; a membership joins `tenant:{tenantId}` only
  when it grants `tenant.messaging.read`, for an active tenant and active user.
  Membership or `tenant.workspace.read` alone is **not** enough.
- Every open socket revalidates session, expiry, user status, tenant rooms and
  conversation subscriptions every 60 s; failures disconnect the socket.

Subscription (`conversation.subscribe`):

- UUID validation and conversation existence.
- Tenant-owned conversation: active membership of that tenant, active tenant,
  active user and `tenant.messaging.read`.
- Historical conversation (`tenant_id NULL`): existing global
  `conversaciones.view` / `tickets.view` guard.
- Knowing a conversation id, room name or tenant id never grants access.

## Dispatch rules

- Tenant-owned durable events and notifications are emitted **only** to the
  authorized tenant room, never to `platform:admin` and never to the whole
  namespace. A global admin role is not operational authorization; a platform
  administrator who is also a tenant member receives the event through that
  tenant room.
- Conversation-scoped events are emitted only to the authorized conversation
  room.
- A user room is used only for the assigned user of a **historical** event; for
  tenant-owned events it would bypass tenant room gating, so it is not used.
- Historical events (tenant `NULL`) go to the legacy platform room, not the
  whole namespace.
- Administrative platform events must carry minimal payloads and never tenant
  message content, phones, contacts or attachments.

## Revocation and residual window

- An authorization heartbeat revalidates every open socket every **60 seconds**:
  tenant rooms are recomputed and unauthorized conversation rooms are left.
- A suspended membership, suspended tenant or revoked permission therefore
  stops new deliveries within at most 60 seconds. It is **not** immediate.
- Session revocation: the access token carries `sid` (the refresh session
  `jti`). Connect and every heartbeat require the session row to exist, be
  unrevoked and unexpired, the access token to be unexpired and the user active.
  A revoked session is therefore dropped within at most 60 seconds. This is a
  bounded revalidation, **not** immediate push revocation.
- Refresh-token rotation deletes the previous session row; a socket bound to
  the old `sid` is disconnected at the next heartbeat and must reconnect with
  the new access token. This is intentional.

## Payload minimization

- Durable payloads are schema-validated.
- `storageKey`, `cdnUrl`, drive ids are stripped from serialized messages.
- No JWT, refresh token, WhatsApp credential or app secret is included.
- Tenant notification payloads (contact name, phone, preview) are delivered only
  to the owning tenant room, never to `platform:admin` and never to the full
  namespace.
- Filtering happens before publish/deliver, not in the frontend.

## Frontend contract (not implemented)

On tenant switch the client must: drop the previous subscriptions, clear
Zustand/cached operational data, ignore late events from the previous context
(for example by tagging events with the tenant id), and subscribe again through
the authorized handshake. Until that is implemented, tenant switching in the
frontend is not authorized for isolated operation.

## Phase 2.5F ticket room separation

Socket room families are now explicit per domain:

| Room | Required authorization |
| --- | --- |
| `tenant:{tenantId}` | active membership + `tenant.messaging.read` + `messagingRealtime` capability |
| `tenant:{tenantId}:tickets` | active membership + `tenant.tickets.read\|manage` + `tickets` capability |
| `conversation:{id}` | `canSubscribeToConversation` (messaging read or platform guard) |
| `platform:admin` | platform panel role (never tenant content) |
| `user:{id}` | legacy/historical direct events only |

Ticket-scoped durable events (`eventType` starts with `ticket.`, or an
`admin.notification` whose type starts with `ticket.`) are emitted to the ticket
room only. They are never emitted to the messaging tenant room and never to
`platform:admin` when they carry a tenant owner.

The 60 s authorization heartbeat revalidates both room families. Push-based
invalidation is not implemented; the residual window is up to 60 seconds for an
already-open socket. A ticket-only member is not disconnected for lacking
messaging permission, and a messaging-only member never joins the ticket room.

Verified by `websocket-gateway-ticket-rooms.test.ts` (5 tests). No distributed
Pub/Sub test was executed in this workspace.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
Ticket rooms were re-verified; the 60 s heartbeat window remains the documented revocation bound.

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
- The private template status stream is explicitly blocked (409) until a verifiable revalidation strategy exists in 2.6G.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

Added the campaign room family `tenant:{tenantId}:campaigns`, authorized by `tenant.campaigns.read|manage` + the `campaigns` capability, and the minimal durable `campaign.progress` event. Campaign events never reach the messaging/ticket rooms or `platform:admin`. Revocation is heartbeat-bounded (60s), not immediate.

## Phase 2.7E update

- Invalidation events now trigger immediate revalidation of the affected sockets
  on every gateway instance; the 60 s heartbeat remains the fallback and the
  documented convergence bound.
- A socket whose authoritative revalidation keeps failing is closed after 120 s
  without a successful check.
- Session revocation is per session (`sid`); independent sessions of the same
  user are not disconnected. Membership revocation removes all tenant rooms;
  a campaign permission change leaves the independently authorized ticket room.
- Platform roles are re-read from rows on each revalidation; the JWT role
  snapshot is not trusted indefinitely.
- Presence remains per-process best effort and is never an authorization input.
- SSE private template stream remains blocked.

Evidence: `REALTIME_AUTHORIZATION_AND_CACHE_INVALIDATION.md`,
`websocket-gateway-invalidation.test.ts` (5).
