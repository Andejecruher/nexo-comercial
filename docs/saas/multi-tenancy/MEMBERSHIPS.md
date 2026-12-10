# Explicit membership and controlled owner backfill

Membership is independent of global account activation, company status and roles.
An active membership does not confer a platform role or enable an operational module.

## Implemented invariants

- `TenantMembership.id` is a PostgreSQL UUID with `gen_random_uuid()`.
- Tenant and user are required foreign keys; user remains a global identity.
- `(tenant_id, user_id)` is unique, but `user_id` alone is not.
- `(tenant_id, id)` is unique for future same-tenant relational references.
- Status is `pending`, `active`, `inactive` or `suspended`; default is pending.
- User deletion is restricted while memberships exist. Tenant deletion cascades
  its memberships; no new delete API is introduced.
- New owner + tenant + branding + membership commit or roll back together.
- The existing create-with-branding path also creates a membership when given
  an owner; a default or explicitly supplied full client opens a transaction.
- Inactive identities receive pending memberships. Signup's active owner receives
  an active membership, while the tenant stays pending.
- Global role assignments and `isSuperuser` are not changed by this increment.
- Global `Role`/`UserRole` and `isSuperuser` remain platform-only. Each owner gets
  only a membership-scoped `owner` role and the `tenant.workspace.read` permission;
  this does not unlock operational modules.

`ownerId` remains the primary-owner reference. Its database FK alone does not yet
guarantee an associated active membership after arbitrary SQL owner changes.
No owner-transfer or membership-mutation API is enabled in this increment.
Deferrable owner/membership integrity and last-owner protection remain contract work.

```mermaid
erDiagram
  User ||--o{ TenantMembership : identity
  Tenant ||--o{ TenantMembership : membership
  User ||--o{ Tenant : primary_owner
  Tenant ||--o| TenantBranding : branding
  TenantMembership {
    uuid id PK
    uuid tenant_id FK
    uuid user_id FK
    enum status
    timestamptz joined_at
  }
```

## Backfill commands

Run only against an explicitly authorized **non-production** database.
The script does not load `.env`; export `DATABASE_URL` deliberately before invocation.
Do not paste credentials into shared command history or logs.

```sh
pnpm --dir backend tenants:backfill-owner-memberships --help
pnpm --dir backend tenants:backfill-owner-memberships --dry-run
pnpm --dir backend tenants:backfill-owner-memberships --dry-run --tenant-id <tenant-uuid>
pnpm --dir backend tenants:backfill-owner-memberships --dry-run --after <nextCursor>
pnpm --dir backend tenants:backfill-owner-memberships --apply \
  --tenant-id <tenant-uuid> --expected-owner-id <confirmed-owner-uuid>
```

Dry-run is the default, returns at most 100 rows and a continuation cursor.
Save JSON output in an access-controlled change record; it contains UUIDs, not emails,
passwords, invitation tokens or database credentials. Each CLI run has a run ID.
The mutation is explicit and bound to exactly one current `Tenant.ownerId`.
Changing the owner before apply causes a failure, not an inferred reassignment.
An explicitly supplied expected owner is also validated in dry-run; it requires
a single tenant selector and is never silently ignored.
The apply transaction locks the tenant row and preserves an existing membership in
**any** state, including suspended or inactive. Repeated apply does not reactivate it.

Historical `joinedAt` is unknown and is left unset. Unowned tenants are reported as
`unresolved_owner`, never assigned by email or to an invented default tenant.
No contacts, operational data, user passwords or files are changed. Only the
tenant-scoped Owner role/permission assignment is created or repaired.

## Expand, migrate, validate, contract

1. **Expand:** deploy the additive membership table; no existing migration is edited.
2. **Migrate:** inspect dry-run, verify ownership, then apply an exact owner binding.
3. **Validate:** counts, missing ownership, duplicates, user/tenant references,
   owner/membership consistency and negative access tests.
4. **Contract:** only after validated historical ownership and downstream module
   migrations; no contract migration or operational NOT NULL conversion is applied here.

## Recovery

Back up and record membership/owner state before an authorized data change.
Prefer a forward compensating change over deleting the new table.
Reverting application code alone leaves the additive table harmless but cannot
undo membership grants once downstream consumers start relying on them.
Never drop memberships that are already referenced by tenant roles or resources.
Existing files remain untouched.
