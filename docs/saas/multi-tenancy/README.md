# Multi-tenant implementation — staged, not production-ready

**Operational modules are not tenant-isolated yet. Do not enable them for new tenants.**
This directory records Phase 2 against `develop` at `4ff5f20`, not the obsolete
`147edec` checkout. Follow [the task log](../../../odd/tasks/multi-tenancy-phase-2.md)
for current implementation and verification evidence.

## Current increment

- Adds `TenantMembership` with explicit lifecycle state.
- Adds a membership-scoped `TenantRole` and two composite-key assignment tables while
  preserving global `Role`, `UserRole` and `RolePermission` as platform-only.
- Reuses the existing `Permission` catalogue; new Owners receive only
  `tenant.workspace.read`, not CRM or administrative permissions.
- Exposes identity-scoped workspace listing, selection and per-request context
  resolution. Membership and user status are revalidated from PostgreSQL; tenant
  selection is not stored in the JWT.
- New owner provisioning creates the membership in the same database transaction.
- A global user may belong to multiple companies; duplicate company/user pairs are rejected.
- An explicit, dry-run-first backfill can provision a membership from an existing `ownerId`.
- No historical contacts, messages, files or other operational records are assigned.
- No company is automatically activated. No platform roles are assigned to owners.
- Platform `Role`, `UserRole` and `RolePermission` semantics remain unchanged; the
  shared permission catalogue gains one workspace-context permission.

The first membership increment produced **61 models, 40 enums and 63 migrations**.
This context/RBAC increment produces **64 models, 40 enums and 64 migrations**.
The refreshed starting point was 60 models, 39 enums and 62 migrations.
These counts describe the repository, not any deployed database.

## Reading path

1. [Initial audit](DATABASE_AUDIT.md): verified baseline, drift and access surfaces.
2. [Complete model classification](TABLE_CLASSIFICATION.md): current versus intended scope.
3. [Memberships and backfill](MEMBERSHIPS.md): invariants, safe commands and recovery.
4. [Rollout and verification](ROLLOUT_PLAN.md): what is proven and what remains closed.
5. [Messaging isolation — Phase 2.4](MESSAGING_ISOLATION_PHASE_2.4.md): messaging
   ownership, inbound derivation, verified evidence and open 2.4C/2.4D work.
6. [Outbound messaging isolation](OUTBOUND_MESSAGING_ISOLATION.md): 2.4F send
   authorization, Outbox ownership, worker isolation and idempotency.
7. [Workers and durable events](WORKERS_AND_EVENTS.md): dispatch, leases,
   concurrency and retry policy.
8. [Security matrix](SECURITY_MATRIX.md): threat/control/evidence status.
9. [Campaign domain audit](CAMPAIGN_DOMAIN_AUDIT.md): verified inventory of
   WhatsApp campaigns, templates, audiences and media, with confirmed defects.
10. [Campaign isolation plan](CAMPAIGN_ISOLATION_PLAN.md): incremental
    checkpoints 2.6B–2.6H for marketing-domain tenant isolation.
11. [Campaign security matrix](CAMPAIGN_SECURITY_MATRIX.md): domain threats,
    defect register and the two-tenant test matrix.
12. [Campaign data ownership](CAMPAIGN_DATA_OWNERSHIP.md): Phase 2.6B ownership
    model, PostgreSQL guarantees, WABA policy, containment and historical
    diagnostic.

## Architecture boundary

```mermaid
flowchart LR
  Identity[Global User identity] --> Membership[TenantMembership]
  Membership --> TenantContext[TenantContext: onboarding or restricted workspace]
  TenantContext --> TenantRole[TenantRole + membership assignment]
  TenantRole --> Permission[Shared Permission catalogue]
  Identity --> Platform[Existing platform Role/UserRole/JWT]
  TenantContext -. disabled .-> Operations[CRM / WhatsApp / campaigns / AI]
  Operations --> Legacy[Unscoped historical operational tables]
```

Membership is necessary but insufficient for operational access. A tenant column,
a UUID, a JWT claim, a communication line or a UI redirect is not an isolation boundary.
The legacy application must not be presented as a shared operational workspace.
