# External Effect Idempotency and Reconciliation Design (Phase 2.8F.0)

**Status:** Phase 2.8F.3 implements durable effect bindings, idempotency
modes, attempt-token fencing and `uncertain` containment. Reconciliation and
human approval remain design-only (`D-REC` open; 2.8F.4 not started).

Related: `WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN.md`,
`AI_QUOTATION_IDEMPOTENCY_AND_RECOVERY.md`,
`AI_HUMAN_APPROVAL_CONTRACT_DESIGN.md`,
`JOB_RECOVERY_AND_RECONCILIATION.md`, `ADR-009`.

---

## 1. The guarantee we can and cannot make

We can guarantee: at most one **durable** effect intent per logical operation,
fenced by an attempt token, with an immutable receipt.

We cannot guarantee exactly-once delivery to an external provider. A timeout
after the provider accepted a request is indistinguishable from a timeout
before it. Any design that claims otherwise is lying. The honest target is
**at-most-once intent, evidence-based settlement, and reconciliation for
uncertain**.

---

## 2. Durable effect intent

Before invoking a provider, persist:

| Field | Rule |
| --- | --- |
| `tenantId` | authenticated context |
| `actorId`, `principalKind` | who asked |
| `resourceKind`, `resourceId`, `resourceVersion` | bound resource |
| `operation` | closed catalogue key |
| `providerId`, `adapterVersion` | selected, not model-supplied |
| `credentialReference`, `credentialVersion` | reference only |
| `inputSnapshot` | canonical, redacted, bounded |
| `requestHash` | hash of the canonical input + operation + provider |
| `idempotencyKey` | internal, derived from tenant + logical request + hash |
| `correlationId` | links run/step/case |
| `budgetReservationId` | held before the call |
| `deadline` | absolute |
| `attemptToken`, `attemptOrdinal` | fence |
| `state` | `intent` → `running` → `confirmed` / `failed` / `uncertain` |

### Reuse comparison

| Existing aggregate | Strengths | Gaps for a general external effect |
| --- | --- | --- |
| `OutboxEvent` | mature claim/lease/receipt for messaging | payload is an outbound message; no generic provider/operation/budget |
| `WorkflowStepEffect` | unique identity, request hash, attempt token, result hash | workflow-scoped; no credential/budget/provider policy fields |
| `AiToolCall` | invocation ordinal, request hash, attempt token | AI-run-scoped; no external provider receipt or reconciliation state |
| `QuotationRequest` | idempotency key, input/request hash, lease, deadline, attempts | quotation-specific; `result` is a provider-neutral outcome |

**Decision:** do not build a fifth execution engine. Extend the narrowest
existing aggregate for each effect domain, and define a shared **read-model
contract** (`EffectIntentView`) that all four can project:

```
{ tenantId, effectId, kind, operation, providerId, requestHash,
  attemptOrdinal, state, receipt?, uncertainReason?, budgetRef? }
```

A common abstraction is justified only for the *evidence and reconciliation
view*, not for a new queue, lease or dispatcher. The workflow engine remains
the only workflow engine; the quotation worker remains the quotation
executor.

---

## 3. Idempotency capabilities

Declare per provider operation (closed enum):

| Capability | Meaning | Behaviour |
| --- | --- | --- |
| `internal_only` | only our key dedupes | at most one in-flight attempt; retry only with evidence |
| `provider_key` | provider accepts an idempotency key | send the same key and request hash on retry |
| `provider_natural` | operation is naturally idempotent (e.g. read) | retry safe |
| `provider_status_query` | provider exposes status by our id | query before retry |
| `none` | no dedupe, no status | no automatic retry after an ambiguous failure |

Rules:

- An internal key does **not** oblige the provider to dedupe. Only a declared
  `provider_key` capability allows a retry that assumes dedupe.
- Same idempotency key + different request hash → `REPLAY_INCOMPATIBLE`,
  never the earlier result.
- Same key + same hash + confirmed result → byte-identical replay.
- Provider `none` + timeout → `uncertain`, never retry, never release budget.

---

## 4. Uncertain states

`uncertain` is terminal for the automated path. It is entered when:

- a timeout or connection loss happened after the request could have been
  accepted;
- the provider returned an ambiguous or malformed response;
- a worker died after send and before receipt.

It is **not** entered for a validation failure before send (that is `failed`).

An uncertain effect:

- keeps its budget reservation held;
- cannot be retried by the normal worker;
- cannot be "resolved" by creating a new request with a new key for the same
  business effect;
- can be read, but not silently mutated.

---

## 5. Reconciliation contract

```ts
reconcile({
  effectId,                    // original logical identity
  actorUserId,                 // human reconciler, not the AI
  permission,                  // dedicated, checked live
  reason,                      // required, bounded
  newState: 'confirmed' | 'failed',
  evidence,                    // provider status, receipt, bounded hash
  evidenceKind: 'provider_status' | 'provider_receipt' | 'operator_attestation',
  idempotencyProof             // same request hash / provider key
}): ReconciliationRecord
```

Required properties:

1. **Same identity.** Reconciliation attaches to the original `effectId` and
   `requestHash`; it cannot copy the effect into a new row.
2. **Evidence, not inference.** A model output, a document text or a guess is
   not evidence. Allowed: authorized provider status query, provider receipt,
   or an operator attestation with reason and accountability.
3. **Specific permission.** A dedicated reconciliation permission and tenant
   capability; not the generic AI-execution permission. No Owner auto-grant.
4. **Audit.** Previous state, new state, actor, reason, evidence hash,
   timestamp, budget settlement.
5. **No universal retry button.** Reconcile resolves a known effect; it does
   not re-execute. A new attempt requires a new authorized decision and a
   compatible idempotency identity.
6. **No automatic compensation** without a contract that names the
   compensation operation and its own idempotency.
7. **Budget.** `confirmed` settles the reservation; `failed` releases it only
   with evidence of no consumption.

An "insufficient evidence" outcome is valid: the record stays uncertain with a
note, rather than being forced.

---

## 6. Human approval linkage

Approval is a decision on one proposed effect, consumed once. It binds:

- operation, resource kind/id/version;
- principal (requester) and approver (distinct actor, never the AI);
- `inputSnapshot` hash and `requestHash`;
- provider policy digest and adapter version;
- validity window (`expiresAt`), status and decision reason;
- consumption (`consumedAt`, `consumedByEffectId`) set under the effect fence.

Rules:

- A changed payload or provider policy invalidates the approval.
- An approval does not expand the actor's authority, enable a capability,
  resume a workflow by itself, or reconcile an uncertain effect.
- Approval is not handover and not document-field confirmation; those are
  separate decisions with separate records.
- No approval aggregate is created in this phase.

---

## 7. What stays open

- `D-REC`: no reconciler exists; no permission; no UI.
- Whether reconciliation uses `WorkflowWait` + `AuditLog` + effect receipt for
  an MVP or a dedicated model.
- Which operations require approval.
- Retention of evidence and reconciliation records (`D-RET`).
- Provider status-query availability is unknown for every real provider.

## 8. Non-claims

- No exactly-once guarantee is made or implied.
- No real provider was queried.
- The quotation replay map is in-memory and not a durable guarantee.


## Phase 2.8F.3 implementation update

Migration 104 creates `external_effect_bindings` referencing existing
`workflow_step_effect`, `ai_tool_call`, `quotation_request` and `outbox_event`
identities (no fifth engine). Bindings store provider/operation, credential
id/version, attempt token/ordinal, idempotency mode/key, request hash, intent
snapshot (no secret), status and transport evidence. Triggers enforce immutable
identity/snapshot, closed one-way lifecycle, budget hold before dispatch,
append-only evidence and terminal immutability.

Implemented modes: `provider_key`, `provider_natural`, `provider_status_query`
and `none` (derived keys as documented in `AI_EXTERNAL_EFFECT_FENCING_AND_RECOVERY.md`);
replay checks identity and request hash and rejects incompatible replay;
`in_flight` conflicts fail; `uncertain` is terminal, holds the budget
reservation, has `contained` evidence and is never auto-retried or released.
Reconciliation, human approval, provider status query adapters, crash-injection
recovery and production wiring are NOT implemented.

---

## Phase 2.8F.4 status (2026-12-15)

Reconciliation is implemented as an additive decision per uncertain binding (`ExternalEffectReconciliation`), never a rewrite of the binding. Evidence is append-only with digests; only decisive outcomes resolve budget reservations. The provider-side evidence remains synthetic in tests.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.
