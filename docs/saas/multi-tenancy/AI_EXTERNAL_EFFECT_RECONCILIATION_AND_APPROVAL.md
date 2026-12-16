# AI External Effect Reconciliation and Human Approval (Phase 2.8F.4)

**Date:** 2026-12-15 · **Status:** implemented, default-off. No real provider is
enabled, no tenant capability is granted, no role receives a permission and no
external call is made by this phase.

Related: `AI_PHASE_2.8F.4_ACCEPTANCE.md`,
`AI_EXTERNAL_EFFECT_UNCERTAIN_RESOLUTION.md`,
`AI_HUMAN_APPROVAL_EXECUTION_BINDING.md`,
`AI_EXTERNAL_EFFECT_RECONCILIATION_ADVERSARIAL_MATRIX.md`,
`AI_EXTERNAL_EFFECT_RECONCILIATION_OPERATIONS_RUNBOOK.md`,
`AI_EXTERNAL_EFFECT_IDEMPOTENCY_AND_RECONCILIATION_DESIGN.md`,
`AI_HUMAN_APPROVAL_CONTRACT_DESIGN.md`,
`AI_USAGE_UNCERTAINTY_AND_OVERAGE.md`.

---

## 1. The two problems this phase solves

After 2.8F.3 an effect can end `uncertain`: the request may or may not have
reached the provider, the budget hold stays reserved, and the binding is
terminal. Two things were missing, and neither is execution:

1. **A way to resolve uncertainty with evidence.** Without it the hold is
   stranded forever and the only alternatives are guessing or silently
   releasing capacity that may already be spent.
2. **A way for a human to authorize one concrete operation.** An AI principal
   can propose an effect, but a commercial effect must be decided by a person
   who is accountable for it.

Neither mechanism re-opens the effect. Reconciliation records a decision
*about* an already-existing uncertain binding; approval is a precondition
*around* a future dispatch. Neither one re-sends, retries, compensates or
reactivates an attempt, workflow or `AiRun`.

## 2. What is NOT built

- No new dispatch, attempt or workflow reactivation.
- No universal reconciliation engine: reconciliation is bound to exactly one
  `external_effect_bindings` row of one tenant.
- No automatic grant: `provider_reconciliation` and `human_approval` default to
  false, and the four catalogue permissions are attached to no role.
- No reuse of `tenant.tools.external.execute` as reconciliation authority.
- No AI or service principal can ever decide a reconciliation or an approval;
  `requested_principal_kind` is constrained to `user` and decisions record a
  `user` id.
- No real provider, adapter, parser or OCR engine; the eleven production
  operations stay catalogued `blocked`.
- No commercial authorization, price or billing. RB-LIMITS and D-REC are not
  declared closed (see the acceptance document).

## 3. Reconciliation is an additive decision, not a rewrite

The original binding keeps its `uncertain` status, its attempt fence, its
identity and its snapshot. Migration 104 makes `uncertain` terminal and that
stays true. Phase 2.8F.4 adds a separate append-only-compatible record:

```
external_effect_reconciliations (
  tenant_id, binding_id, reconciliation_key, requested_by_user_id,
  requested_principal_kind='user', request_reason, correlation_id,
  provider_policy_version, evidence_policy_version,
  status pending|decided|cancelled,
  decided_outcome, decided_by_user_id, decision_reason, decided_at
)
```

Why not flip the binding back to `pending` or `confirmed`? Because the binding
is a historical fact: *this attempt was made and its outcome is unknown*. A
decision that later says "we concluded it executed" is a different fact,
produced by a different actor at a different time with different evidence.
Overwriting the first would destroy the audit trail and would let a later
decision launder an earlier uncertainty.

Physical guarantees added by migration 105:

- A reconciliation references an **uncertain** binding of its **own tenant**
  (`assert_reconciliation_target`).
- Identity fields are immutable (`assert_reconciliation_identity_immutable`).
- The lifecycle is one-way; a decision requires evidence, and
  `contradictory_evidence` requires two distinct sources
  (`assert_reconciliation_transition`).
- At most **one open** case per binding and at most **one decisive**
  reconciliation per binding (partial unique indexes), so two incompatible
  decisions can never coexist.
- Evidence is append-only and may only be attached while the case is pending.
- A settlement row can only resolve a still-uncertain reservation that
  authorized the same binding, once, and its outcome must match the decision.

## 4. Evidence and outcomes

The closed outcome set is:

| Outcome | Decisive | Budget effect |
| --- | --- | --- |
| `confirmed_executed` | yes | the hold may be **settled** with a confirmed quantity |
| `confirmed_not_executed` | yes | the hold is **released** |
| `insufficient_evidence` | no | the hold stays uncertain |
| `contradictory_evidence` | no | the hold stays uncertain |

Evidence provenance is a closed enum: `provider_status_response`,
`provider_receipt`, `local_checkpoint`, `operator_attestation`, `unavailable`.
Evidence stores a provenance label, an optional reference, a sha256 digest and
a bounded JSON detail (allowlisted keys, ≤ 2 KiB). It never stores a provider
response body, header, token or secret.

Sufficiency is evaluated deterministically in
`external-approval-reconciliation.policy.ts`
(`evaluateReconciliationEvidence`), never by a model:

- `confirmed_executed` needs at least one source in
  `executionConfirmationSources` (`provider_receipt`, `provider_status_response`).
- `confirmed_not_executed` needs a source in
  `nonExecutionConfirmationSources` (`provider_status_response`,
  `local_checkpoint`).
- `contradictory_evidence` needs two distinct admissible sources.
- `operator_attestation` is recorded but never sufficient to confirm execution
  or non-execution.
- `unavailable` is never a decision.

Each production operation has an explicit policy entry; an operation with no
policy is not reconcilable (`RECONCILIATION_POLICY_MISSING`).

## 5. Human approval is operation-specific

An approval is a decision about ONE concrete operation, bound to:

`{ tenant, effect kind + id, provider, operation, canonical request hash,
canonical input digest, execution principal, provider policy version,
approval policy version, separation-required flag, expiry }`.

The canonical identity (`computeExternalOperationIdentity`) is computed by the
same function on the approval surface and in the gateway, so an approval can
never be reused for a different payload, effect, operation, provider, tenant or
policy version. The approval lifecycle is
`pending → approved|rejected|expired|revoked → consumed`, one-way and enforced
by trigger; separation of duties (requester ≠ approver) is enforced both in the
service and in the database when the policy requires it.

Approval **never widens authority**. The gateway still checks the global gate,
the tenant capability, the closed catalogue, the credential, the budget, the
authorization port and the attempt fence. A valid approval only satisfies the
"requires human approval" condition.

## 6. Consumption under the invocation fence

The approval is consumed inside the same transaction that opens the dispatch
(`ExternalEffectBindingRepository.openDispatch`), after the binding row is
written with `approval_request_hash` / `approval_input_digest`, and before it
becomes `in_flight`. A database trigger
(`assert_binding_requires_consumed_approval`) refuses an `in_flight` binding
whose intent snapshot declares `requiresHumanApproval` unless exactly one
consumed approval names that binding. A second trigger
(`assert_approval_transition`) refuses consumption by a binding whose identity
does not match the approval or after expiry. Both directions are required:
the gateway cannot dispatch without consumption, and an approval cannot be
consumed by the wrong binding.

## 7. Configuration

| Gate | Default | Meaning |
| --- | --- | --- |
| `EXTERNAL_EFFECTS_ENABLED` | false | execution (unchanged) |
| `EXTERNAL_EFFECT_RECONCILIATION_ENABLED` | false | reconciliation surface |
| `EXTERNAL_OPERATION_APPROVALS_ENABLED` | false | approval surface |
| `provider_reconciliation` capability | false | per tenant |
| `human_approval` capability | false | per tenant |

All five are independent and all must be true for the corresponding operation.
Configuration never grants a permission or enables a provider.
