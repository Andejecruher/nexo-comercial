# Human Approval Contract Design (Phase 2.8E.2)

**Date:** 2026-12-14 · **Status:** design only. No model, migration, permission,
route, capability or grant is created by this document.

This is the contract for a future approval of **one concrete commercial
operation**. It is not a generic approval engine, and it enables no quotation,
payment, external tool or reconciliation.

---

## 1. Why a separate contract

A human taking control of a conversation is not an approval. Approval is a
decision on a proposed effect, made by an actor who is distinct from the
requester, consumed once by that effect. Encoding it as message text, model
output or a boolean on the AI run would make self-approval possible and leave no
evidence.

## 2. Minimum record

A future `ApprovalRequest` (candidate model, not created) must carry:

| Field | Rule |
| --- | --- |
| `tenantId` | From the authenticated context, never the payload. |
| `executionId`, `stepId` | The admitted workflow step that proposes the effect. |
| `operation` | Closed catalogue key (e.g. `issue_quotation`). |
| `resourceKind`, `resourceId` | The bound resource, re-verified server-side. |
| `resourceVersion` | The version/hash the decision was made on. |
| `payloadHash` | Hash of the exact canonical payload. A changed payload invalidates the approval. |
| `requestedByActorId` | The requester (human or the principal behind the AI step). |
| `requestedAt` | PostgreSQL clock. |
| `expiresAt` | Bounded validity. An expired approval is unusable. |
| `status` | `pending` \| `approved` \| `rejected` \| `expired` \| `revoked` \| `consumed`. |
| `decidedByActorId` | The approver; must satisfy separation of duties. |
| `decidedAt`, `decisionReason` | Bounded evidence. |
| `consumedAt`, `consumedByEffectId` | Set once, under the effect's attempt fence. |

Evidence must be redacted and bounded; no full prompt, document text or
credential is stored in the approval row.

## 3. Separation of duties

- The requester cannot approve their own request, even if they hold the
  approval permission.
- An AI principal can never approve.
- An assigned agent has no approval authority merely because of the assignment.
- The approver needs an explicit permission (candidate:
  `tenant.ai.approvals.decide` or a domain-specific one), a tenant capability
  and a valid membership. No Owner auto-grant.
- Whether the approver must be a different user, a different role or a
  supervisor is a product decision (open).

## 4. Lifecycle

1. **Propose** inside the workflow step transaction: persist the request with
   the payload hash and resource version. The step becomes `waiting_approval`
   (or uses an existing wait) without holding a lease.
2. **Decide** through a tenant-aware route: re-read the request, the resource,
   the actor's live authority and the payload hash; append an immutable
   decision.
3. **Consume** inside the effect transaction: `SELECT … FOR UPDATE` the
   approval, verify `approved`, unexpired, unconsumed, same payload hash,
   resource version and tenant; mark consumed together with the receipt.
4. **Expire/revoke** independently. Revocation never cancels a confirmed
   effect; it only prevents a future one.

An approval is tied to one operation, one resource identity and one payload. It
never becomes a general authorization, a role or a reusable token.

## 5. What approval does not do

- It does not enable a capability or gate.
- It does not resume a workflow by itself; the step still needs its own
  principal authority, deadline and control state.
- It does not reconcile an `uncertain` effect.
- It does not authorize a real quotation, payment or external call in this
  phase.
- It does not bypass human-control containment.

## 6. Open decisions

1. Which operations need approval: quotation draft (read-only) vs acceptance
   vs policy issuance?
2. Which permission decides, and is it domain-specific?
3. Can an assigned agent approve, or only a supervisor?
4. Validity window and revocation authority.
5. Whether the approval is a workflow wait or a first-class aggregate.
6. Retention of decision evidence (`D-RET`).

## 7. Migration posture

No approval table is created in 2.8E.2. If a later phase approves the
aggregate, it must be an additive migration with tenant-leading keys, immutable
decision rows and no automatic grants. The existing `WorkflowWait` +
`AuditLog` + `WorkflowStepEffect` may cover a minimal MVP; a dedicated model is
preferred only if the evidence cannot be represented safely.

## 8. Verdict

**Approval contract: design accepted with conditions.** Conditions: product
decision on scope, approver permission and separation of duties; no
implementation until then.

---

## Phase 2.8F.4 status (2026-12-15)

The design is now implemented as `ExternalOperationApproval` (migration 105): tenant, effect identity, request/input digests, provider/approval policy versions, separation flag, bounded expiry and one-shot consumption under the dispatch fence. It remains default-off and grants nothing.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.
