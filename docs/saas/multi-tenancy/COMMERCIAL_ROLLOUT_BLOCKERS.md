# Commercial Rollout Blockers

**Phase:** 2.7H.
**Purpose:** one register for every commercial or operational condition that is
still open after Phase 2.7. Technical acceptance of the infrastructure is not
commercial authorization.

A row blocks rollout unless its **Bloquea rollout** column says `No`.
`Responsable requerido` names the decision owner, not an implementation owner.

| ID | Origen | Riesgo | Contención | Responsable requerido | Decisión pendiente | Fase destino | Criterio de aceptación | Bloquea rollout |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D-REVIEW | 2.6H / 2.7H | No independent review of the accumulated 2.1–2.7 change set | Internal matrices and adversarial tests | Security reviewer (external) | Who reviews and with what access | Pre-rollout | Signed independent review covering the package in `INDEPENDENT_SECURITY_REVIEW.md` | Sí |
| D-CONSENT | 2.6F / 2.7G | No transversal consent model; only stored consent + exclusion at send | Eligibility re-check before send | Product + Legal | What consent means per channel and how it is proven | Pre-rollout | Approved policy and a test for every private send path | Sí |
| D-OPTOUT | 2.6F / 2.7H | No operational opt-out registration workflow | `campaign_exclusions` blocks sends | Operations + Product | Who can register an opt-out and with what evidence | Pre-rollout | Audited operational procedure, not a manual DB edit | Sí |
| D-REC | 2.6G / 2.7G | No audited administrative reconciliation or recovery of revoked/uncertain work | Uncertain stays quarantined; no auto-resend | Product + Operations | Which results may be reconciled and by whom | Pre-rollout | Approved policy, evidence requirements, no arbitrary "mark delivered" | Sí |
| D-REC-REVOKED | 2.7G / 2.7H | Revoked executions have no recovery path | Never auto-reactivated | Product | Whether revoked work is ever resumed | Pre-rollout | Explicit decision; default stays blocked | Sí |
| D-RET | 2.4–2.7 | Retention periods are technical defaults, not approved legal periods | Dry-run default; protected states never deleted | Legal + Product | Approved period per data class | Pre-rollout | Approved schedule and deletion enablement decision | Sí |
| D-HIST | 2.1–2.6 | Historical backfill never executed | Explicit historical partition scopes | Data owner | When and how to backfill | Production prep | Dry-run counts, rollback plan, separate approval | Sí |
| D-PUBLIC | 2.6D | Historical public media objects | New tenant media is private | Infrastructure + Legal | Bucket policy for legacy objects | Production prep | Inventory and approved policy | Sí |
| P-006 / RB-SCHED | 2.6A / 2.7G | Maintenance handlers have no deployed Scheduler job | Handlers callable and tested locally | Infrastructure | Production schedule, OIDC identity, dry-run first | Pre-rollout | Deployed Scheduler with verified identity and idempotent handler | Sí |
| RB-IDENTITY | 2.7H | Service identities for tasks/scheduler are platform-level, not in the repository | Private Cloud Run ingress + IAM/OIDC | Infrastructure | Which service accounts and least-privilege roles | Pre-rollout | Verified identity per caller, no broad invoker | Sí |
| RB-LIMITS | 2.7C/D | Technical limits are local configuration, not sized for production | Conservative defaults | SRE + Product | Production values for buckets, semaphores, admission | Pre-rollout | Capacity plan approved; no Meta limit claimed | Sí |
| RB-CAPACITY | 2.7H | Load evidence is a bounded local experiment, not a capacity certificate | Documented in `INFRASTRUCTURE_LOAD_TEST_REPORT.md` | SRE | Required production capacity and scaling policy | Pre-rollout | Capacity plan validated in a production-like environment | Sí |
| RB-SIGNED-URL | 2.7F/G | A signed URL is bearer-like and not single use; 15 min default | Download token is single use; storage private | Security + Product | Whether shorter TTL or proxy download is required | Pre-rollout | Approved TTL and abuse model | Sí |
| RB-LEGACY | 2.4–2.7 | Historical consumers are outside the new coordination (inbox/realtime fairness, campaigns poller, AI paths) | Documented per domain | Architecture | Which consumers must be migrated before tenant enablement | Pre-rollout | Inventory closed with tests or explicit containment | Sí |
| RB-INV | 2.7E/F/H | Invalidation is at-least-once with bounded convergence; a commit beyond holdback + recheck can be missed | HTTP authoritative checks, heartbeat, TTL, bypassCache | Architecture + Security | Accepted convergence bound | Pre-rollout | Bound accepted by review; no claim of instant revocation | Sí |
| D-EXPORT | Legacy exports / 2.7F | `ExportJob` has no tenant owner; private tenant exports are blocked | Explicit `platform_admin` classification; global dataset historical only | Product | Whether a private export product exists | Phase 2.8 or product track | Tenant-owned export contract with actor revalidation | Sí for private exports |
| RB-BOT | 2.7F | `activate_bot` / `deactivate_bot` are blocked for tenants | Rejected at creation and execution | Product + AI track | AI context that can authorize bot operations | Phase 2.8 | Verifiable AI context and per-operation authorization | Sí |
| RB-RLS | 2.7A–H | No PostgreSQL RLS as a second isolation layer | Application scopes + FKs + triggers | Architecture + DBA | Whether RLS is required | Future hardening | Design and migration with no service bypass | No (defense in depth) |
| RB-AI-TENANCY | 2.8A | AI configuration (agents, topics, prompts, tools, bindings) has no tenant owner; one agent can serve different tenants | Tenant AI execution blocked; platform-only admin | Product + Architecture | Shared platform catalogue vs tenant-owned agent instances | 2.8B | Ownership ADR approved and two-tenant PostgreSQL matrix green | Sí |
| RB-AI-CONTEXT | 2.8A | No AI principal/execution identity; tools trust model-supplied resource IDs; no per-call authorization | Historical scopes; tenant inbound blocked | Architecture + Security | AI execution context and per-call authorization contract | 2.8C | Manipulated tool call denied with no cross-owner effect; attempt fencing proven | Sí |
| RB-AI-QUOTA | 2.8A | No AI token/cost accounting, rate limit, semaphore or fairness; provider budget is global | Per-run iteration/tool caps only | SRE + Product | Budget dimensions and capacity policy | 2.8F | Two tenants do not share budget; aggregate concurrency bounded | Sí |
| RB-AI-SECRETS | 2.8A | Global AI provider credentials; plaintext verify/webhook secrets and tool auth headers; credential material in admin DTOs | Platform-only access; WhatsApp tokens encrypted | Security + Infrastructure | Secret store, DTO minimization and tenant provider credential model | 2.8B / 2.8F | No secret in prompt, log or DTO; rotation invalidates authorization | Sí |
| RB-AI-PRODUCER | 2.8D.0 | No authenticated HTTP producer calls the private execution boundary; legacy `AILogger` remains a second `AiRun` writer; no 90→91 upgrade proof | Gate/capability/permission off; no route | Architecture + Security | Producer contract, denial taxonomy, result redaction, legacy-writer containment | 2.8D.1 | Only the admission service creates admitted runs; 90→91 upgrade suite green; two-tenant HTTP matrix green | Sí |
| RB-WF-ENGINE | 2.8D.0 | No workflow engine or durable step runtime exists; proposal is a bounded PostgreSQL engine | Design only; no workflow enabled | Architecture + SRE | Approve ADR-007, step scope, graph representation and persistence | 2.8D.1–2.8D.5 | Version immutability, claim/fence, recovery and limit tests green | Sí |
| RB-WF-AUTONOMY | 2.8D.0 | Autonomous principals (`inbound_provider`, `automation`) have no persisted policy producer; representing them as users is forbidden | Principals denied by default | Product + Architecture + Security | Policy schema, approval evidence, non-escalation and revocation | 2.8D.4+ | Approved policy, two-tenant tests and revocation proof | Sí |
| RB-WF-AI-STEP | 2.8D.0 | `ai_runs.source_message_id` is unique; a workflow cannot create two AI runs for one source message | MVP limited to one AI step per execution | Architecture | Abort/restate uniqueness scope for a future multi-AI-step branch | 2.8D.3 | Approved extension ADR and migration-91-compatible tests | Sí |
| RB-WF-EVENTS | 2.8D.0 | Ticket effects made by AI omit the durable realtime/outbox event when no notifier is wired | AI execution disabled | Domain + Architecture | Decide which workflow effects require durable events | 2.8D.3 | Effect + event commit together; no pre-commit publication | Sí |

## Rollout rule

Rollout remains blocked while any row marked `Sí` is open. Technical acceptance
of Phase 2.7 (verdict B in `INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`) does
not lift these blockers, and no tenant is enabled by this phase.

## Explicit non-claims

- No consent policy is implemented by this register.
- No retention period is approved by this register.
- No independent review is performed here.
- No Scheduler job or service identity is deployed by this phase.

---

## Phase 2.8B update

| Blocker | Status after 2.8B |
| --- | --- |
| RB-AI-TENANCY | Partially addressed: configuration ownership exists; execution tenancy is 2.8C |
| RB-AI-CONTEXT | Open |
| RB-BOT | Open (private bot operations remain blocked) |
| RB-AI-QUOTA | Open |
| RB-AI-SECRETS | Partially contained: DTOs/credential catalogue; provider keys and plaintext line metadata remain |
| RB-IDENTITY | Open (external) |
| RB-LEGACY | Partially contained (historical-only admin/runtime) |
| D-REVIEW / D-CONSENT / D-OPTOUT / D-RET | Open |

No blocker is closed by configuration ownership alone.

## Phase 2.8C containment

`RB-AI-CONTEXT` and `RB-AI-TENANCY` gain bounded historical execution evidence; private producers and domain policies remain blocked. `RB-BOT`, `RB-AI-QUOTA`, `RB-AI-SECRETS`, `RB-IDENTITY`, and `RB-LEGACY` remain commercial blockers. AIR-02 and AIR-12 regression evidence does not enable private AI, outbound messaging, external tools or bot actions.

## Phase 2.8C.1 containment

`RB-AI-CONTEXT` and `RB-AI-TENANCY` gain a tested human-initiated runtime boundary: live
membership/permission/capability delegation, tenant-owned configuration binding, transactional
domain adapters and abandoned-run recovery. `RB-BOT`, `RB-AI-QUOTA`, `RB-AI-SECRETS`,
`RB-IDENTITY`, `RB-LEGACY`, `D-REVIEW`, `D-CONSENT`, `D-OPTOUT` and `D-RET` remain open. No tenant,
capability, permission or bot was enabled; commercial execution remains blocked by insufficient
evidence (see [delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md)).

## Phase 2.8D.2 containment

The deterministic workflow engine is implemented with tenant-owned executions, pinned published versions, durable admission, fenced claims, checkpoints and recovery. `RB-WF-ENGINE` has a tested core; `RB-WF-AI-STEP`, `RB-WF-EVENTS` and `RB-WF-AUTONOMY` remain blocked. `workflows_execution` and `TENANT_WORKFLOW_EXECUTION_ENABLED` are default-off, `WORKFLOW_EXECUTION_WORKER_ENABLED` is off, no execution permission is granted and no tenant is enabled. The AI producer still has no consumer. `RB-BOT`, `RB-AI-QUOTA`, `RB-AI-SECRETS`, `RB-IDENTITY`, `RB-LEGACY`, `D-REVIEW`, `D-CONSENT`, `D-OPTOUT` and `D-RET` remain open; commercial execution stays blocked by insufficient evidence (see [2.8D.2 acceptance](WORKFLOW_PHASE_2.8D.2_ACCEPTANCE.md)).

## Phase 2.8D.1 containment

`RB-AI-CONTEXT` and `RB-AI-TENANCY` gain an authenticated, contained producer and tenant-owned workflow configuration with immutable publications. The producer has no durable consumer, so no AI run can be admitted through HTTP. `RB-BOT`, `RB-AI-QUOTA`, `RB-AI-SECRETS`, `RB-IDENTITY`, `RB-LEGACY`, `D-REVIEW`, `D-CONSENT`, `D-OPTOUT` and `D-RET` remain open. No tenant, capability, permission, bot or workflow was enabled; commercial execution remains blocked by insufficient evidence (see [2.8D.1 acceptance](WORKFLOW_PHASE_2.8D.1_ACCEPTANCE.md)).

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

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 status

`RB-WF-EVENTS` is partially closed: durable waits, correlation, authorized resume,
expiration and cancellation are implemented and tested, but no autonomous event
producer is enabled and the event catalogue has one enabled type. `RB-WF-AUTONOMY`
remains blocked. Workflow commerce, bots, messaging, private inbound agents,
external tools, real multicoters and browser automation remain disabled. No
tenant capability, workflow or grant was enabled.
