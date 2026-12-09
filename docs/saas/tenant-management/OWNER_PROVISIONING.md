# Owner provisioning

`TenantProvisioningService` is the single use case that creates a tenant together with its Owner. No
other code path may insert a tenant. Both `POST /public/tenants` and `POST /tenants` (platform admin)
call `provision()`.

## What gets created

| Record | Details |
|---|---|
| `Tenant` | Status `pending`; normalizes and validates all commercial fields |
| `TenantBranding` | Primary/secondary colors; optional processed logo key |
| `User` (Owner) | `email = contactEmail`, `fullName = ownerFullName`, `isActive = false`, `isSuperuser = false`, **no roles** |
| `UserInvitation` | SHA-256 token hash, expiry, `pending` → delivery result |
| Activation email | Sent after commit with an owner-specific template variant |

Ownership is expressed exclusively by `Tenant.ownerId = User.id`. The service never links a tenant
to a user by matching email at read time, and the client never supplies an owner id.

## Email already registered (case B)

If `contactEmail` already belongs to an account, the email is **never** taken over, relinked or
modified:

- No password, roles, activation state or sessions are changed.
- No invitation is sent to the existing user from this flow.
- The API returns a controlled `409 OWNER_EMAIL_IN_USE` whose message suggests signing in or
  recovering the password.
- A race is caught by the PostgreSQL unique constraint on `users.email` and mapped the same way.

This applies to existing panel users and existing pending Owners. The response should not confirm
account existence beyond the fact that the caller already typed that email.

## Temporary password

The Owner receives a server-generated temporary password hash derived from a CSPRNG
(`crypto.randomBytes(32)` → existing `hashPassword`). The plaintext is discarded immediately:

- never stored in plain text;
- never returned in an API response;
- never written to logs or the email;
- unusable before activation because `isActive = false`;
- replaced when the Owner sets a password through activation.

## Atomicity and ordering

```
validate input
  → reject existing email
  → generate tenant id + invitation token + expiry + password hash
  → store processed logo (outside DB tx)
  → BEGIN: user + tenant + branding + invitation
  → COMMIT
  → send invitation email (outside DB tx)
  → record delivery status on the invitation
  → return tenant + onboarding summary
```

- A failure before `COMMIT` leaves no tenant, user, branding or invitation. The logo is discarded.
- A failure after `COMMIT` keeps the records and records the real delivery state. It never claims the
  email was sent.
- If the logo cleanup cannot be verified, the object is retained for reconciliation rather than risk
  deleting a live reference.

## Double clicks, retries and concurrency

| Situation | Behavior |
|---|---|
| Double submit before any record | Two requests race; unique constraints decide. One succeeds, the other gets `409` (slug or email). No partial rows. |
| Same slug | `409 TENANT_SLUG_TAKEN` |
| Same owner email | `409 OWNER_EMAIL_IN_USE`, other account untouched |
| Email provider failure | Registration still succeeds; `invitationStatus = failed`; resend available |
| Email service not configured | `invitationStatus = pending`; records exist; resend available |
| Concurrent resends | Previous invitations revoked atomically; cooldown limits abuse |

There is no anonymous idempotency key in this phase. Do not present a retry as guaranteed idempotent;
the confirmation UI must reflect the real backend response.

## Resend

`POST /public/tenants/resend-invitation`:

- always responds `202` with the same message (no enumeration);
- only eligible users (inactive Owner with a tenant) receive anything;
- revokes prior `pending`/`sent`/`failed` invitations before creating a new one;
- respects `INVITATION_RESEND_COOLDOWN_SECONDS`;
- never returns the token or whether delivery succeeded.

## Owner context

`GET /owner/tenant` resolves the tenant from `req.user.id` via `TenantRepository.findByOwnerId`. The
latest owned tenant is returned with branding and `accountStatus`. It never accepts a client tenant
id and never returns operational data.
