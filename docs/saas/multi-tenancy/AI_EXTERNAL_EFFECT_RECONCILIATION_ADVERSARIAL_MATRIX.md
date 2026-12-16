# External Effect Reconciliation Adversarial Matrix (Phase 2.8F.4)

**Status:** implemented. Every row is an attempted abuse and the layer that
refuses it. "DB" means a trigger/constraint/index enforced by PostgreSQL and
tested by direct SQL, not by the service.

---

## 1. Reconciliation

| # | Attack | Refused by | Evidence |
| --- | --- | --- | --- |
| R1 | Reconcile another tenant's binding | service scoping + `assert_reconciliation_target` (DB) | `never leaks another tenant effect`, `rejects a cross-tenant reconciliation written directly in SQL` |
| R2 | Reconcile a binding that is not `uncertain` | service + `assert_reconciliation_target` (DB) | `refuses to reconcile a binding that is not uncertain` |
| R3 | Rewrite the binding back to `pending`/`confirmed` | 104 terminal-status trigger (unchanged) | `settles…` asserts the binding stays `uncertain` |
| R4 | Change the reconciliation's target or identity | `assert_reconciliation_identity_immutable` (DB) | migration constraint |
| R5 | Decide without evidence | `assert_reconciliation_transition` (DB) + service | `requires evidence before a decision` |
| R6 | Claim contradiction from one source | `assert_reconciliation_transition` (DB) + service | `requires two sources for contradictory evidence` |
| R7 | Two decisive reconciliations for one binding | `uq_external_effect_reconciliations_decisive` (DB) | `forbids two decisive reconciliations…` |
| R8 | Two open cases for one binding | `uq_external_effect_reconciliations_open` (DB) | index |
| R9 | Attach evidence after decision | `assert_reconciliation_evidence_scope` (DB) | migration trigger |
| R10 | Update/delete evidence | `trg_external_effect_reconciliation_evidence_append_only` (DB) | migration trigger |
| R11 | Store a provider body/secret as evidence | allowlisted detail keys + bounded size + digest only | service validation |
| R12 | Reuse a reservation of another binding | `assert_reconciliation_settlement_scope` (DB) | settlement FKs + trigger |
| R13 | Settle a reservation that is not uncertain | `assert_reconciliation_settlement_scope` (DB) | `forbids resolving an uncertain reservation without a settlement` (inverse) |
| R14 | Settlement outcome contradicts decision | `assert_reconciliation_settlement_scope` (DB) | `forbids a settlement whose outcome contradicts the decision` |
| R15 | Resolve the reservation without a settlement | `prevent_usage_reservation_identity_mutation` (DB, relaxed only for settlements) | `forbids resolving an uncertain reservation without a settlement` |
| R16 | Decide twice concurrently | `FOR UPDATE` + partial unique index + settlement PK (DB) | `resolves… from independent connections exactly once` |
| R17 | Decrease `consumed`/`overage` through the projection | `enforce_resource_budget_period_projection` (DB) | migration trigger |
| R18 | Let an AI/service principal decide | `chk_external_effect_reconciliations_principal = 'user'` (DB) | migration constraint |
| R19 | Reconcile via `tenant.tools.external.execute` | routes require the dedicated `reconcile` permission | permission table is disjoint |
| R20 | Re-send or retry the effect during reconciliation | no code path calls transport; binding is not reactivated | design + no gateway call in service |

## 2. Human approval

| # | Attack | Refused by | Evidence |
| --- | --- | --- | --- |
| A1 | Self-approve | service filter + `assert_approval_transition` (DB) | `never allows self-approval…` |
| A2 | Reuse an approval for a different payload | `requestHash`/`inputDigest` comparison (DB + gateway) | `binds the approval to the exact request hash`, identity unit test |
| A3 | Consume an approval with a different binding | `assert_approval_transition` (DB) | `rejects consumption by a binding it did not approve` |
| A4 | Consume a foreign-tenant binding | `assert_approval_transition` (DB) | same test (`does not belong to tenant`) |
| A5 | Consume after expiry | `assert_approval_transition` (DB) | `refuses to consume an expired approval` |
| A6 | Decide after expiry | service clock filter + DB | `rejects a decision after the approval window closed` |
| A7 | Reopen a consumed approval | terminal-status trigger (DB) | `consumes…` (second change rejected) |
| A8 | Change the approval's identity after creation | `assert_approval_identity_immutable` (DB) | migration trigger |
| A9 | Start an approval as approved/consumed | `assert_approval_insert_scope` (DB) | migration trigger |
| A10 | Stack two live approvals for one operation | `uq_external_operation_approvals_live` (DB) | index |
| A11 | Dispatch a `requiresHumanApproval` operation without a consumed approval | `assert_binding_requires_consumed_approval` (DB) | migration trigger |
| A12 | Let a valid approval bypass a denied authorization | gateway still calls the authorization port | `does not let a valid approval bypass a denied authorization` |
| A13 | Bypass approval by omitting `approvalId` | gateway `approval_required` | unit test |
| A14 | Use an approval the port reports unusable | gateway `approval_rejected` | unit test |
| A15 | Malformed approval id | gateway input validation before any work | unit test |
| A16 | Let an AI principal approve | `requested_principal_kind = 'user'` + user FK decision | migration constraint |
| A17 | Approve an operation with no policy | `APPROVAL_POLICY_MISSING` + catalogue assertion | unit test |
| A18 | Approve without the `approve` permission | route `requireTenantPermission` | route table |
| A19 | Approve while `human_approval` capability is off | service capability check | service guard |
| A20 | Approve while the gate is off | service gate check | service guard |

## 3. What the matrix does not prove

- It does not prove any real provider behaved as claimed: the evidence is
  synthetic and no provider is enabled.
- It does not prove multi-process *kill* recovery of a reconciliation in the
  middle of its transaction; it proves concurrent double decisions across
  independent connections. A database transaction that is killed rolls back by
  PostgreSQL, which is covered by the existing crash-recovery suites of 2.8F.2/3.
- It does not grant or test a tenant capability: the tests inject a context with
  the capability while the database still has no capability row.
