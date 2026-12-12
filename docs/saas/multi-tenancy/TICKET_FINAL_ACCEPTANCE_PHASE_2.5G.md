# Ticket domain final acceptance (Phase 2.5G)

Status: **technical acceptance of the ticket domain completed with residual risks;
independent security acceptance and commercial authorization remain BLOCKED.**

This document is the traceability index for Phase 2.5A–2.5G. It does not replace
the per-area documents; it records which original finding is now backed by which
code and test. No tenant was enabled, no shared database was migrated, no real
WhatsApp message was sent and no production service or credential was used.

## 1. Reproducible baseline

| Gate | Baseline reported for 2.5F | Reproduced in 2.5G | Result |
| --- | --- | --- | --- |
| Prisma validate / generate | pass | pass | same |
| Backend typecheck / test typecheck | pass | pass | same |
| Backend lint | 0 errors, 3 warnings | 0 errors, 3 warnings | same |
| Backend build | pass | pass | same |
| Unit suites | 189 pass, 1 skip | 189 pass, 1 skip | same |
| Unit tests | 1891 pass, 2 skip | 1895 pass, 2 skip | +4 schedule tests |
| PostgreSQL suites | 31 pass | 31 pass | same |
| PostgreSQL tests | 384 pass, 1 skip | 389 pass, 1 skip | +5 ticket tests |
| HTTP tickets | 62 | 67 | +5 |
| HTTP notifications | 11 | 11 | same |
| Frontend tests | 437 shared | 673 total (111 files) | full frontend run |
| Frontend typecheck / build | not clean / pass | pass / pass | fixed registration typecheck |
| Pub/Sub emulator | not executed in 2.5F | 3 gated tests executed | adapter fan-out + ingress |

The disposable PostgreSQL runner from 2.5E created a throwaway database, applied
all 78 migrations and dropped it in teardown. The shared development database was
never migrated.

## 2. Original 2.5A findings

Severity is the original audit classification. "Checkpoint" is where the
evidence was produced; a row is only "corrected" when code and a test exist.

| ID | Finding | Severity | Checkpoint | File | Test | Current evidence | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | Cross-tenant ticket listing | High | 2.5C/2.5D | `ticket.repository.ts`, `tenant-tickets.routes.ts` | `tenant-tickets-http.postgres.test.ts` (06, 36) | Tenant scope is merged last; legacy list is historical-only | Confirmed and corrected |
| C2 | Cross-tenant ticket read by UUID | High | 2.5C | `ticket.repository.ts` | HTTP test 57 | Foreign UUID returns opaque 404 | Confirmed and corrected |
| C3 | Cross-tenant mutation by UUID | High | 2.5C/2.5D | `ticket.service.ts`, `ticket.repository.ts` | HTTP tests 53, 56 | Every mutation requires a branded write scope | Confirmed and corrected |
| C4 | Ticket has no explicit tenant owner | High | 2.5B | migration 74, `schema.prisma` | `ticket-tenant-integrity.postgres.test.ts` | `tickets.tenant_id` exists, immutable, nullable only for history | Confirmed and corrected |
| C5 | Ticket can bridge two tenants | High | 2.5B | migration 74 | `ticket-tenant-integrity` | Composite FKs + owner-consistency trigger | Confirmed and corrected |
| C6 | Assignee may be a non-member | High | 2.5E | `ticket.service.ts` (`assertAssigneeEligible`) | HTTP tests 52, 58 | Membership, status, user state and permission are re-read | Confirmed and corrected |
| C7 | Foreign department reference | Medium | 2.5B/2.5E | `ticket.repository.ts` | HTTP tests 49, 50, 51 | Tenant-scoped department lookup + composite FK | Confirmed and corrected |
| C8 | TicketMessage can bridge tenants | High | 2.5B | migration 74 trigger | `messaging-child-integrity.postgres.test.ts` | Ticket/message/tenant agreement enforced | Confirmed and corrected |
| C9 | Message can lose its ticket link | Medium | 2.5B | migration 74 trigger | `messaging-child-integrity` | A tenant-owned message cannot be silently detached | Confirmed and corrected |
| C10 | Active ticket pointer can cross tenants | High | 2.5B | migration 74 trigger | `ticket-tenant-integrity` | Pointer must match ticket tenant and conversation | Confirmed and corrected |
| C11 | Global ticket folio uniqueness | Medium | 2.5B | migration 74 | HTTP fixture uses the same folio in A and B | Per-tenant unique index; historical partial index | Confirmed and corrected |
| C12 | Global ticket count cache | Medium | 2.5B | `ticket-total-cache.ts` | `ticket.service.test.ts` | Cache key includes the tenant partition | Confirmed and corrected |
| C13 | Global analytics over tickets | Medium | 2.5B | analytics repository/service | `LEGACY_ROUTE_SECURITY_AUDIT.md` | Analytics is restricted to the historical partition | Confirmed and contained |
| C14 | Global notification feed | High | 2.5B/2.5F | migration 74/77, `tenant-notification.service.ts` | `tenant-notifications-http.postgres.test.ts` (11) | Tenant + recipient + current assignee revalidation | Confirmed and corrected |
| C15 | Bulk worker has no tenant context | High | 2.5F | `worker.ts` | `bulk-actions.postgres.test.ts` | Runs with historical scope; cannot see tenant-owned tickets | Confirmed and contained (adaptation pending 2.7) |
| C16 | Ticket message view is tenant-blind | Medium | 2.5D/2.5G | `tenant-tickets.controller.ts` | HTTP tests 12, 24, 62 | Verified tenant messaging scope after ticket ownership check | Confirmed and corrected |
| C17 | No ticket capability or tenant route | Medium | 2.5D | migration 76, `tenant-tickets.routes.ts` | HTTP tests 08–14 | Closed capability enum + two catalogue permissions, default-deny | Confirmed and corrected |
| P1 | AI agent tricked into acting on a foreign ticket | Potential High | 2.5C/2.5F | `ai-runtime.factory.ts` | HTTP test 38 | AI runtime keeps the historical scope and cannot resolve tenant tickets | Potential risk contained, pending 2.8 |
| P2 | Realtime notification leaks another tenant's ticket | Potential High | 2.5F | `websocket-gateway.service.ts` | `websocket-gateway-ticket-rooms.test.ts`, Pub/Sub ingress test | Ticket room requires ticket permission + capability; admin room excluded | Potential risk corrected; 60 s window remains |
| P3 | Attachment reuse through a ticket | Potential High | 2.5G | `tenant-tickets.controller.ts` | HTTP tests 62a–62d | **Confirmed bypass**: URLs were minted with ticket read only. Now requires messaging read AND `messaging_media` | Potential risk CONFIRMED and corrected |
| P4 | "Historical" scope reads tenant data | Potential High | 2.5C | `messaging-scope.ts`, `ticket-scope.ts` | Scope contract tests | Historical scopes are exactly `tenant_id IS NULL`; they never widen | Potential risk discarded by evidence |
| P5 | Mass ticket export | Potential Medium | 2.5F | `ExportModule` | `LEGACY_ROUTE_SECURITY_AUDIT.md` | No ticket export exists; exports stay citizens-only | Potential risk pending, effectively blocked |
| P6 | Concurrent cross-tenant creation | Potential Medium | 2.5B | migration 74 | `ticket-scoped-repository.postgres.test.ts` (16, 17) | Active-ticket uniqueness is per conversation; folio is per tenant | Potential risk discarded by evidence |

## 3. New 2.5G findings

| ID | Finding | Severity | Evidence | State |
| --- | --- | --- | --- | --- |
| N1 | `GET /tenant/tickets/:id/messages` minted signed media URLs for actors with only ticket read (no `tenant.messaging.read`, no `messaging_media`) | High | HTTP tests 62a–62d | Corrected |
| N2 | Ticket assignment/transfer evaluated only the legacy `serviceSchedule` JSON mirror, ignoring structured schedules and exceptions | Medium | `department-schedule.test.ts`, HTTP test 51b | Corrected |
| N3 | `RegisterForm.tsx` lived in the `register` section while importing `lib/registro`, and submitted a `password` that the public registration contract does not accept | Low (build/typecheck) | Frontend structure test, frontend typecheck | Corrected |
| N4 | `notifications.recipient_user_id` can be changed by a direct DB update | Informational | Migration 77 trigger; projector uses `createMany(skipDuplicates)` | Not a defect: every read revalidates recipient + assignee; no application path reassigns; a reassigned row leaves the previous feed |

## 4. Multimedia authorization from tickets

Policy implemented in `TenantTicketsController.messages`:

1. Ticket ownership is resolved first with the ticket read scope.
2. Message text is read with a verified tenant messaging scope.
3. Signed URLs are minted only when the actor has `tenant.messaging.read`
   **and** the tenant's `messaging_media` capability is enabled.
4. Otherwise the attachment metadata is returned without URL, and
   `storageKey` is blanked by the existing serializer.
5. No parallel media system was created: the existing
   `withSignedMediaUrls`/GCS path is reused.

Covered cases: ticket-only actor, messaging read without media capability,
authorized actor, capability disabled again after being enabled. Attachment
ownership itself is already enforced by the tenant-scoped message query.

Realtime and notification payloads carry no signed URL or storage key.

## 5. Recipients, feed and events

- `notifications.tenant_id` and `recipient_user_id` are revalidated by the
  migration 77 trigger on write.
- The feed, unread count, mark-read and mark-all use the same predicate:
  selected tenant + authenticated recipient + ticket still assigned to that
  recipient. A bulk update never uses a wider predicate than the list.
- Foreign UUIDs return an opaque 404.
- Ticket events are routed to the ticket room, which requires ticket permission
  and the `tickets` capability; messaging-only users cannot join it. Platform
  admins do not receive tenant payloads.
- Individual notifications are addressed by the projector from persisted
  authorization, never from the event payload.

## 6. Revocation window

Session revocation, user state, membership, permissions, tenant status and
capability are revalidated every 60 seconds by the socket heartbeat. A revoked
socket therefore keeps its rooms for up to one heartbeat interval; this is a
bounded window, not immediate revocation. Distributed Pub/Sub invalidation was
not implemented because no control-plane event exists within this scope. The
heartbeat remains the effective mechanism and the precise invalidation is a
Phase 2.7 dependency.

## 7. Remaining risks and blockers

| Risk | Impact | Mitigation / owner |
| --- | --- | --- |
| Up to 60 s of stale realtime authorization | Medium | Heartbeat; distributed invalidation in 2.7 |
| Bulk actions are not tenant-adapted | Medium | Historical scope blocks tenant tickets; Phase 2.7 |
| AI/handover are not tenant-adapted | Medium | Historical scope blocks tenant tickets; Phase 2.8 |
| Historical ownership backfill not executed | Medium | Requires explicit dry-run and authorization |
| No independent security reviewer | High for commercial release | Keep commercial authorization blocked |
| Pre-existing frontend lint errors in untouched files | Low | Out of scope; touched files are clean |
| Pub/Sub matrix only covers existing gated suites | Medium | Add two-tenant/dual-user/revocation scenarios before rollout |

## 8. Acceptance states

| State | Result |
| --- | --- |
| A. Functional implementation | Implemented and verified for tickets, HTTP, assignment, transfer, notifications |
| B. Technical acceptance | Accepted in 2.5G with the residual risks above |
| C. Security acceptance | **Blocked**: independent review not performed |
| D. Commercial authorization | **Blocked**: no tenant enabled, rollout conditions unmet |

Recommendation: Phase 2.6 may start after the ticket residual risks are tracked,
but Phase 2.5 is not commercially authorized. No tenant may be enabled.
