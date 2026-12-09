# Next phase — Multi-tenant isolation

This document describes the **next** phase. It is a plan, not an implementation. Nothing described
here is active in the current delivery.

## Why this phase exists

Owner onboarding now authenticates a real company Owner, but the operational modules are still
platform-wide. A ticket, conversation, campaign, citizen or event created by one company is visible
to every panel user. The current guard (`requirePanelRole`) only keeps Owners out; it is **not**
tenant isolation.

Until this phase is complete, public registration must stay disabled in production and the risk must
be accepted explicitly. See [SECURITY_BOUNDARIES.md](SECURITY_BOUNDARIES.md).

## Goal

Make every operational record belong to exactly one tenant, resolve that tenant from the session
(never from the client), and enforce it in the database, the services and realtime.

Non-negotiable outcomes:

1. A user can only read or mutate records of tenants they are a member of.
2. Query scoping is enforced server-side; a forged `tenantId`, header or query parameter is ignored.
3. Existing platform admins keep working (platform administration is not tenant-scoped).
4. Legacy rows are assigned deliberately; no silent data loss.
5. Migrations are additive and reversible in planning terms, never `migrate reset`.

## Scope

### Tables that need `tenant_id`

Audit each table before adding a column. The expected set:

- `tickets`, `ticket_messages`
- `conversations`, `conversation_meta`, `messages`, `attachments`
- `citizens` (or a tenant-scoped identity/link table if a person can exist in several tenants)
- `campaigns`, `campaign_recipients`
- `events`, `event_registrations`
- `templates`, `tags`, `citizen_tags`
- `departments`, `teams`/membership, `notifications`
- `audit_logs` (scope operational audit; keep platform audit separate)
- Any analytics/export tables derived from the above

Do **not** add `tenant_id` to platform-only tables (`tenants`, `users` global identity, roles and
permissions catalogs, system configuration) without a separate design.

### Membership model

Add an explicit membership relation instead of overloading `User.roles`:

```
TenantMember
  id, tenant_id, user_id, tenant_role, is_active, created_at, updated_at
  unique (tenant_id, user_id)
```

`Tenant.ownerId` stays as the accountable owner. Tenant roles (`OWNER`, `ADMIN`, `AGENT`,
`VIEWER`) are separate from global panel roles. A user may belong to several tenants; the active
tenant is chosen by a server-validated mechanism, not by trusting a client value.

## Migration strategy

Use expand/contract, not a single destructive migration:

1. **Expand**: add nullable `tenant_id UUID` with FK and supporting indexes to each table.
2. **Backfill**: assign legacy rows to an explicit tenant (see decision below), in batches, with
   verification counts.
3. **Dual enforcement**: write the column on every new row and filter reads by tenant, while keeping
   the column nullable during the transition.
4. **Validate**: assert zero nulls and zero cross-tenant orphans.
5. **Contract**: set `NOT NULL` and add composite indexes used by real queries.

Rules:

- One migration per table group; review generated SQL.
- Add indexes that match real access paths, e.g. `(tenant_id, created_at)`,
  `(tenant_id, status)`, `(tenant_id, citizen_id)`.
- Never use `prisma db push` as the migration mechanism.
- Backfill scripts must be idempotent and runnable more than once.
- Keep a documented rollback/stop condition for each step.

### Legacy data decision (must be explicit)

Before writing the backfill, decide and record one of:

- Assign legacy rows to a reserved **platform tenant** (recommended for a single-company history).
- Assign them per owning department/team if that mapping is reliable.
- Leave them inaccessible until an operator maps them (only if the business accepts it).

Do not guess ownership. Document the chosen option in `DATABASE_SCHEMA.md`.

## Authorization model

- `authMiddleware` proves identity (unchanged).
- New `resolveTenantContext` middleware resolves memberships from PostgreSQL and rejects requests
  without an active membership on **tenant-scoped** routes.
- Tenant-scoped services receive the resolved `tenantId`; repositories always include it in the
  `where` clause. A missing `tenantId` is a programming error, not a default.
- Global platform endpoints keep `requireRole(['SUPER_ADMIN'])` and are never tenant-filtered.
- Owners get tenant-scoped capabilities through membership, not by gaining global panel roles.
- Realtime rooms and subscriptions are namespaced by tenant; a socket may only join its tenant's
  rooms.
- Object storage keys are prefixed with the tenant id; download endpoints verify ownership before
  serving.

## API and frontend impact

- Tenant-scoped endpoints keep their paths but filter by the resolved tenant; no `tenantId` accepted
  from the client.
- List responses gain no new required fields; cursors must encode tenant-safe ordering.
- A tenant switcher (if multiple memberships) calls a server endpoint that validates membership and
  issues a tenant-bound context; never store an unverified tenant id as authority.
- Existing panel users are migrated to memberships of the legacy/platform tenant during rollout.

## Testing plan

| Layer | Coverage |
|---|---|
| Unit | Every tenant-scoped repository rejects a missing tenant id and includes it in filters |
| Integration | Two tenants + two Owners + one platform admin: each Owner sees only their rows |
| Negative | Forged `tenantId`, cross-tenant id in URL, cross-tenant cursor, cross-tenant socket room |
| Migration | Backfill is idempotent; null/cross-tenant audits return zero |
| Realtime | Subscription isolation and event fan-out per tenant |
| Storage | Cross-tenant logo/attachment access denied |
| Regression | Existing platform-admin flows still pass unchanged |

A browser E2E suite should be added in this phase; the current repository has none.

## Rollout gates

Do not enable public registration in production until:

1. the scoped table list is complete and reviewed;
2. the backfill decision is recorded and verified;
3. cross-tenant negative tests pass in CI;
4. realtime and storage isolation are verified;
5. rate limiting and CORS/CSP are verified at the real edge;
6. someone accepts residual risk and the flag is enabled deliberately.

## Ordered next steps

1. Inventory every operational table and its access paths; produce the scoped table list.
2. Decide the legacy-data owner; write it in `DATABASE_SCHEMA.md`.
3. Add `TenantMember` and the tenant-context middleware behind a disabled feature flag.
4. Expand the highest-risk tables first (`conversations`, `messages`, `tickets`, `citizens`).
5. Backfill and verify with counts; keep reads dual-enforced.
6. Contract to `NOT NULL`; add composite indexes.
7. Scope realtime and storage.
8. Add integration/negative/E2E tests.
9. Remove the flag and enable public registration only after the rollout gates.

## Out of scope for this phase

- Billing, plans and quotas.
- Per-tenant theming beyond the existing branding contract.
- Data residency or separate databases per tenant.
- Physical tenant deletion.
