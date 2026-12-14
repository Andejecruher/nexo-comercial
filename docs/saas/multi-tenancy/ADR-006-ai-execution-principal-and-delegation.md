# ADR-006: Require persisted provenance for AI execution authority

**Status:** Accepted. Historical boundary from Phase 2.8C and the human-initiated private boundary
from Phase 2.8C.1 are implemented and technically accepted with explicit conditions. Commercial
execution remains blocked.

## Decision

Reuse `AiRun` and `AiToolCall` for execution and invocation identity. Keep authority separate from
ADR-005 configuration ownership. Admit two principals:

- `historical_compat` through the verified inbound historical message and the versioned,
  server-owned `historical-inbound:v1` policy;
- `human_initiated` only when the conversation and configuration are tenant-owned, the initiating
  actor has an active membership and the live `tenant.ai.execution` permission, the tenant has the
  `ai_execution` capability, the tenant is active and `TENANT_PRIVATE_AI_EXECUTION_ENABLED` is on.
  The actor's permissions are re-read on every step and are never persisted as delegated
  authority.

Fail closed for `inbound_provider`, `automation` and `platform_maintenance` until an approved
persisted policy producer exists. Revalidate state, operator changes, tenant status, capability
and exact resource links from PostgreSQL on every effect.

Use a configuration digest plus exact IDs to reject configuration drift. Keep local effects and
invocation receipts in the same transaction. An abandoned model request cannot be safely recovered
from an audit row, so it is never resubmitted automatically; `AiRunRecovery` terminalizes or
quarantines it without resetting budgets, deadlines or identity.

## Trade-offs

An immutable snapshot would support resuming from unchanged historical inputs, but would retain
more user and administrative content. The digest design needs fresh reads and safely stops a run on
drift. Persisting delegated authority would make revocation slower and could exceed the user's
current permissions, so delegation stays live. Autonomous principals remain deferred because
admitting them without a persisted policy would introduce a parallel RBAC system. Unsupported
mutations must be adapted transactionally and verified before being re-admitted; the tenant
adapters added in 2.8C.1 remain unreachable while the default-off gate holds.

## Consequences

- Activation requires an authenticated producer and an explicit commercial decision. No tenant,
  capability or permission is enabled by this ADR.
- Any future producer must reuse `AiExecutionAuthorization` and may not mint an
  `AiExecutionScope`, trust model-supplied actors/tenants, or use configuration permission as
  execution authority.
- Recovery preserves invocation identity and request hashes; a quarantined run requires operator
  review and is never silently retried.

<!-- phase-2.8d.3 -->
## Phase 2.8D.3 update

- AI admission is durable: an `AiRun` may exist as `pending` before a worker
  claims it. No `running` row represents unclaimed work.
- `ai_execution` and `domain_tool` steps are integrated behind an injected
  effect runtime. Every operational gate remains off by default.
- Workflow steps can be `waiting` (child/effect in progress, no concurrency
  slot) or `uncertain` (terminal, never retried automatically).
- Domain effects keep a durable receipt in `workflow_step_effects`. A confirmed
  effect is adopted, never repeated; incompatible arguments are rejected.
- The AI worker and dispatcher are not deployed, and no tenant, bot or
  commercial capability was enabled.
- Details: `WORKFLOW_PHASE_2.8D.3_ACCEPTANCE.md`, `AI_DURABLE_EXECUTION_DISPATCH_AND_WORKER.md`,
  `WORKFLOW_AI_STEP_INTEGRATION.md`, `WORKFLOW_DOMAIN_TOOL_AUTHORIZATION.md`,
  `WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN.md`, `WORKFLOW_DOMAIN_EVENTS_AND_RECOVERY.md`.

<!-- phase-2.8d.3.1 -->
## Phase 2.8D.3.1 update

- The AI worker now renews its lease with a fenced PostgreSQL update at one
  third of the lease. The heartbeat never extends the deadline, never resets
  budgets and never restores revoked authority; failure aborts local work.
- Real independent Node processes verify exclusive AI claim, crash after claim,
  prolonged calls, killed workers, late writers, cancellation, revocation and
  deadline behavior.
- Independent processes also verify domain-effect recovery: no duplicate
  mutation after a crash between the confirmed receipt and the workflow
  checkpoint, and a late writer is fenced.
- Ticket domain events are written in the same transaction as the domain effect
  and the receipt through the transactional notifier; the outbox relay
  publishes after commit.
- Fairness across work classes is still **not measured**. The invalidation
  latency under full load was reproduced and classified as environment/load
  contention, not a data-integrity defect; authoritative checks still deny
  revoked operations.
- All gates remain off. No tenant, bot, workflow or external tool was enabled.
- Detail: `WORKFLOW_PHASE_2.8D.3.1_STABILITY_AND_ACCEPTANCE.md`,
  `AI_WORKER_LEASE_HEARTBEAT_AND_FENCING.md`,
  `WORKFLOW_DISTRIBUTED_EFFECT_RECOVERY_VERIFICATION.md`.
