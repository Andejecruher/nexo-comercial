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

## Rollout rule

Rollout remains blocked while any row marked `Sí` is open. Technical acceptance
of Phase 2.7 (verdict B in `INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`) does
not lift these blockers, and no tenant is enabled by this phase.

## Explicit non-claims

- No consent policy is implemented by this register.
- No retention period is approved by this register.
- No independent review is performed here.
- No Scheduler job or service identity is deployed by this phase.
