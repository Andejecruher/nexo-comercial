# Independent security review — Phase 2.4H

Status: **BLOCKED.** No independent reviewer was available in this environment.
This document is a reproducible review package, not a review result. The
implementer's own analysis is not presented as independent.

## Why blocked

The available runtime has no separate security agent/tool, and the prior
attempts in Phase 2 documented in `odd/tasks/multi-tenancy-phase-2.md` failed
before producing a verdict. Claiming a review without a reviewer would violate
the phase rules.

## Review package (hand this to an independent reviewer)

1. **Diff:** `git diff` plus untracked files on `develop` (one local commit ahead
   of `origin/develop`). Include migration 70 and this checkpoint's docs.
2. **Architecture:**
   - `docs/saas/multi-tenancy/ADR-001-tenant-rbac-boundary.md`
   - `docs/saas/multi-tenancy/THREAT_MODEL.md`
   - `docs/saas/multi-tenancy/SECURITY_MATRIX.md`
   - `docs/saas/multi-tenancy/MESSAGING_ISOLATION_PHASE_2.4.md`
   - `docs/saas/multi-tenancy/OUTBOUND_MESSAGING_ISOLATION.md`
   - `docs/saas/multi-tenancy/MEDIA_ISOLATION.md`
   - `docs/saas/multi-tenancy/STORAGE_ISOLATION.md`
   - `docs/saas/multi-tenancy/DELIVERY_STATUS_AND_RECONCILIATION.md`
   - `docs/saas/multi-tenancy/REALTIME_ISOLATION.md`
   - `docs/saas/multi-tenancy/WORKERS_AND_EVENTS.md`
   - `docs/saas/multi-tenancy/TABLE_CLASSIFICATION.md`
3. **Contracts:** `backend/src/repositories/messaging-scope.ts`,
   `tenant-membership.repository.ts`, `backend/src/services/tenants/tenant-context.service.ts`.
4. **Migrations:** `backend/prisma/migrations/00000000000063*` through `...70`.
5. **Tests:** unit and PostgreSQL suites listed in `TESTING.md`.
6. **Known risks / blocked capabilities:** `SECURITY_FINDINGS.md`.

## Reviewer focus (adversarial, not confirmatory)

Onboarding, authentication, memberships, RBAC, TenantContext, CRM, messaging
HTTP, webhooks, inbox, outbox, workers, media, storage, realtime rooms and
`platform:admin`, sessions and revocation, credentials and cache, raw SQL,
PostgreSQL constraints, indirect consumers, historical access.

## Reproduction

Follow `TESTING.md`. Use a disposable PostgreSQL database and fake providers.
Never use production credentials, customer files or real WhatsApp sends.

## Exit criteria

- Independent reviewer signs off, or explicitly lists unresolved findings.
- Critical/High confirmed findings are fixed and their tests re-run.
- The report is attached here with the reviewer's identity/method.

Until then this checkpoint is **implemented but pending security approval**.

## Phase 2.4I package update

Additional scope for an independent reviewer: `TenantCapability` persistence,
catalog and resolver; global-gate precedence; audited `SUPER_ADMIN`
administration; enforcement in TenantContext, tenant messaging HTTP, outbound
worker, media worker and realtime; tenant-scoped attachment download and its
namespace check; frontend workspace transition/store; and the token-fenced
outbox writes.

Reviewer stance: attempt to break the implementation, not confirm it. Prioritize
capability bypass, cross-tenant reads through the new download route, stale
responses in the frontend transition, and outbox write ordering under a lost
lease.

Status: **no independent reviewer available in this checkpoint.** The review was
not performed and is not represented as approved. Commercial enablement stays
disabled.

## Phase 2.3.2 package update (CRM HTTP boundary)

Additional scope for an independent reviewer: `tenant-crm.routes.ts`,
`tenant-crm.controller.ts`, the CRM services' scope injection, `crm-scope.ts`
(including write-implies-read), migrations 72 (CRM permissions) and 73 (tag name
uniqueness), the `crm` capability enforcement, contact-deletion blocking, and
the read-only Neighborhood boundary.

Reviewer stance: attempt to break it. Prioritize cross-tenant reads/writes
through body/query/header manipulation, mixed read/write scope misuse,
cross-tenant tag assignment, department/schedule writes, capability bypass and
legacy-route leakage of tenant-owned rows.

Status: **no independent reviewer available in this checkpoint.** The review
was not performed and is not represented as approved. CRM stays without
commercial authorization and no tenant has the `crm` capability enabled.

## Phase 2.4 residual acceptance package

Additional scope: HMAC rotation/line isolation (`meta-signature-rotation`),
media worker concurrency/integrity/lease recovery, InboxEvent retention and
quota policy, the completed mounted-router inventory, and the real-HTTP
frontend workspace client.

Current evidence is parent-produced (non-independent). The Pub/Sub distributed
suites are blocked by the missing emulator component. Status: **implemented but
pending independent security approval**; no tenant is enabled and
`TENANT_OUTBOUND_MESSAGING_ENABLED` stays `false`.

## Phase 2.5B ticket ownership package

Additional scope for an independent reviewer: migration
`00000000000074_ticket_tenant_ownership`, the ownership/immutability/consistency
triggers, the folio uniqueness change, the legacy ticket containment in
`TicketService`/`TicketRepository`, notification ownership projection, and the
new PostgreSQL suites (`ticket-tenant-integrity`, `ticket-tenant-upgrade`).

Reviewer stance: attempt to break it. Prioritize cross-tenant ticket bridging,
owner clearing/reassignment, assignee membership bypass, active-ticket pointer
cross-links, message/ticket divergence, folio oracle/collision, and legacy paths
that still return owned rows.

Status: **no independent reviewer available in this checkpoint.** The review was
not performed and is not represented as approved. This is a non-independent
technical verification. No ticket capability exists and no tenant is enabled.

## Phase 2.5C ticket scoped repositories package

Additional scope: `ticket-scope.ts`, the scoped `TicketRepository` and
`TicketService`, `forScope`/transaction propagation, consumer construction
sites, cache partitioning, migration 75 (notification/ticket relation), and the
new `ticket-scoped-repository` PostgreSQL suite.

Reviewer stance: attempt to break it. Prioritize scope forgery/tampering,
filter override, cross-tenant UUID/folio access, creation with foreign parents,
message association, active-ticket pointer, concurrency, partial writes,
historical inconsistency and implicit historical fallback.

Status: **no independent reviewer available.** Not performed and not represented
as approved. No tenant is enabled and no ticket capability exists.
