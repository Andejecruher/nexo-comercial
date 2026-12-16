# Phase 2.8F Handoff - External Integrations, Identity and Operations

Status: **preparation only**. Phase 2.8F is not started. Nothing in this
document is implemented, approved or enabled by Phase 2.8E.6.

## 1. Purpose

Phase 2.8E closed the conversational, document, extraction and simulated
quotation chain with synthetic fixtures and fake providers. Phase 2.8F is where
real providers, real credentials and real external effects would have to be
approved one by one. This handoff lists what is still missing and which existing
interfaces can be reused.

## 2. Existing interfaces that can be reused

| Interface | File | Reuse |
| --- | --- | --- |
| `QuotationAdapter` port | `backend/src/services/quotations/quotation-adapter.port.ts` | A real multicotizador adapter implements the same port; the fake stays for tests. |
| `QuotationAdapterResponse` | same | Response shape, simulated flag and evidence are already provider-neutral. |
| `StructuredExtractionProvider` port | `backend/src/services/extraction/extraction-provider.port.ts` | A real AI provider replaces the `unavailable` adapter. |
| Native PDF / OCR adapters | `backend/src/services/documents/document-extraction.adapters.ts` | `UnavailableNativePdfExtractor`, `UnavailableDocumentOcrAdapter` are the fail-closed defaults. |
| `AiExecutionAuthorization` | `backend/src/ai/security/ai-execution-authorization.ts` | Revalidates principal, permission, capability and conversational control at execution time. |
| `TenantCapability` catalog | `backend/src/services/tenants/tenant-capability.catalog.ts` | All capabilities default false; nothing is granted automatically. |
| Workflow waits | `backend/src/services/workflows/workflow-execution.repository.ts` | Single consumption, principal binding, deadline preservation. |
| Attempt tokens / leases | `backend/src/services/quotations/quotation.repository.ts` | Fencing for external effects. |
| Outbox / inbox | `backend/src/services/events/` | Durable dispatch and idempotent receipts. |
| `WorkflowConsumerRuntime` | `backend/src/services/workflows/workflow-consumer-runtime.ts` | Gate-per-consumer, fail-closed when a gate is on without a consumer. |

## 3. Pending dependencies

| # | Dependency | State | Decision needed |
| --- | --- | --- | --- |
| 1 | Credential management and storage | Not implemented | Where secrets live, rotation, per-tenant vs service identity. |
| 2 | Secret references in configuration | Only env booleans/URLs exist | A reference scheme that never logs the secret. |
| 3 | Real AI provider | Blocked | Provider, model, region, data-processing terms, cost. |
| 4 | Remote OCR (if approved) | Blocked | Parser/OCR dependency approval (see the parser decision record). |
| 5 | Quotas and rate limiting | Not implemented | Per-tenant and per-provider limits. |
| 6 | Budgets and consumption per tenant | Not implemented | Metering source, enforcement point, overage policy. |
| 7 | Service identities | Not implemented (`RB-IDENTITY`) | Workload identity, least privilege, no shared tenant-wide credential. |
| 8 | External tools / HTTP or browser adapters | Blocked | Which tools, allowlist, sandbox, egress policy. |
| 9 | Real multicotizador | Blocked | Contract, endpoint, auth, rate limits, response schema, error taxonomy. |
| 10 | External effects and idempotency | Port and receipts exist | Provider-side idempotency key semantics must be confirmed. |
| 11 | Uncertain and reconciliation | Terminal `uncertain` exists | An administrative reconciliation process is **not** implemented and is not authorized. |
| 12 | Audit of external calls | Local audit exists | Retention and export of provider evidence. |

## 4. Requirements that must remain true

- Every new provider starts with a gate default-off, a tenant capability
  default-false, and no automatic Owner grant.
- A real adapter must never be selected by an environment mistake while the
  fake is expected, and the fake must never be presented as a real result.
- `uncertain` must stay terminal until an approved reconciliation exists; a
  new request must not be used to launder an unresolved one.
- No credential, token, prompt, storage key or lease may appear in logs or DTOs.
- Real customer documents and real credentials are out of scope until an
  approved data-processing and retention decision exists (`D-RET`).

## 5. Non-claims

- No multicotizador contract, endpoint, insurer API or browser automation
  exists or is assumed.
- No provider is selected definitively.
- No production infrastructure, capacity or SLA is claimed.
- This document does not authorize Phase 2.8F; it only inventories it.

## 6. Phase 2.8F.0 update (2026-12-14)

The audit and architecture checkpoint is documented in
`AI_PHASE_2.8F.0_ARCHITECTURE_ACCEPTANCE.md` and
`AI_PROVIDER_AND_EXTERNAL_EFFECTS_AUDIT.md`. It confirms the inventory (96
models, 64 enums, 102 migrations) and the dependencies above, and adds designs
for credentials, identities, budgets/usage, the external tool and effect
boundary, idempotency/reconciliation, privacy/egress, parser/OCR approvals and
the 2.8F threat matrix. `ADR-009` is proposed. No provider is approved and no
gate changed; commercial authorization remains BLOCKED BY INSUFFICIENT
EVIDENCE. The proposed dependency order is 2.8F.1 → 2.8F.2 → 2.8F.3 → 2.8F.4 →
2.8F.5 → 2.8F.6 (`AI_PHASE_2.8F_IMPLEMENTATION_PLAN.md`).
