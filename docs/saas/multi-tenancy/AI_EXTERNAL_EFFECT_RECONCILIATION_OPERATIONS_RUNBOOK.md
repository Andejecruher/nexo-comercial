# External Effect Reconciliation Operations Runbook (Phase 2.8F.4)

**Status:** operator reference for a future enabled deployment. Nothing in this
document is a capability grant. Today every gate is off and every production
operation is `blocked`.

---

## 1. When an effect becomes uncertain

An effect ends `uncertain` when the dispatch happened but the outcome is
unknown (timeout after send, connection reset, worker crash after the request
left). The binding is terminal, the budget hold stays reserved and reflected as
`uncertain_amount`. Nothing retries automatically, by design.

## 2. Triage checklist

1. Open the case only with `tenant.tools.external.request` and the
   `provider_reconciliation` capability enabled for that tenant.
2. Read the binding (`GET /tenant/external-effects/{bindingId}`): confirm the
   operation, attempt ordinal, credential version and request hash.
3. Collect *provider-side* evidence first:
   - a provider status response or receipt (preferred),
   - a local checkpoint if the provider is queryable,
   - an operator attestation only as supporting context.
4. Attach each piece with `POST …/reconciliations/{id}/evidence`. Record the
   sha256 of what you saw, not the body itself.
5. Decide only when the evidence supports it.

## 3. Decision guide

| What you actually know | Outcome | Budget |
| --- | --- | --- |
| provider receipt/status shows the call succeeded | `confirmed_executed` + known quantities | settled with the confirmed quantity |
| provider status/checkpoint shows it never happened | `confirmed_not_executed` | released |
| you have nothing conclusive | `insufficient_evidence` | stays uncertain |
| two sources disagree | `contradictory_evidence` | stays uncertain |

If the effect executed but you do not know the consumed quantity, decide
`confirmed_executed` with `consumption: { certainty: 'unknown' }`. The hold is
left uncertain rather than released or settled at a guess.

## 4. What an operator must never do

- Never edit the binding, the reservation or the ledger directly.
- Never release a hold "to unblock" a quota when execution is possible.
- Never approve your own approval request.
- Never use reconciliation as a retry button: there is no resend path.
- Never attach a provider body, header, token or personal data as evidence.

## 5. Approvals

1. A requester (any principal can be the *execution* principal, but the
   requester is a user) calls `POST /tenant/external-effects/approvals` with
   the exact operation and payload.
2. A different user with `tenant.tools.external.approve` decides it within the
   validity window (15 minutes by policy).
3. The gateway consumes it once, atomically, when it dispatches. If dispatch
   fails before consumption, the approval remains `approved` until it expires.
4. To stop a pending dispatch, `POST …/approvals/{id}/revoke`.

## 6. Escalation signals

- `RECONCILIATION_ALREADY_OPEN`: another case is pending for the binding.
- `EXTERNAL_EFFECT_NOT_UNCERTAIN`: the binding is not in the reconcilable state.
- `RECONCILIATION_EVIDENCE_INSUFFICIENT`: the chosen outcome is not supported.
- `APPROVAL_NOT_DECIDABLE`: expired, already terminal, or self-approval.
- `APPROVAL_INTEGRITY_VIOLATION`: the database refused the transition; treat it
  as a defect, not a retry.

## 7. Disabling

Reconciliation and approval are gated independently. Setting
`EXTERNAL_EFFECT_RECONCILIATION_ENABLED=false` or
`EXTERNAL_OPERATION_APPROVALS_ENABLED=false` stops new work immediately;
existing rows remain as evidence. Disabling never resolves anything silently.
