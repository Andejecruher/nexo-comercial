# Realtime Authorization and Cache Invalidation

**Phase:** 2.7E
**Findings:** SI-08 (WebSocket revocation / presence), SI-09 (line cache)
**Status:** Implemented and verified at the process level with real PostgreSQL
and two independent processes. No tenant is enabled.

## 1. SI-08 — WebSocket authorization

`backend/src/services/realtime/websocket-gateway.service.ts`

### Identity

- The handshake verifies the access token (`socketAuthMiddleware`).
- `socket.data.user` keeps `userId`, roles snapshot, `sessionId` (the access
  token `sid`) and token expiry.
- A socket is connected only if the session row, session owner, user status and
  tenant/membership/role/permission/capability state authorize at least one
  workspace (or a panel room).
- Tokens without `sid` are rejected: no permanent user-level fallback.

### Rooms (server-derived only)

| Room | Authorization |
| --- | --- |
| `platform:admin` | Panel role re-read from `user_roles` on each revalidation |
| `tenant:{id}` | Active membership + active tenant/user + `tenant.messaging.read` |
| `tenant:{id}:tickets` | Same + `tenant.tickets.read|manage` + `tickets` capability |
| `tenant:{id}:campaigns` | Same + `tenant.campaigns.read|manage` + `campaigns` capability |
| `conversation:{id}` | Per-subscription `authorizeSubscribe` (ownership) |
| `user:{id}` | Only used for historical events; tenant payloads do not use it |

A client-supplied room name is never trusted; rooms are joined by the server.
A messaging permission never implies ticket or campaign access and vice versa.
Platform admin never implies tenant content.

### Heartbeat, revalidation and the demonstrated bound

- Nominal interval: `AUTHORIZATION_REVALIDATE_MS = 60_000` (one minute).
- Each cycle re-reads the session, user status, platform roles, tenant rooms,
  ticket rooms, campaign rooms and conversation subscriptions; unauthorized
  rooms are left.
- On repeated revalidation errors (for example PostgreSQL unavailable), a socket
  is closed when the last successful validation is older than
  `MAX_AUTHORIZATION_STALENESS_MS = 120_000`.
- This is a **demonstrated bound, not an SLA**: event-loop pauses, congestion and
  dependency availability can delay the timer; the access token's own expiry is
  the final cap.

### Invalidation-driven convergence

`applyAuthorizationInvalidation` receives the event on **each** gateway instance
and targets only its own sockets:

| Subject | Target |
| --- | --- |
| `session` | sockets whose `sessionId` matches; independent sessions stay |
| `user` | all sockets of that user |
| `platform_authorization` | all sockets of that user; platform roles re-read |
| `membership`/`role`/`permission`/`capability`/`tenant` | sockets in the tenant rooms (or all when no tenant id) |
| `line`/`credential` | no socket action (cache/worker only) |

The event triggers `syncAuthorization`; it never grants a room. An out-of-order
or delayed event re-reads current rows, so it cannot restore a revoked room.

### Presence

Presence is an in-memory `Map` per process (`connectedUsers`) emitted to the
namespace. With several replicas each one knows only its own connections. It is
UI information, never an authorization or delivery decision. It is documented
as best-effort and not shared in this phase; a distributed presence system is
not needed for SI-08.

### SSE

The private template status stream remains `TEMPLATE_OPERATION_BLOCKED`
(`409`) for tenant contexts. An initial authorized HTTP subscription does not
prove authorization for the whole connection and no executable harness exists.
The legacy platform stream keeps its reconnecting, rechecking design. SSE was
not enabled because invalidations now work. No JWT is put in a query string.

## 2. SI-09 — communication-line cache

`backend/src/services/communication-line-cache.service.ts`

- Process-local `Map`, TTL `WHATSAPP_SECRET_CACHE_TTL_MS` (default 60 s).
- One line is stored under `line:<id>`, `ext:<externalIdentifier>` and
  `id:<whatsappPhoneNumberId>`; invalidation by id scans all aliases.
- Decrypted secrets live only in the cached value; they are never logged or
  put in an invalidation event.
- `bypassCache` is preserved for tenant sends, media downloads, HMAC checks and
  campaign guard line reads.

### Producers

The only runtime producer is `AdminAiController.createLine/updateLineById`
through `AdminAiRepository`. Both methods now write the line mutation and the
invalidation intent in one transaction (`line.changed`, or
`credential.rotated` when the access token or app secret changes). Seeds and
scripts write directly to the database and are not runtime producers.

### Cross-instance behavior

Each instance's consumer drops the line entry on `line` or `credential` events.
The dirty tracker also makes subsequent resolver reads bypass the cache for that
line. A missed event degrades to the 60 s TTL; sensitive paths still bypass.

### Rotation experiment

Covered by `authorization-invalidation.test.ts` (alias drop after a
`credential` event) and the existing `communication-line-cache.test.ts`
(bypass observes v2 while aliases still serve v1, then invalidation refreshes
all aliases). No real credentials are used.

## 3. Distributed evidence

- `websocket-gateway-invalidation.test.ts`: session-specific disconnect with an
  independent session preserved; campaign room removed while ticket room stays;
  user suspension disconnects all sockets; fail-closed staleness; platform room
  removal.
- `authorization-invalidation.multiprocess.postgres.test.ts`: two independent
  processes receive the same event from PostgreSQL; local latency sample
  `p50 48 ms, p95 102 ms, p99 102 ms` (100 ms poll, 20 samples, not an SLA).
- Pub/Sub adapter/emulator suites remain conditional on `PUBSUB_EMULATOR_HOST`;
  the emulator image is unavailable here, so they are skipped, not counted as
  passed.

## 4. Residual risks

- Presence is local to each replica.
- Convergence after a lost event is bounded by the 60 s heartbeat (nominal) and
  the 120 s fail-closed staleness, not immediate.
- Line cache entries for aliases created after an invalidation can still live
  up to the TTL on non-sensitive paths.
- A process pause longer than the staleness bound delays the disconnect itself;
  the access token expiry remains the hard cap.

## Phase 2.7H (final)

Final regression evidence: two integral PostgreSQL runs green, 40/40
multiprocess repetitions, 2029 unit/integration tests. The guarantees in this
document are unchanged; residual bounds remain as documented. Full record:
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.
