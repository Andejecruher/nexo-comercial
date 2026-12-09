# Security boundaries

This phase introduces authenticated Owners but **not** multi-tenant isolation. The guiding rule is
default deny: an Owner session may only reach its own account, its own session, activation, login,
password recovery and its own tenant/branding context. Everything operational stays closed until
real isolation exists.

## Identities and authorization

| Concept | Mechanism |
|---|---|
| Authentication | Existing JWT access + refresh |
| Tenant ownership | `Tenant.ownerId`, resolved from `req.user.id` in PostgreSQL |
| Global platform admin | `requireRole(['SUPER_ADMIN'])` |
| Panel operations | `requirePanelRole()` (checks `PANEL_ACCESS_ROLES`) |
| Tenant operations | Not implemented in this phase |

`PANEL_ACCESS_ROLES` is `SUPER_ADMIN`, `COORDINADOR`, `CAPTURISTA`, `OPERADOR_CHAT`, `LIDER`.
Owners are created with `roles: []` and `isSuperuser: false`; they satisfy none of these guards.

## Owner-allowed surfaces

| Surface | Why |
|---|---|
| `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout` | Establish/rotate/close their own session |
| `GET /auth/me` | Safe profile |
| `POST /auth/forgot-password`, reset flow | Own account recovery |
| `GET/POST /auth/activate-account*` | Activation before login |
| `GET /owner/tenant` | Own tenant + branding, resolved server-side |
| `POST /public/tenants/resend-invitation` | Generic, rate-limited, non-enumerating |

## Default-deny enforcement

`requirePanelRole()` is applied to every router previously protected only by `authMiddleware` or
`jwtMiddleware`:

`admin` users, analytics, citizens, conversations, departments, email diagnostics, events, exports,
handover, messages, multimodal test, neighborhoods, notifications, roles/permissions, system, tags,
tickets, realtime telemetry. The realtime admin namespace applies the same check in its handshake.

Routers already protected by `requirePermissions`, `requireAnyPermission` or `requireRole` remain
guarded by those checks. `SUPER_ADMIN` tenant administration is unchanged.

A token refresh rebuilds the user's roles from PostgreSQL. Because Owners have no roles, refresh
cannot escalate them. Adding a role to the Owner later is an explicit database action and must be
treated as a privilege grant.

## Tenant resolution

- `GET /owner/tenant` accepts no tenant id.
- The service queries `tenants.owner_id = req.user.id`.
- No email matching, no client-provided tenant, no `X-Tenant` header.
- The response contains no operational module data and no other users.

## Public registration hardening

- Feature flag `PUBLIC_TENANT_REGISTRATION_ENABLED` defaults to `false`; the API returns `503` when
  disabled. The frontend cannot turn it on.
- IP/peer rate limits for slug checks, registration and resend.
- Strict multipart parsing: allowed fields only, one optional `logo`, bounded body size.
- Server-side validation and normalization; unknown fields rejected.
- No password accepted; no mass assignment of status, id, owner, roles or storage keys.
- Safe error messages; no stack traces, hashes, tokens or password material.
- Audit events record action, tenant id and whether a logo was attached — not contact payloads.
- Logo processing rejects oversized, corrupt, animated or disproportionate images.

Anti-bot evaluation (e.g. CAPTCHA) is not implemented. Add it before high-volume public exposure if
abuse is observed.

## Production gate

Do **not** enable public registration in production until:

1. the default-deny audit is rerun against the deployed route list;
2. rate limiting is enforced at the trusted edge for the real proxy topology;
3. CORS, CSP and the activation page's `Referrer-Policy: no-referrer` are verified;
4. email delivery and resend abuse controls are reviewed;
5. someone accepts the residual risk that operational modules are not yet tenant-scoped.

Until then, keep the flag disabled in production and report it as a known blocker rather than
implying isolation.

## Known gaps (next phase)

- Operational tables (campaigns, tickets, conversations, citizens, events, etc.) have no `tenant_id`.
- A panel user with a real role can still see platform-wide data; that is existing behavior.
- There is no tenant member management, per-tenant RBAC or tenant-scoped audit view.
- The welcome screen reads the latest owned tenant; multi-tenant ownership is not surfaced yet.
