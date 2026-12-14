# Phase 2.8C.1 — private execution delegation and recovery acceptance

**Status: technical acceptance of the private execution boundary only. Commercial AI execution,
tenant enablement and Phase 2.8D remain blocked.** This phase admits exactly one additional
principal, `human_initiated`, under a default-off gate, and adds transactional domain adapters and
abandoned-attempt recovery. It does not add a commercial producer, enable a tenant, grant the new
permission to any role, or activate a private bot.

Status legend: **IV** implemented and verified, **ISV** implemented without sufficient
verification, **P** partial, **PD** pending, **B** blocked. Status describes the requested
guarantee, not whether its blocked path is safely denied.

## 1. Scope and non-goals

Implemented:

- `human_initiated` admission for a run whose conversation, citizen, line, agent, topic and prompt
  all belong to one active tenant.
- A catalogue-only permission `tenant.ai.execution` and a default-off capability `ai_execution`,
  both gated in addition by `TENANT_PRIVATE_AI_EXECUTION_ENABLED=false`.
- Live delegation: the initiating actor's current membership, roles and permissions are re-read in
  the executing transaction at admission and at every model/tool step. Delegated authority is
  never persisted.
- Transaction-bound tenant domain adapters for CRM, tickets, departments and handover.
- Abandoned `AiRun`/`AiToolCall` containment, fencing and quarantine.

Explicit non-goals, unchanged by this phase:

- No real AI provider, Meta or HTTP call. Every test uses synthetic fixtures and fake providers.
- No commercial tenant, bot, capability or permission was enabled or granted.
- No electoral feature, workflow table, agent engine, broker or new dependency.
- No autonomous principal (`inbound_provider`, `automation`, `platform_maintenance`) was admitted.
- No outbound private AI message path. `TENANT_OUTBOUND_MESSAGING_ENABLED=false` is preserved.

## 2. Principal model

| Principal | Admitted | Producer and authority |
| --- | --- | --- |
| `historical_compat` | Yes, unchanged | Persisted historical inbound message and `historical-inbound:v1`. |
| `human_initiated` | Yes, new, default-off | Authenticated actor plus a tenant-owned conversation and configuration. Requires `tenant.ai.execution`, active tenant, active membership, `ai_execution` capability and the global gate at admission and on every step. |
| `inbound_provider` | No | Recognized and denied. No approved persisted policy producer exists. |
| `automation` | No | Recognized and denied. No approved persisted policy producer exists. |
| `platform_maintenance` | No | Recognized and denied. No approved persisted policy producer exists. |

The configuring actor, the initiating actor, the execution principal, the agent and the tenant are
separate facts. `ai_runs.actor_user_id` records the initiating actor only; configuration audit
records the configuring actor. Neither the model, the request payload nor the AI configuration
permission can supply or substitute an actor, tenant or scope.

## 3. Joint authorization (fourteen conditions)

Admission and each invocation evaluate the conditions together. A single false condition denies
the operation and produces no effect.

| # | Condition | Enforcement |
| --- | --- | --- |
| 1 | Tenant is active | `tenants.status = 'active'` in `permissionsFor`. |
| 2 | Agent is owned by the tenant and enabled | `tenantResource` join on `ai_agents.owner_scope='tenant'`, `tenant_id`, `is_active`. |
| 3 | Valid, active human principal | UUID check, membership row, `users.is_active`. |
| 4 | Delegation is live | Permissions re-read in the same transaction at every step; no cached authority. |
| 5 | Execution is valid and running | `ai_runs` row with matching principal, policy digest, attempt token, lease and deadline, locked `FOR UPDATE`. |
| 6 | Tool binding is authorized | Exact active binding inside the tenant-owned topic; the platform partition is excluded physically and in the registry. |
| 7 | Schema is valid | `validatesToolInput` over the bounded JSON Schema subset. |
| 8 | Resources are bound | Bound conversation, citizen and line; supplied IDs must match. |
| 9 | Specific permission holds | Per-operation permission set, for example CRM write or tickets manage. |
| 10 | Specific capability holds | `tenant_capabilities.ai_execution` enabled with consistency metadata. |
| 11 | Domain state permits the effect | Bound conversation meta, FSM transition and ticket state checks. |
| 12 | Lease and attempt token are live | PostgreSQL clock; lease and deadline must be in the future. |
| 13 | Deadline has not passed | Independent absolute deadline, never reset by recovery. |
| 14 | Operational gate is on | `TENANT_PRIVATE_AI_EXECUTION_ENABLED` evaluated live, never persisted. |

Human authority is intersected with the domain operation. A delegated run can never exceed the
actor's current permissions: revoking any required permission or disabling the capability ends the
run at the next boundary with `stop_reason='authority_changed'`.

## 4. Domain adapters and atomicity

`TenantDomainAdapter` receives the server-derived binding (tenant, actor, conversation, citizen,
line). It never accepts a model-supplied tenant, actor or permission.

| Operation | Effect |
| --- | --- |
| `createCitizen` | Confirms the already-bound citizen and optional consent. Never creates a second citizen or a foreign phone. |
| `updateCitizenProfile` | Updates only the bound citizen (`name`, `email`, `neighborhood`, `interests`). |
| `confirmCitizenRegistration` | Marks the bound citizen converted when the registration profile is complete and closes the active ticket. |
| `tagCitizen` | Assigns tenant-owned tags to the bound citizen, recording the initiating actor. |
| `validateNeighborhood` | Bounded tenant catalogue read. |
| `closeTicket` | Closes the bound conversation's ticket, or an explicitly named ticket owned by that conversation. |
| `closeConversation` | Closes the active ticket, transitions the FSM to `CLOSED` and closes the conversation. |
| `assignDepartment` | Assigns the active ticket, transitions to `DEPARTMENT_ROUTING` and silences the bot. |
| `escalateToHuman` | Moves the active ticket to in-progress when needed, transitions to `ESCALATED` and silences the bot. |

Atomic contract:

- The receipt insert, domain effect and receipt completion share one PostgreSQL transaction.
- Adapters are constructed with the transaction client and never open a nested transaction, a
  second `PrismaClient`, an out-of-transaction event or an external call.
- `TicketService` is constructed without the realtime notifier, so ticket effects take the
  in-transaction path and cannot commit a notification before the receipt.
- A failed effect rolls back the receipt: the test binds a ticket handler with no active ticket and
  asserts zero persisted invocations.
- `tagCitizen` is implemented directly on the transaction client because the legacy tagging
  repository opens its own transaction.

## 5. Recovery, fencing and quarantine

`AiRunRecovery.recoverAbandoned` claims expired runs with `FOR UPDATE SKIP LOCKED`, revalidates the
lease after locking, and then:

- preserves every `completed` call and its output;
- fails `running` calls that have no persisted output as `abandoned_attempt`, without retrying;
- quarantines ambiguous evidence (a foreign attempt token or an output payload on a running
  receipt) as `failed` / `quarantined_insufficient_evidence`;
- never resets budgets, deadlines, attempt tokens, request hashes or the configuration digest;
- never returns a terminal or uncertain run to `pending`; `AIRunStatus` has no `pending` value.

`containAbandonedAttempt` applies the same guarantee when a duplicate source message arrives: the
prior run is expired and its receipts terminalized while its identity is preserved.

Invocation identity is preserved by the physical trigger. The trigger is mandatory on `INSERT`,
so no receipt can be created for a dead run; on `UPDATE` the identity columns
(`run_id`, `tool_id`, `tool_name`, `invocation_ordinal`, `attempt_token`, `request_hash`) are
immutable, so an abandoned receipt can only advance its outcome. Without that migration-91
replacement a run could never terminalize its `running` receipts.

A stale attempt cannot commit after recovery: the original scope fails the lease check and returns
`execution_unavailable`, and no effect or receipt is written. The fencing test holds the run row
from an independent connection, proves recovery skips it, then proves the same attempt is fenced
after recovery.

## 6. Persistence

Migration `00000000000091_ai_private_execution_delegation` is additive:

- adds the closed capability key `ai_execution`;
- inserts the `tenant.ai.execution` permission as catalogue-only, with no role, membership or Owner
  grant;
- adds `ai_runs.actor_user_id` with an FK, `ON DELETE RESTRICT` and an actor/time index;
- replaces `ai_runs_execution_coherent` with `historical_compat` and `human_initiated` branches that
  require the source message, configuration digest, versioned policy, attempt token, deadline and
  budget; every unclassified legacy row is preserved;
- replaces `check_ai_execution_binding` so a `human_initiated` row physically requires the
  message, conversation, line, agent, topic and prompt to share the conversation's tenant, and makes
  `actor_user_id` immutable;
- replaces `check_ai_tool_invocation_binding` so the live-execution check stays mandatory on insert
  while identity remains immutable on update.

No workflow table, grant, enabled capability or shared-database migration was added.

## 7. Verification

New PostgreSQL suite `ai-private-execution` (12 tests) covers:

1. admission only when every private gate passes, plus replay identity;
2. default deny for the global gate, missing capability, missing permission, suspended membership
   and inactive tenant;
3. an actor or mixed resource from another tenant is denied;
4. a tenant adapter executes inside the run transaction and a foreign contact is blocked;
5. the actor's domain permission is intersected with the operation: a bound tool without
   `tenant.crm.write` is blocked with `permission_denied` and no effect;
6. live permission revocation stops the run and writes no receipt;
7. a failed domain effect rolls back its receipt;
8. abandoned recovery preserves confirmed effects, steps, deadlines and budgets;
9. ambiguous evidence is quarantined;
10. replay expiry preserves identity;
11. a platform-owned tool cannot be bound into a tenant execution (physical and runtime);
12. stale-attempt fencing across two independent PostgreSQL connections with `SKIP LOCKED`.

Targeted suites (`ai-execution-authorization`, `ai-configuration-ownership`,
`ai-configuration-upgrade`, `admin-ai-containment`, `inbox-execution-parity`,
`tenant-capabilities`) pass. The upgrade suite now derives the expected applied-migration count
from the migrations directory instead of a hard-coded number.

Full regression is recorded below; all commands used a disposable PostgreSQL 16 database and
synthetic fixtures.

| Command | Exit | Outcome |
| --- | --- | --- |
| `npm --prefix backend test` | 0 | 207 suites passed, 2 skipped; 2,052 tests passed, 3 skipped. |
| `npm --prefix backend run test:postgres` | 0 | 63 suites passed; 764 tests passed, 1 skipped. |
| `npm --prefix backend run typecheck`, `typecheck:test`, `build`, `lint` | 0 each | Lint: 0 errors, three pre-existing warnings in `department.repository.ts`. |
| `npm --prefix frontend test`, `typecheck -- --incremental false`, `build` | 0 each | 111 suites and 674 tests passed. |
| `npx prisma validate`, `prisma generate` | 0 / 0 | Schema valid; client generated. |
| Fresh `prisma migrate deploy` through the PostgreSQL harness | 0 | All 92 migration directories applied, including migration 91. |
| `git diff --check`, `codegraph sync -q <project-root>` | 0 / 0 | No whitespace errors; index up to date. |

The backend count is eight lower than the 2.8B baseline of 2,060 because eight direct-runner
assertions that dispatched without an execution scope were replaced by the mandatory-boundary
assertions and PostgreSQL execution regressions; no remaining assertion was weakened.

## 8. Residual risks and open work

- No production producer calls the private boundary. The gate, capability and permission remain
  off and unassigned; a future phase must add the authenticated producer and its HTTP surface.
- Autonomous principals remain blocked by design. A persisted policy producer is future work.
- External effects, private messaging and credentials remain out of scope; no exactly-once
  guarantee is claimed for them.
- Cancellation cannot reverse an effect already committed under the run lock.
- The quarantine lifecycle has no operator review UI; quarantine is terminal by design.
- Domain adapters reuse existing services; their integration is verified through the transaction
  boundary, not through every downstream notification path.

## 9. Verdicts

| Verdict | Result |
| --- | --- |
| Implementation of the requested 2.8C.1 scope | **APPROVED** |
| Technical acceptance of the private execution boundary | **APPROVED WITH EXPLICIT CONDITIONS** |
| Phase 2.8D continuation | **APPROVED WITH EXPLICIT CONDITIONS** |
| Commercial AI execution authorization | **BLOCKED BY INSUFFICIENT EVIDENCE** |

Conditions for technical acceptance:

1. `TENANT_PRIVATE_AI_EXECUTION_ENABLED` stays `false` and no tenant receives `ai_execution` or
   `tenant.ai.execution` until an authenticated producer and its HTTP authorization are reviewed.
2. `TENANT_OUTBOUND_MESSAGING_ENABLED` stays `false`; private AI has no outbound path.
3. Any future producer must reuse this authorization boundary and may not mint scopes or persist
   delegated authority.

Conditions for 2.8D continuation:

1. Workflows must define their own producer, verified trigger, persisted policy, resource
   predicates and resume contract.
2. A trigger or AI configuration grant must never become execution authority.
3. Workflow execution must reuse the run/receipt/fencing model rather than adding a parallel one.

Commercial authorization remains blocked by the missing authenticated producer, commercial
enablement decision, outbound/consent integration, quota/admission budget and independent review.
