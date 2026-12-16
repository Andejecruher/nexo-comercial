# Human Approval Bound to Execution (Phase 2.8F.4)

**Status:** implemented; default-off. Extends
`AI_HUMAN_APPROVAL_CONTRACT_DESIGN.md` (design) into a concrete record.
See also `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md`.

---

## 1. Approval is a precondition, not a permission

An approval answers one question: *may this exact operation with this exact
input proceed?* It does not answer *is this principal allowed to call the
provider?* Those are separate controls and the gateway runs both.

Execution order in `ExternalEffectGateway.execute`:

1. global gate (`EXTERNAL_EFFECTS_ENABLED`)
2. catalogue lookup (closed operation)
3. tenant capability + principal authorization
4. destination policy / SSRF pinning
5. canonical request hash
6. **canonical operation identity + approval precondition (new)**
7. credential resolution
8. budget hold
9. dispatch binding opened `in_flight`, **approval consumed in the same
   transaction (new)**
10. final authorization + credential revalidation
11. transport
12. outcome classification under the attempt fence

Steps 6 and 9 are the F.4 additions. Everything else is unchanged and still
runs.

## 2. The identity that binds them

`computeExternalOperationIdentity` hashes:

```
inputDigest  = sha256(canonicalJson(payload))
requestHash  = sha256(canonicalJson({
  tenantId, effectKind, effectId, providerId, operation,
  providerPolicyVersion, inputDigest
}))
```

The approval stores both digests. The dispatch stores the same two digests on
the binding (`approval_request_hash`, `approval_input_digest`). The consumption
trigger compares the approval's digests with the consuming binding's digests, so
an approval for payload A cannot consume against a binding for payload B even
if both are in the same tenant with the same operation.

## 3. Separation of duties

`ExternalOperationApprovalPolicy.separationRequired` is pinned on the approval
at request time. When true:

- the service's `decide` filters out `requestedByUserId = caller`, so a
  self-approval never mutates a row;
- the database trigger raises `self-approval is forbidden by the operation
  approval policy` if a self-decision is attempted by SQL.

## 4. One approval, one dispatch

`uq_external_operation_approvals_live` allows at most one `pending`/`approved`
approval per `(tenant, effect kind, effect id, operation, requestHash)`. A
consumed approval is terminal and can never be consumed again. A dispatch
without a consumed approval is refused by
`assert_binding_requires_consumed_approval` when its snapshot declares
`requiresHumanApproval`.

## 5. What approval does not do

- It does not enable a capability, a gate or a provider operation.
- It does not bypass budget, credential, authorization or fencing.
- It does not execute anything; the gateway does, and only after every other
  control passes.
- It does not let an AI principal approve. Only a `user` can decide.
- It does not reconcile an uncertain effect. Reconciliation is a separate
  decision with a separate permission.
