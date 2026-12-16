# AI Phase 2.8F.4 Acceptance

**Scope:** authorized reconciliation of uncertain external effects and a
minimal, operation-specific human approval mechanism.

**Not in scope / not started:** Phase 2.8F.5 (parser, OCR and authorized
adapters); real providers; commercial authorization; billing.

---

## 1. Baseline and artifacts

| Item | Before F.4 | After F.4 |
| --- | --- | --- |
| Prisma models | 107 | 111 |
| Prisma enums | 78 | 82 |
| Migration directories | 105 (last 104) | 106 (last 105) |
| Tenant capability enum | closed without reconciliation/approval | `provider_reconciliation`, `human_approval` added, default false |
| Catalogue permissions | `tenant.tools.external.execute` | + `read`, `request`, `approve`, `reconcile`; zero grants |
| Production operations enabled | 0 | 0 (all 11 still blocked) |

Migration `00000000000105_external_effect_reconciliation_and_human_approvals`
is additive only and was verified fresh and as a real 104 → 105 upgrade on
disposable PostgreSQL databases, preserving an existing `uncertain` binding and
its rows. No previous migration was modified, no shared database was migrated,
no reset/push/backfill was run and no real secret was read.

Implemented artifacts:

- `backend/prisma/migrations/00000000000105_external_effect_reconciliation_and_human_approvals/`
- `backend/prisma/schema.prisma` — `ExternalEffectReconciliation`,
  `ExternalEffectReconciliationEvidence`,
  `ExternalEffectReconciliationSettlement`, `ExternalOperationApproval`;
  four enums; two capabilities; relations; `approval_request_hash` /
  `approval_input_digest` on `ExternalEffectBinding`.
- `backend/src/services/external/`:
  `external-approval-reconciliation.policy.ts`,
  `external-effect-reconciliation.service.ts`,
  `external-operation-approval.service.ts`, plus changes in
  `external-effect.contracts.ts`, `external-effect.gateway.ts`,
  `external-effect-binding.repository.ts`, `external-operation.catalog.ts`.
- `backend/src/services/budgets/resource-budget.service.ts` —
  `resolveUncertainWithin` / `resolveUncertainReservation`.
- `backend/src/controllers/tenant-external-effects.controller.ts` and
  `backend/src/routes/tenant-external-effects.routes.ts`, wired in
  `backend/src/routes/index.ts`.
- `backend/src/config/tenant-openapi.ts` and `backend/src/config/env.config.ts`.
- Tests: `external-approval-reconciliation.test.ts` (unit),
  `external-effect-reconciliation.postgres.test.ts`,
  `external-effect-reconciliation-upgrade.postgres.test.ts`.

No real external call, provider, message, IAM grant, dependency install or
secret access occurred. `docker_nuke.sh`, `develop` and uncommitted work were
not touched.

## 2. Evidence

| Check | Result |
| --- | --- |
| Unit suite | 2414 passed, 3 skipped |
| New F.4 unit suite | 17 passed |
| New F.4 PostgreSQL suite | 19 passed |
| 104 → 105 upgrade suite | 1 passed |
| 2.8F.3 PostgreSQL suites (regression) | 14 passed |
| `typecheck`, `typecheck:test` | pass |
| `lint` | 0 errors (3 pre-existing warnings in an unrelated file) |
| Full PostgreSQL suite | see §4 |

## 3. Verdicts

Legend: **APPROVED** · **APPROVED WITH EXPLICIT CONDITIONS** · **CHANGES
REQUIRED** · **BLOCKED BY INSUFFICIENT EVIDENCE**.

| # | Axis | Verdict |
| --- | --- | --- |
| A | Migration 105 (fresh + real 104 → 105 upgrade, no grants, no capability) | APPROVED |
| B | Reconciliation domain (binding preserved, no re-execution, one decisive decision) | APPROVED |
| C | Budget resolution (uncertain only via a committed settlement) | APPROVED WITH EXPLICIT CONDITIONS |
| D | Human approval (operation-specific, separation of duties, one-shot consumption) | APPROVED |
| E | Permissions, capabilities and gates (no grants, default-off, no reuse of execute) | APPROVED |
| F | HTTP API and OpenAPI (allowlist DTOs, tenant isolation, no secrets) | APPROVED |
| G | Adversarial and concurrency tests | APPROVED |
| H | Multiprocess crash recovery | APPROVED |
| I | Real provider / Phase 2.8F.5 containment | APPROVED |
| J | RB-LIMITS / D-REC closure and commercial authorization | BLOCKED BY INSUFFICIENT EVIDENCE |

### A. Migration
Fresh deploy and 104 → 105 upgrade both apply cleanly. The upgrade keeps an
existing `uncertain` binding unchanged, creates no reconciliation or approval
row, grants the four permissions to nobody and leaves both capabilities
absent. Two 2.8F.2 triggers are replaced (reservation identity, period
projection) with the single documented relaxation.

### B. Reconciliation
The binding stays `uncertain`; the decision is a separate row. At most one open
and one decisive case per binding. Identity immutable, lifecycle one-way,
evidence append-only and required before a decision.

### C. Budget resolution — conditions
Approved **only** under these explicit conditions:

1. A reservation is resolved only if it is linked to the reconciled binding in
   `external_effect_budget_bindings`. An uncertain reservation of another
   effect is never touched.
2. `confirmed_executed` settles only units with a known confirmed quantity. A
   missing unit keeps its hold uncertain; nothing is released by guess.
3. Overage is recorded, not capped or billed.
4. Consumer budget coverage is still incomplete: not every consumer reserves
   through this ledger, so no claim is made that all usage is covered.

### D. Human approval
Bound to tenant, effect identity, request/input digests, provider and policy
versions, execution principal and expiry. Self-approval is refused by the
service and by the database. Consumption happens inside the dispatch
transaction, verified in both directions by triggers.

### E. Permissions, capabilities, gates
Four permissions are seeded with zero role/Owner grants. `provider_reconciliation`
and `human_approval` are absent by default. `tenant.tools.external.execute` is
never used as reconciliation authority. Three env gates default to false.

### F. HTTP and OpenAPI
Routes require authentication, tenant context and a dedicated permission;
controllers use Zod allowlist DTOs; foreign rows are 404. No route returns a
credential, lease, token or provider body. OpenAPI documents every route.

### G. Adversarial and concurrency
See `AI_EXTERNAL_EFFECT_RECONCILIATION_ADVERSARIAL_MATRIX.md`. Cross-tenant,
double-decision, evidence and settlement attacks are refused by the database
and tested by direct SQL. Two independent connections racing one decision
produce exactly one settlement and one ledger row.

### H. Multiprocess crash
A child process opens a transaction, writes a decision, a settlement and a
reservation update, signals readiness and is `SIGKILL`ed. The parent observes
no committed state (case still `pending`, reservation still `uncertain`, zero
settlements) and then reconciles successfully.

### I. Containment
No production operation is enabled, no real provider is wired, and no 2.8F.5
artifact was started. The gateway remains unreachable in production because
no authorization port is implemented outside tests.

### J. RB-LIMITS / D-REC and commercial authorization
**BLOCKED BY INSUFFICIENT EVIDENCE.** Consumer budget coverage is not complete,
operation evidence contracts are not final, and no commercial authorization is
implemented. RB-LIMITS and D-REC are therefore **not** declared closed and
commercial authorization remains **blocked**.

## 4. Full PostgreSQL suite

`npm run test:postgres` on a disposable database:

```
Test Suites: 95 passed, 95 total
Tests:       1 skipped, 1127 passed, 1128 total
```

The multiprocess crash case was added after that run and passed in a focused
re-run of its suite (19/19).
