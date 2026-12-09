# Tenant Management, Branding & Owner Onboarding

This phase adds a company registry with commercial information, branding, logos and **Owner
provisioning**. Registering a company now creates:

1. the `Tenant` (status `pending`),
2. its `TenantBranding` and optional logo,
3. an Owner `User` (inactive, no global roles, server-generated password hash),
4. a single-use `UserInvitation` and its activation email.

It still does **not** isolate existing operational modules. The Owner authenticates with the same
JWT as the panel, but has no panel roles and is denied operational surfaces by default. See
[SECURITY_BOUNDARIES.md](SECURITY_BOUNDARIES.md) before enabling public registration outside
development.

## Start here

1. Read [the API contract](API_CONTRACT.md) before wiring the registration form.
2. Read [Owner provisioning](OWNER_PROVISIONING.md) and [account activation](ACCOUNT_ACTIVATION.md).
3. Wire the wizard using [frontend integration](FRONTEND_INTEGRATION.md).
4. Run the additive migrations against a disposable PostgreSQL database using [the testing guide](TESTING.md).
5. Keep public registration off unless intentional. For local integration set
   `PUBLIC_TENANT_REGISTRATION_ENABLED=true` and point the client at the local API.
6. Configure [logo storage](BRANDING_STORAGE.md) before accepting uploads on a shared deployment.

See [architecture](ARCHITECTURE.md), [database schema](DATABASE_SCHEMA.md), and `/api-docs` or
`/api-docs.json` on a running API.

The next step — real multi-tenant isolation — is planned in [NEXT_PHASE.md](NEXT_PHASE.md). It is not
implemented here.

## State model

Tenant status, Owner account status, invitation delivery and email delivery are **separate**:

| Dimension | Values | Meaning |
|---|---|---|
| `Tenant.status` | `pending`, `active`, `inactive`, `suspended` | Commercial enablement of the company |
| `User.isActive` / `onboarding.accountStatus` | `false / pending_activation`, `true / active` | Whether the Owner activated and can log in |
| `UserInvitation.status` | `pending`, `sent`, `failed`, `accepted`, `expired`, `revoked` | Lifecycle of the activation link |
| `onboarding.invitationStatus` | `sent`, `pending`, `failed` | Result of the delivery attempt for this registration |
| `UserInvitation.deliveryStatus` / `sentAt` | provider-level | Real delivery record, never a promise |

A tenant can be `active` while the Owner never activated, or the Owner can activate while the
tenant remains `pending`. Never collapse these states into one field.

## Non-goals of this phase

- No multi-tenant data isolation for campaigns, tickets, conversations or any operational module.
- No tenant-admin panel, member management or per-tenant RBAC.
- No public registration in production until the boundaries in `SECURITY_BOUNDARIES.md` are verified.
