# Capability authorization (Phase 2.4I)

Six independent conditions are ANDed. No single one substitutes for another.

## Decision matrix

| # | Global gate | Tenant capability | Tenant status | Membership | Permission | Ownership | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | off | on | active | active | granted | own | **denied** |
| 2 | on | off | active | active | granted | own | **denied** |
| 3 | on | on | suspended | active | granted | own | **denied** |
| 4 | on | on | active | suspended | granted | own | **denied** |
| 5 | on | on | active | active | missing | own | **denied** |
| 6 | on | on | active | active | granted | foreign | **denied** |
| 7 | on | on | active | active | granted | own | **allowed** |
| 8 | on | on | active | active | granted | own | **allowed** (permission exists, capability off → case 2) |

Additional rules:

- Unknown capability → denied.
- Missing capability row → denied (no implicit enablement).
- A client flag, header, query, body or `localStorage` value is never an input.
- A previous `TenantContext` response is not an authorization cache: sensitive
  decisions are revalidated server-side.

## Where it is enforced

| Surface | Capability | Evidence |
| --- | --- | --- |
| `TenantContext` (`/auth/tenants`, `/auth/tenant/select`, `/auth/tenant/context`) | exposes an effective snapshot | `tenant-capabilities.postgres.test.ts` |
| Tenant messaging HTTP | `messaging_read`, `messaging_outbound` | `tenant-messaging-http.postgres.test.ts` |
| Tenant outbound worker | `messaging_outbound` | `outbox-processor.service.test.ts`; `tenant-outbound-messaging.postgres.test.ts` |
| Media reconciliation | `messaging_media` | `message-media-recovery.test.ts` |
| Realtime subscription | `messaging_realtime` | `socket-subscribe-auth.test.ts` |
| Attachment download | `messaging_media` | tenant messaging router |

## Independence from RBAC

- `TenantContext.permissions` and `TenantContext.capabilities` are separate
  fields. A capability can be enabled while the user lacks the permission, and
  a permission can exist while the capability is disabled.
- `platform:admin` is never granted tenant operational permissions
  automatically, and capability administration does not grant access to tenant
  private data.
- The Owner role receives no messaging permission automatically.

## Global kill switch

`TENANT_OUTBOUND_MESSAGING_ENABLED` defaults to `false` and remains the outer
switch for outbound. It prevails over any tenant row. Other capabilities have no
global switch yet; adding one is a matter of registering a gate in
`TenantCapabilityService`.
