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
