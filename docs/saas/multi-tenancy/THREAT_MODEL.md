# Threat model — Phase 2.4H (messaging, media, storage, realtime)

Status: working document for the 2.4H hardening checkpoint. It describes the
threats the isolation boundary must resist and how each one is currently
handled. It does not claim independent approval.

## Trust principles

- A tenant column is not authorization.
- A permission is not module availability.
- A payload, room name, storage key or JWT claim is never an ownership source.
- Default deny: a missing owner is never "historical by accident".
- Platform administration is not tenant operation.

## Actors

| Actor | Intent assumed |
| --- | --- |
| Unauthenticated user | Obtain data or capabilities without identity |
| Authenticated user without membership | Reach tenant data through a global session |
| Owner with `tenant.workspace.read` only | Receive operational events through a broad subscription |
| Reader (`tenant.messaging.read`) | Read; must not gain write/send |
| Writer (`tenant.conversations.manage`) | Manage conversations; must not cross tenants |
| Sender (`tenant.messaging.send`) | Send only inside its tenant and only when enabled |
| User with multiple memberships | Reuse an attachment/credential/event from the other tenant |
| Suspended user / suspended membership | Keep capabilities after suspension |
| User with a revoked session | Keep an open WebSocket after logout |
| Global platform administrator | Reach tenant content through `platform:admin` |
| Historical user authorized on legacy data | Reach tenant-owned rows through legacy routes |
| Worker (outbox, media, realtime relay) | Mix contexts or resend an ambiguous attempt |
| Webhook (Meta) | Reassign ownership or impersonate a line |
| Internal service / Pub/Sub | Deliver an event to the wrong subscriber |
| Storage / provider | Serve a file by key without an ownership check |

## Assets

Contacts and phones, conversations, messages and bodies, attachments and bytes,
delivery/read states, communication lines, WhatsApp credentials and tokens,
inbox state, outbox events, realtime outbox events, signed URLs, sessions,
permissions and memberships.

## Trust boundaries

HTTP (Express) · PostgreSQL (constraints, triggers) · Prisma · Meta webhooks ·
Object storage (GCS / Drive) · Workers and Cloud Tasks · Pub/Sub · Socket.IO /
WebSocket · credential cache · external WhatsApp provider.

## Threats and current treatment

| ID | Threat | Boundary | Severity | Status |
| --- | --- | --- | --- | --- |
| TM-01 | Global admin receives tenant message/contact/attachment events via `platform:admin` | Realtime | High | Mitigated (2.4H) |
| TM-02 | Member without `tenant.messaging.read` receives messaging events through the tenant room | Realtime | High | Mitigated (2.4H) |
| TM-03 | Logout/revoked session keeps an open socket indefinitely | Session/WebSocket | High | Mitigated with 60 s residual window |
| TM-04 | Unbound Attachment (template upload receipt) reused by another tenant of the same user | Storage/DB | High | Mitigated (migration 70 + bind checks) |
| TM-05 | Legacy attachment route serves tenant files to a global panel permission | HTTP/Storage | Medium | Mitigated (tenant files return 404) |
| TM-06 | Legacy event bridge broadcasts conversation events to the whole namespace | Realtime | Medium | Mitigated |
| TM-07 | Worker that lost its lease overwrites the result of the current owner | Outbox | Medium | Mitigated (attempt-token condition) |
| TM-08 | Recovered lease resends a message the provider may have accepted | Outbox | High | Mitigated (durable fence + quarantine); exactly-once not claimed |
| TM-09 | Receipt from line A mutates a message of line B | Webhook/DB | High | Mitigated (line resolution + ownership check) |
| TM-10 | Media worker processes another tenant's file | Worker/Storage | High | Mitigated (message/conversation/line/attachment consistency) |
| TM-11 | Signed URL stays valid after revocation | Storage | Medium | Accepted + documented (15 min expiry, no revocation) |
| TM-12 | Realtime event reassigned to another tenant | DB/Realtime | High | Mitigated (trigger + relay validation) |
| TM-13 | Deactivated line keeps using cached credentials | Cache/Provider | High | Mitigated (bypass + alias-wide invalidation) |
| TM-13b | Path traversal / SSRF through storage key or URL | Storage | High | Mitigated (`assertObjectPath`, server-generated keys) |
| TM-14 | Distributed fan-out delivers an event to the wrong replica/subscriber | Pub/Sub | High | **Blocked** (emulator unavailable) |
| TM-15 | Frontend keeps cached events after tenant switch | Frontend | High | **Blocked** (no safe switch UI; operation disabled) |
| TM-16 | Per-tenant module enablement is bypassed by a client flag | Config | Medium | Pending (strategy only, ADR-002) |
| TM-17 | Attachment owner is cleared or reassigned | DB | High | Mitigated (immutability trigger) |
| TM-18 | Ambiguous historical attachment is assigned to a tenant | Backfill | High | Prevented: conflicting/ambiguous rows stay NULL |
| TM-19 | Independent verification is claimed without a reviewer | Process | High | **Blocked** (see INDEPENDENT_SECURITY_REVIEW.md) |

## Out of scope for 2.4H

CRM/ticket/campaign module isolation, general RLS, subscriptions, billing,
inventory, AI agents, full frontend multi-workspace, and real-data backfill.

## Residual windows (explicit)

- Realtime authorization and session state are revalidated every **60 s**; a
  revoked session or permission can keep delivering until the next heartbeat.
- Signed GET URLs remain valid until their **15 min** expiry even after the
  permission that produced them is revoked.
- A refresh-token rotation deletes the previous session row; a socket holding an
  access token bound to that old `sid` is disconnected at the next heartbeat and
  must reconnect with the new token. This is intentional and documented.

## Phase 2.4I re-verification

- New threat family: per-tenant capability enablement (self-enablement,
  implicit enablement, global-gate bypass, capability-as-permission,
  cross-tenant leakage, unaudited change, disabled-module operation). Controls
  and evidence are tracked in `SECURITY_MATRIX.md` (rows 4I-1 … 4I-11).
- Residual outbox fencing (lost lease releasing the fence before the state
  write) was confirmed and fixed; see `SECURITY_FINDINGS.md` F-1.
- No threat is downgraded to "mitigated" without an executed test. Distributed
  realtime and the exhaustive legacy route audit remain unverified and are
  listed as blocked/pending in `MESSAGING_READINESS_PHASE_2.4I.md`.

## Parked inbound events (Phase 2.4 residual)

Threat: a tenant keeps `messaging_inbound` disabled while webhooks keep
arriving, exhausting storage or hiding an unbounded backlog.

Mitigation: parked events (pending, tenant-owned, never ingested, unlocked) are
counted per tenant; an alert fires at the configured percentage; expired or
over-quota rows are dead-lettered with an explicit reason, never silently
deleted, and keep their owner for controlled recovery. Terminal history is
purged in bounded batches. Defaults are configurable and not contractual.
Residual risk: the parking footprint is inferred from durable fields (there is
no dedicated `parked_at` column), so a very old ordinary pending row could be
included; the action preserves the row and requires an operator to accept the
retention policy.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
The ticket-media bypass (P3) is now part of the threat history and is mitigated.
