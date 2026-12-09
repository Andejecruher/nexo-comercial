# Tenant architecture

`routes/index.ts` composes the routers, controller, services, repositories, audit service,
`UserRepository` and the PostgreSQL rate limiter. HTTP handlers parse requests and project DTOs.
Services own validation, provisioning and storage coordination. Repositories alone issue Prisma
queries. DTO mapping lives in `tenant.mapper.ts` so the public receipt and the admin view share one
safe projection.

## Layers

| Layer | Responsibility |
|---|---|
| `TenantsController` | Parse HTTP, delegate, project safe DTOs, never expose secrets |
| `TenantProvisioningService` | The only creation use case: validation, Owner + tenant + branding + invitation, delivery |
| `TenantService` | Read/update only; no creation |
| `TenantBrandingService` / `TenantLogoService` | Branding projection and logo processing/storage |
| `TenantRepository` | Atomic `createProvisionedTenant`, `findByOwnerId`, tenant queries |
| `UserRepository` | Owner creation/invitation inside the same transaction as the tenant |
| `requirePanelRole()` | Default-deny guard for Owner sessions on operational routes |

Creation is centralized. Both the public endpoint and the `SUPER_ADMIN` endpoint call
`TenantProvisioningService.provision()`; there is no second creation path.

## End-to-end sequence

```mermaid
sequenceDiagram
    autonumber
    participant U as Owner (browser)
    participant W as Registration wizard
    participant API as Backend API
    participant S as TenantProvisioningService
    participant DB as PostgreSQL
    participant ST as Logo storage
    participant M as Email provider

    U->>W: company + owner data + optional logo
    W->>API: GET /public/tenants/check-slug?slug=…
    API-->>W: { slug, available }
    W->>API: POST /public/tenants (multipart)
    API->>S: provision(fields, logo)
    S->>S: validate, normalize, reject existing email
    S->>ST: upload processed logo (outside tx)
    S->>DB: BEGIN user + tenant + branding + invitation
    DB-->>S: COMMIT (invitation hashed, Owner inactive)
    S->>M: send tenant-owner-invitation (after commit)
    M-->>S: delivery result
    S->>DB: record deliveryStatus/sentAt/errorCode
    S-->>API: tenant + onboarding summary
    API-->>W: 201 receipt (no tokens, no password)
    W-->>U: success + invitation delivery state

    U->>API: GET /auth/activate-account/validate?token=…
    API-->>U: valid / expired / used / invalid
    U->>API: POST /auth/activate-account { token, password }
    API->>DB: atomic consume + set password + isActive=true
    API-->>U: activation success
    U->>API: POST /auth/login
    API-->>U: JWT with roles: [] (Owner)
    U->>API: GET /owner/tenant (Bearer)
    API->>DB: resolve tenant by owner_id = session user
    API-->>U: own tenant + branding + accountStatus
```

## Transaction and compensation model

- The logo is processed and stored **before** the database transaction. If the transaction fails,
  the service removes the orphan object. If the outcome cannot be verified, it retains the object
  for reconciliation instead of risking a live reference.
- User, tenant, branding and invitation are inserted in **one** transaction. There is no orphan
  user without a tenant or invitation.
- The invitation token is generated once, hashed with SHA-256, and only the hash is persisted.
- The activation email is sent **after commit**. A delivery failure never rolls back records; it
  records the real delivery state (`pending`/`failed`) and can be retried safely.
- Unique indexes on `users.email` and `tenants.slug` arbitrate concurrent requests. Unique
  violations are mapped to controlled `409` responses.
- A pre-commit failure leaves no tenant, user or invitation. A post-commit email failure leaves the
  records and reports the delivery state honestly.

## Access separation

Authentication, tenant ownership, global admin authorization and tenant operational authorization
are distinct concerns:

- `authMiddleware` proves identity.
- `requireRole(['SUPER_ADMIN'])` gates platform tenant administration.
- `Tenant.ownerId` (resolved server-side from `req.user.id`) gates the Owner context endpoint.
- `requirePanelRole()` denies Owner sessions on panel-only routes.

An Owner JWT has `roles: []`; it can never satisfy `requireRole` or `requirePanelRole`. Refresh
reissues tokens from database roles, so it cannot escalate an Owner into the panel.

## Rate limiting

Public registration and resend fail closed by default. PostgreSQL-backed quotas use the connection
peer, not untrusted `X-Forwarded-For`. Behind a proxy, peers can share a quota; enforce per-client
limits at the trusted edge and size backend limits for the proxy-facing topology. These controls are
not tenant isolation.
