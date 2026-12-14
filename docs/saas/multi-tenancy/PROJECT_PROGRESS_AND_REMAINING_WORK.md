# Project Progress and Remaining Work

Living inventory of Nexo Comercial after Phase 2.8D.4. It distinguishes three
different things that are often confused:

1. **Technical implementation** - the code, schema and tests exist.
2. **Security acceptance** - the guarantees were verified and accepted.
3. **Commercial authorization** - a tenant, module, bot or external provider may
   actually be enabled. This is a product/infrastructure decision and is
   **not** granted by 1 or 2.

Nothing in this document enables a tenant, capability, trigger, bot or external
provider.

## 1. Git baseline

- Branch `develop`, base `eecaaf3`.
- The 2.8A-2.8D.4 work is consolidated in local commits on top of that base (see
  `git log --oneline`). No push, merge, rebase or deployment was performed.
- `origin/develop` is behind the local branch by the consolidated commits.
- `docker_nuke.sh` remains untracked and excluded from every commit.

## 2. Phase status

| Phase | Status | Evidence |
| --- | --- | --- |
| 2.1-2.7 Multi-tenancy and distributed infrastructure | **Committed and accepted** | `odd/acceptance-report.md`, `ROLLOUT_PLAN.md` |
| 2.8A AI configuration ownership | Implemented, tested | `AI_CONFIGURATION_*`, ADR-005 |
| 2.8B AI execution identity and tool authorization | Implemented, tested | `AI_EXECUTION_IDENTITY_AND_PRINCIPALS.md`, ADR-006 |
| 2.8C Private execution delegation | Implemented, tested | `AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md` |
| 2.8D.0 Architecture and ADR-007 | Design accepted with conditions | `WORKFLOW_ENGINE_ARCHITECTURE.md`, ADR-007 |
| 2.8D.1 Configuration, versions and authenticated producer | Implemented, tested | `WORKFLOW_PHASE_2.8D.1_ACCEPTANCE.md` |
| 2.8D.2 Durable execution and step runtime | Implemented, tested | `WORKFLOW_PHASE_2.8D.2_ACCEPTANCE.md` |
| 2.8D.3 AI and domain effects | Implemented, tested | `WORKFLOW_PHASE_2.8D.3_ACCEPTANCE.md` |
| 2.8D.3.1 Stability, heartbeat and fencing | Implemented, tested | `WORKFLOW_PHASE_2.8D.3.1_STABILITY_AND_ACCEPTANCE.md` |
| 2.8D.4 Durable waits, events and authorized resume | Implemented, tested; partially accepted for security | `WORKFLOW_PHASE_2.8D.4_ACCEPTANCE.md` |
| 2.8D.5 Fairness and work-selection measurement | **Not started** | Required by `FAIRNESS_AND_WORK_SELECTION.md` |
| 2.8E Inbound/messaging integration | **Blocked** | Autonomous inbound and providers remain disabled |
| 2.8F AI quota, cost and credentials | **Blocked** | `RB-AI-QUOTA`, `RB-AI-SECRETS` |

## 3. Modules implemented

- Tenant identity: memberships, tenant roles, per-request context, capabilities,
  composite ownership keys and backfills.
- Messaging, campaigns, templates, media, CRM, tickets, departments, inbox and
  outbox under tenant scopes.
- Distributed coordination on PostgreSQL: rate limits, semaphores, fair tenant
  selection, leased claims, durable invalidation, retention and recovery.
- AI configuration ownership, execution identity, per-call tool authorization,
  private delegation, durable dispatch and a fenced AI worker.
- Bounded workflow engine: tenant-owned definitions, immutable published
  versions, durable executions, typed steps, checkpoints, effects and receipts,
  durable waits, a closed event catalogue and authorized resume.
- Frontend tenant workspace switching, AI tool configuration and the workflow
  execution surfaces present in the working tree.

## 4. Verified guarantees

- Cross-tenant references are physically impossible in the new aggregates
  (composite foreign keys plus guard triggers).
- Terminal states never return to a non-terminal state; identity, receipts and
  consumed events are immutable.
- Claims are exclusive, leases use the PostgreSQL clock and late writers are
  fenced by attempt tokens.
- A confirmed effect is adopted, never repeated; incompatible arguments are
  rejected; uncertain outcomes are terminal and never auto-retried.
- Workflow admission is durable; a retry never creates a second logical step or
  a second child `AiRun`.
- A wait holds no lease, concurrency slot or retry budget; one event resumes one
  wait after tenant, resource, schema and principal revalidation.
- Authorization is rebuilt from rows at every effect boundary; a persisted
  policy or event is never a grant.

## 5. Partially implemented

- **Workflow events:** waits and resume exist, but the enabled event catalogue has
  one type and no autonomous producer.
- **Authorization invalidation:** at-least-once with bounded convergence; latency
  under full load is characterized but not fixed.
- **AI execution:** the runtime is contained and tested, but no AI worker or
  dispatcher is deployed.
- **Frontend:** tenant workspace and AI tool surfaces exist; workflow
  administration and autonomous-trigger UI do not.
- **Observability:** bounded labels and lifecycle events exist; fairness across
  work classes is not measured.

## 6. Blocked functionality

| Block | Meaning |
| --- | --- |
| `RB-BOT` | Private bot operations are rejected for tenants. |
| `RB-AI-QUOTA` | No tenant token/cost accounting or AI fairness. |
| `RB-AI-SECRETS` | Global provider keys and plaintext line metadata remain. |
| `RB-IDENTITY` | Platform service identities are not in the repository. |
| `RB-LEGACY` | Historical consumers outside the new coordination. |
| `RB-LIMITS`, `RB-CAPACITY` | Production sizing is not approved. |
| `RB-SIGNED-URL` | Bearer-like signed URLs are not single use. |
| `RB-INV` | Revocation is eventually consistent, not instant. |
| `RB-WF-AUTONOMY` | No persisted autonomous trigger policy exists. |
| `RB-WF-AI-STEP` | One AI step per execution (source message uniqueness). |
| `D-REVIEW`, `D-CONSENT`, `D-OPTOUT`, `D-RET` | Legal/product reviews and retention periods. |

Commercial workflow execution, WhatsApp messaging changes, external tools,
multiquoters, browser automation and private inbound agents stay disabled.

## 7. Pending dependencies

- Production capacity and limits plan (`RB-LIMITS`, `RB-CAPACITY`).
- Deployed worker/dispatcher identities and private ingress (`RB-IDENTITY`).
- Secret-store migration and DTO minimization (`RB-AI-SECRETS`).
- Approved autonomous policy schema, approval and revocation semantics
  (`RB-WF-AUTONOMY`).
- Inbound provider integration and line verification (2.8E).
- Fairness measurement and uncertain-effect reconciliation (2.8D.5).
- Independent security review and retention decisions.

## 8. Residual risks

1. Fairness across work classes is unmeasured.
2. The adversarial matrix is broad but incomplete.
3. Invalidation convergence under load is bounded but not eliminated.
4. `uncertain` effects have no authorized reconciliation.
5. No independent external security review.
6. Workers and the AI dispatcher are not deployed; every gate is off.
7. The wait event catalogue is narrow and inbound providers are blocked.
8. Wait/event retention periods are undecided; deletion is forbidden meanwhile.

## 9. Test baseline (this consolidation)

| Suite | Result |
| --- | --- |
| Backend unit | 213 suites passed (2 skipped); 2147 passed, 3 skipped, 0 failed |
| PostgreSQL | 76/76 suites; 928 passed, 1 skipped, 0 failed |
| Frontend | 111 files, 674 passed |
| Prisma validate/generate | valid / exit 0 |
| Backend typecheck, test typecheck, build | exit 0 |
| Backend lint | exit 0; 0 errors, 3 pre-existing warnings |
| Frontend typecheck, build | exit 0 |

These are the results of the current working tree. They are not a claim that any
intermediate commit of the consolidation has been independently tested.

## 10. Prisma inventory

- 82 models, 54 enums.
- 97 migration directories; the latest is
  `00000000000096_workflow_waits_and_event_resume`.
- These counts describe the repository, not any deployed database.

## 11. Roadmap to commercial enablement

1. Close 2.8D.5 (fairness, uncertain reconciliation).
2. Approve autonomous policy or explicitly keep triggers manual/blocked.
3. Complete 2.8E inbound integration with verified line and tenant binding.
4. Approve capacity, limits and secret handling.
5. Deploy workers with least-privilege identities.
6. Independent security review and legal/retention decisions.
7. Pilot one tenant with explicit capabilities, then review.
8. Only then decide commercial rollout. No step is implied by a green test.

## 12. Frontend, platform administration, subscriptions, inventory and catalog

These are product tracks, not guarantees of this phase:

- **Frontend:** tenant workspace switching, AI tool management and workflow
  execution views exist. Pending: workflow definition editor, wait/execution
  monitoring, platform administration screens and accessibility/E2E coverage.
- **Platform administration:** the historical admin AI surface is contained to
  the platform partition. Pending: tenant administration, policy approval,
  observability dashboards and support tooling.
- **Subscriptions:** no billing/subscription module is implemented in this
  repository. It needs a product decision, a provider, tenant-owned lifecycle
  and entitlement mapping to capabilities.
- **Inventory and catalog:** not implemented here. They need their own tenant
  ownership, permissions, capabilities and domain events before workflows could
  use them.

Each of these needs its own ADR, ownership model, migrations and two-tenant test
matrix. They are listed to keep the boundary explicit, not as accepted scope.
