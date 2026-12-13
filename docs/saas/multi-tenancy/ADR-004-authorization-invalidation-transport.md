# ADR-004: Durable authorization invalidation through PostgreSQL with Pub/Sub as an accelerator

**Status:** Accepted for development (Phase 2.7E)
**Date:** 2026-12-12
**Related:** ADR-003, `DISTRIBUTED_AUTHORIZATION_INVALIDATION.md`

## Context

Multiple processes derive authorization from the same PostgreSQL rows: HTTP
requests, WebSocket gateways, workers and process caches. A mutation in one
process (session rotation/revocation, membership/role/permission/capability
change, tenant status, line credential rotation) must cause the others to
re-evaluate without introducing a new broker or trusting a payload as state.

Constraints:

- No Redis/Kafka/RabbitMQ; the existing Pub/Sub infrastructure is available.
- The mutation and the invalidation intent must not diverge on rollback.
- Every relevant instance must receive the signal; a single shared push
  subscription delivers to only one instance.
- Duplicates, delays, losses and restarts are expected.
- No credential, token or effective permission may travel in the event.

## Decision

1. **Durable intent in PostgreSQL.** The mutation transaction writes a row in
   `authorization_invalidation_events` (closed subject catalog, bounded
   metadata). Rollback removes it; a crash after commit leaves it for retry.
2. **Relay to the existing Pub/Sub.** A relay publishes the row to the
   `authorization-events` topic and records the outcome with attempts/backoff.
   No distributed atomicity between PostgreSQL and Pub/Sub is claimed.
3. **Per-instance catch-up.** Every API/worker instance runs a poller over the
   durable table with its own cursor. Pub/Sub push (`/pubsub/authorization`,
   OIDC-authenticated) only reduces latency.
4. **Consumers re-read, never apply.** Handlers drop derived state (rooms, cache
   entries, dirty markers, parked eligibility) and re-read PostgreSQL. No
   version is used as an authorization decision and no host clock orders
   events.
5. **Fallback is revalidation.** The WebSocket heartbeat (60 s nominal, 120 s
   fail-closed staleness bound), the line cache TTL and the per-request HTTP
   session check bound the consequence of a lost event.

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| Pub/Sub only | Not durable with the mutation; loss leaves stale authorization indefinitely; fan-out to all instances is not guaranteed by one push subscription. |
| Realtime outbox reuse | It is a client-facing event stream with a different closed payload schema; authorization metadata could leak to sockets. |
| PostgreSQL LISTEN/NOTIFY only | Not durable across disconnects, no replay, no per-instance cursor. |
| Redis / new broker | New stateful dependency and authorization boundary; explicitly excluded. |
| Full version vectors applied as snapshots | An old snapshot can restore revoked state; current rows are the only authority. |

## Consequences

- One small extra query per instance every 2 s plus relay scans.
- Convergence is bounded, not instant; this is documented.
- Rows need retention (2.7G).
- The sequence cursor can miss a late-committing row; revalidation covers it.
- A legitimate rate-limit capacity increase is deferred because the persisted
  effective configuration only decreases; an administrative path is a 2.7G
  decision.
