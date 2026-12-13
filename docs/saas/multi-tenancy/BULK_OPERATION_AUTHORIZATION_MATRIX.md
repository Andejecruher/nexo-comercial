# Bulk Operation Authorization Matrix

Phase 2.7F. The matrix is deliberately minimal: no new permission slug is
introduced. Bulk reuses the domain permissions that already authorize the
effect, and adds no automatic grant to Owner or to global roles.

## 1. Layers

| Layer | Question | Source |
|---|---|---|
| Authentication | who is calling? | JWT (`authMiddleware`) |
| Session policy | is the refresh session still valid? | `requireActiveSession` / `evaluateAccessSession` |
| Tenant context | is the actor an active member of an active tenant? | `resolveTenantContext` → `TenantContextService` |
| RBAC | may the actor perform this domain action? | tenant role permissions |
| Capability | is the module available for the tenant? | `TenantCapabilityService` (default deny) |
| Global gate | is outbound messaging enabled server-side? | `TenantOutboundMessagingGate` |
| Resource | does the actor's tenant own this conversation/ticket/line? | repository scope + domain service |
| Item | is the actor still authorized now? | per-item revalidation in the worker |

A pass at one layer never substitutes for another. `X-Tenant-ID` is context
only; a capability is availability, not a permission; `verified-tenant` proves
ownership routing, not commercial authorization.

## 2. Permissions by operation

| Operation | Read/list jobs | Create/execute | Capability | Global gate |
|---|---|---|---|---|
| `send_message` | `tenant.messaging.read` (or tickets read/manage) | `tenant.messaging.send` | `messaging_outbound` | required |
| `close_tickets` | `tenant.messaging.read` / `tenant.tickets.read` / `tenant.tickets.manage` | `tenant.tickets.manage` | `tickets` | n/a |
| `activate_bot` | n/a | rejected | n/a | n/a |
| `deactivate_bot` | n/a | rejected | n/a | n/a |

`tenant.workspace.read` is required to resolve any tenant context, but it grants
no bulk or domain access by itself. Holding `tenant.bulk`-style permission is
not part of this checkpoint because no such slug exists; a future dedicated
permission requires a migration and an explicit grant.

## 3. Per-item checks

For every claimed item, before any effect:

1. Job owner tenant and membership are present and unchanged.
2. The actor is an active user.
3. The membership is `active`, matches the persisted `membershipId`, and belongs
   to the job tenant.
4. The tenant is `active`.
5. The actor still holds `tenant.workspace.read` and the operation permission.
6. The capability is enabled and, for sends, the global gate is enabled.
7. The conversation belongs to the tenant.
8. The domain service re-checks line ownership/configuration, outbox admission,
   ticket FSM, and idempotency.

Failure produces `blocked` (no effect), never a silent success.

## 4. Negative cases

| Case | Result |
|---|---|
| Foreign UUID in a job creation | 403/404 from owner validation |
| Foreign job in list/detail/items | invisible / 404 |
| Dual user in tenant B reading tenant A job | 404 |
| Owner role without a domain permission | 403 |
| Global admin without membership | 403 at tenant context |
| Suspended membership / tenant / user | 403 context; `blocked` per item if it changes mid-run |
| Revoked permission after creation | `blocked` |
| Disabled capability | 403 at creation; `blocked` per item |
| Global gate disabled | 403 at creation; `blocked` per item |
| Reused idempotency key with different payload/owner | 409 |
| Bot operation | 409 `BULK_OPERATION_BLOCKED` |
| Lease lost | fenced write rejected, no success |

## 5. Revocation semantics

- Access-token expiry alone does not cancel durable work.
- A credential change (administrative password change, password reset) revokes
  refresh sessions in the same transaction as the password write and enqueues an
  authorization invalidation.
- Membership, permission, capability, tenant-status or line changes are
  re-read per item; a terminal `blocked` item is not reactivated automatically.
- A late invalidation event never restores a revoked permission: consumers drop
  caches and re-read authority.

## 6. Evidence

`backend/src/__tests__/postgres/tenant-bulk-actions.postgres.test.ts`, the tenant
HTTP suites, and `backend/src/__tests__/unit/bulk-scope.test.ts`.

## Phase 2.7H (final)

Bulk claim fairness now shares the durable tenant cursor (150/0/0 → 50/50/50 in
the bounded experiment) without changing ownership, per-item authorization,
idempotency or attempt fencing. Private exports remain blocked; bot operations
remain blocked until Phase 2.8. See `INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.
