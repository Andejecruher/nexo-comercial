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
At `7226a1d` (Phase 2.7A) the repository has **68 models, 42 enums and 83
migrations**, the latest being `00000000000082_campaign_execution_and_outbox_intents`.
After Phases 2.7B-2.7G (uncommitted working tree) it has **73 models, 44 enums and
89 migrations**, the latest being `00000000000088_bulk_attempt_fencing`.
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
13. [Shared infrastructure audit](SHARED_INFRASTRUCTURE_AUDIT.md): Phase 2.7A
    inventory of processes, durable work, limits, fairness, invalidation,
    retention and observability.
14. [Distributed infrastructure plan](DISTRIBUTED_INFRASTRUCTURE_PLAN.md):
    reusable contracts and checkpoints 2.7B–2.7H.
15. [Infrastructure security matrix](INFRASTRUCTURE_SECURITY_MATRIX.md):
    confirmed defects, potential risks and dependencies.
16. [Cross-domain dependency register](CROSS_DOMAIN_DEPENDENCY_REGISTER.md):
    every pending guarantee with a phase, test and rollout condition.
17. [Job recovery and reconciliation](JOB_RECOVERY_AND_RECONCILIATION.md):
    2.7G recovery policies, effect identity, uncertain quarantine.
18. [Data retention and maintenance](DATA_RETENTION_AND_MAINTENANCE.md):
    state-specific retention matrix, dry-run and scheduled maintenance.
19. [Storage orphan detection and cleanup](STORAGE_ORPHAN_DETECTION_AND_CLEANUP.md):
    safe compensation preconditions.
20. [Operational observability](OPERATIONAL_OBSERVABILITY.md): bounded
    metric labels, job lifecycle contract and audit.
21. [AI domain audit](AI_DOMAIN_AUDIT.md): effective AI inventory, ownership,
    execution topology, defects and containment (Phase 2.8A, design only).
22. [AI agent and tool inventory](AI_AGENT_AND_TOOL_INVENTORY.md): components,
    12 internal tools, external tool contract, Prisma models, routes, providers
    and test inventory.
23. [AI execution and workflow isolation plan](AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md):
    principal, durable AI context, per-call authorization, quotas, recovery and
    checkpoints 2.8B–2.8H.
24. [AI security matrix](AI_SECURITY_MATRIX.md): per-operation authorization,
    AI threat model, defect register and two-tenant test matrix.
25. [AI document quotation reference flow](AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md):
    document-to-quotation case, document security requirements and evidence.
26. [AI execution delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md):
    human-initiated private boundary, live delegation, transactional adapters, recovery and verdicts.
27. [Authenticated execution producer design](AI_AUTHENTICATED_EXECUTION_PRODUCER_DESIGN.md):
    producer inventory, HTTP frontier, manual semantics, idempotency and prerequisites (Phase 2.8D.0).
28. [Workflow engine architecture](WORKFLOW_ENGINE_ARCHITECTURE.md): engine comparison, bounded
    step types, scheduling, budgets, waiting and observability (Phase 2.8D.0).
29. [Workflow ownership and versioning design](WORKFLOW_OWNERSHIP_AND_VERSIONING_DESIGN.md):
    ownership matrix, immutable versions, conceptual Prisma model, graph and variables.
30. [Workflow execution and recovery contract](WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md):
    execution/step/attempt state machines, identity, receipts, shared authorization, waits and recovery.
31. [Workflow authorization and trigger policy](WORKFLOW_AUTHORIZATION_AND_TRIGGER_POLICY.md):
    seven authorities, autonomous policy model, closed trigger catalog and revocation.
32. [Workflow security and test matrix](WORKFLOW_SECURITY_AND_TEST_MATRIX.md): threat model,
    test matrix, incremental 2.8D plan and pending decisions.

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

## Phase 2.7H (final)

Phase 2.7 infrastructure acceptance is recorded in
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`; stability evidence in
`INFRASTRUCTURE_STABILITY_REPORT.md`; bounded load evidence in
`INFRASTRUCTURE_LOAD_TEST_REPORT.md`; rollout blockers in
`COMMERCIAL_ROLLOUT_BLOCKERS.md`. No tenant is enabled, no commercial
authorization is granted, and Phase 2.8 has not started.

---

## Phase 2.8B

AI configuration ownership and administration isolation is implemented at the configuration
layer. See:

- [AI_CONFIGURATION_DATA_OWNERSHIP.md](AI_CONFIGURATION_DATA_OWNERSHIP.md)
- [AI_CONFIGURATION_SCOPES_AND_ADMINISTRATION.md](AI_CONFIGURATION_SCOPES_AND_ADMINISTRATION.md)
- [AI_PLATFORM_CATALOG_AND_PRIVATE_CONFIGURATION.md](AI_PLATFORM_CATALOG_AND_PRIVATE_CONFIGURATION.md)
- [AI_CONFIGURATION_SECURITY_ACCEPTANCE.md](AI_CONFIGURATION_SECURITY_ACCEPTANCE.md)
- [ADR-005](ADR-005-ai-configuration-ownership.md)

AI execution on private resources remains blocked commercially. Phases 2.8C and 2.8C.1 implement
the execution boundary with a default-off private gate; no tenant, capability or permission is
enabled. See [delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).

## Phase 2.8D.0

The authenticated execution producer and the future tenant-aware workflow engine are designed, not
implemented. The recommended architecture is a bounded declarative engine persisted in PostgreSQL
([ADR-007](ADR-007-bounded-postgresql-workflow-engine.md)), reusing existing claims, leases,
fencing, semaphores, fairness and per-step authorization.

- [Producer design](AI_AUTHENTICATED_EXECUTION_PRODUCER_DESIGN.md)
- [Workflow engine architecture](WORKFLOW_ENGINE_ARCHITECTURE.md)
- [Ownership and versioning](WORKFLOW_OWNERSHIP_AND_VERSIONING_DESIGN.md)
- [Execution and recovery contract](WORKFLOW_EXECUTION_AND_RECOVERY_CONTRACT.md)
- [Authorization and trigger policy](WORKFLOW_AUTHORIZATION_AND_TRIGGER_POLICY.md)
- [Security and test matrix](WORKFLOW_SECURITY_AND_TEST_MATRIX.md)

No route, table, migration, workflow, trigger or grant was created. The global gates remain
`false`, `ai_execution` is unassigned and `tenant.ai.execution` is catalogue-only.
