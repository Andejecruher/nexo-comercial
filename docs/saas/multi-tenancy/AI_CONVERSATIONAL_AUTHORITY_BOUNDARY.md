# Conversational Authority Boundary (Phase 2.8E.2)

**Date:** 2026-12-14 · **Branch:** `develop` · No gate enabled.

This document states who may change conversational control and what that change
does and does not authorize. It is a boundary, not a new RBAC system.

---

## 1. Authority chain

Every tenant operation follows the same order; no step is skipped because a
previous one succeeded:

```
JWT (signature, expiry)
  → active session (not revoked)
  → TenantContext (X-Tenant-ID resolved, tenant active)
  → active membership (status = active)
  → tenant permission (role → permission, is_active)
  → tenant capability (module availability, default off)
  → owned resource (tenant filter on the persisted row)
  → valid transition (control state machine)
  → effect / audit / durable event
```

A missing step denies. The payload is never part of the chain.

## 2. Selector vs authority

A value supplied by a model, step output, workflow input, wait payload, document
or HTTP body is **a selector to verify**, never proof of access:

`tenantId`, `actorId`, `principal`, `permissions`, `conversationId`, `ticketId`,
`citizenId`, `departmentSlug`, `assignedUserId`, `attendanceMode`.

The server re-reads the bound resource from persisted rows and compares, or it
ignores the supplied value. Examples:

- `closeTicket` accepts a `ticketId` only if the ticket is owned by the tenant
  **and** by the conversation bound to the execution.
- The release route takes no tenant or actor from the body.
- A workflow step output naming another ticket is a lookup value, not a grant.

## 3. Human control vs assignment vs approval

| Concept | What it changes | What it grants |
| --- | --- | --- |
| Assignment | `assignedUserId`, active `Assignment` | Nothing. Responsibility only. |
| Human control | `attendanceMode = human`, `botEnabled = false` | Silences automation for that conversation. |
| Transfer | Department/agent ownership plus control | Routing, still no domain permission. |
| Approval | A decision on one concrete proposed operation | Only that operation, once, under its own contract. |
| Return of control | `attendanceMode = bot`, bot enabled | Bot may answer; **no** execution, resume or permission. |

An assigned agent still needs `tenant.tickets.manage`, `tenant.crm.write`, etc.
to act on a ticket or contact. A department assignment does not grant the
department's permissions to the actor.

## 4. Actors and responsibilities

| Actor | May | Must not |
| --- | --- | --- |
| Tenant administrator | Configure agents/topics/tools/workflows; grant roles | Receive execution authority from configuration permission |
| Authorized operator | Take/transfer/return control, act on tickets with domain permissions | Bypass capability, tenant or resource scope |
| AI agent | Execute only inside an admitted run | Choose tenant/resources, approve its own irreversible effect, re-enable itself |
| Workflow principal | Start/resume/cancel within its scope | Become a second privileged user |
| Customer | Provide information, request a human | Be an authority source |
| Infrastructure/worker | Claim, lease, recover, publish | Mutate tenant resources or perform commercial effects |

## 5. Automated execution authorization

An automated operation is authorized only when **all** hold:

1. the run or execution is admitted, leased and fenced;
2. the principal's live delegation (membership, permissions, capability, tenant
   and user status) is valid;
3. the bound resource is tenant-owned and matches the execution;
4. the operation's domain permission is present;
5. the control state is `automated` (`automatedControlAllowed`);
6. any required receipt identity is compatible.

A capability is not a permission. A permission is not a capability. Neither is
an assignment. `TENANT_PRIVATE_AI_EXECUTION_ENABLED`,
`TENANT_WORKFLOW_EXECUTION_ENABLED` and the worker flags remain default-off.

## 6. Permissions

No permission was added in 2.8E.2. The existing catalogue is sufficient:

- `tenant.messaging.read` for reads;
- `tenant.conversations.manage` for assign/transfer/release;
- `tenant.workflows.execution.resume` for manual wait delivery;
- `tenant.tickets.manage`, `tenant.crm.write` for domain operations.

The Owner role receives no automatic grant. No new capability was enabled.

## 7. Inbound autonomy

`TENANT_AWARE_INBOUND_BLOCKED` remains effective: a tenant inbound message is
processed by the historical inbound orchestrator only through the tenant-aware
block, and `inbound_provider` is not a commercial principal for AI admission.
An inbound workflow event can satisfy an already admitted wait under the
original principal; it can never start a workflow or an `AiRun`.
`RB-WF-AUTONOMY` remains blocked.

## 8. Verdict

**B. Authorization and human control: APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: no new grant; approval remains design-only; `RB-INV` and
`RB-WF-AUTONOMY` stay open.
