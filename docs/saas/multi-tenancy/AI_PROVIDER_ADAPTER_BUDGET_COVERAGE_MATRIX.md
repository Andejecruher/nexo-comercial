# Provider Adapter Budget Coverage Matrix (current through F.5.4.0)

**Status:** audit only. No consumer was enabled, no policy was created, no unit
was added and no provider was called. This document distinguishes *available
infrastructure* from *effective integration*.

**Sources:** `backend/src/services/budgets/resource-budget.service.ts` and its
only non-test importers; `backend/src/worker.ts`; the document, extraction,
quotation, outbox and AI services; `AI_RESOURCE_BUDGET_IMPLEMENTATION.md`,
`AI_EXTERNAL_EFFECT_BUDGET_INTEGRATION.md`, `AI_PHASE_2.8F.4_ACCEPTANCE.md`.

---

## 1. What "effective" means

| Level | Meaning |
| --- | --- |
| **AVAILABLE** | The ledger/reservation infrastructure exists and is tested. |
| **WIRED** | A production consumer actually calls reserve/settle for its operation. |
| **ENFORCED** | A policy exists for that tenant/operation/unit and denial happens before the provider call. |
| **EVIDENCED** | Provider-reported usage settles the hold, and `uncertain` is reconciled with evidence. |

A consumer is only "covered" at ENFORCED/EVIDENCED. Distinguish a mandatory
code guard demonstrated with synthetic policies from productive policy
enablement: **3/7 consumers are WIRED, 2/7 have mandatory guards demonstrated
in tests, and none is productively enabled/approved by this checkpoint**.
No shared database or deployed configuration was inspected in F.5.4.0.

`DocumentBudgetGuard` now reserves for native and OCR stages.
`ExternalEffectGateway` and reconciliation also use the budget service.
AI execution, structured extraction, quotations and outbox remain uncovered.

## 2. Consumer matrix

| Consumer | Operation | Unit | Policy | Prior reservation | Attempt binding | Fence | Settlement | Uncertain | Recovery | Effective |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| AI execution (`AiExecutionWorker` → `ProviderFactory`) | `ai.generate` (catalogued for llm providers) | `input_tokens`, `output_tokens` | none applied | **no** | AiRun invocation/attempt; not a budget reservation | AiRun lease/heartbeat; not a budget fence | **no budget settlement** | dispatch `attempt_uncertain`; no budget hold | worker lease/deadline; no reconciler | **NOT COVERED** |
| Document processing (`DocumentProcessingWorker`) | `document.process` | `document_pages` | required; synthetic policies tested | **yes**, mandatory for real parser | durable job/attempt/hash + hold | job lease + fenced settlement | verified page count; interrupted-after-start estimated conservatively | local capacity, not remote uncertain | existing job recovery | **GUARDED / TEST-ENFORCED; default-off** |
| Structured extraction (`StructuredExtractionWorker`) | `extraction.structured` | tokens + requests proposed, not wired | none approved | **no** | job `attemptToken`, not gateway binding | lease + fenced settlement | **no budget settlement** | no remote usage hold | timeout currently retryable; must change before real provider | **NOT COVERED; F.5.4.0 DESIGN ONLY** |
| OCR (`DocumentOcrAdapter`) | `document.ocr` | `document_pages` | independently required; synthetic policies tested | **yes**, separate OCR hold | same owned document attempt, separate operation | same lease/fence | OCR page count or conservative interruption estimate | local capacity, not remote uncertain | existing job recovery | **GUARDED / TEST-ENFORCED; default-off** |
| External tools (`ExternalEffectGateway`) | 11 closed operations | per catalogue (`requests`, `quotation_requests`, `document_pages`, tokens) | policy lookup, but no tenant policy exists | **yes** | binding `attemptOrdinal`/`attemptToken` + linked reservation identity | attempt-token fence + terminal immutability | **yes** (settled/released/uncertain) | **yes**, hold retained | reconciliation with evidence (F.4) | **WIRED, not ENFORCED; 0 operations enabled** |
| Quotation requests (`QuotationService` → `QuotationAdapter`) | `quotation.request` | `quotation_requests` | none applied | **no** | request `attemptToken` | lease + fenced settlement | **no budget settlement** | status `uncertain`; no budget hold | retry/recovery; no reconciliation | **NOT COVERED** |
| Outbox (`OutboxProcessorService`) | messaging send / `ai.tool` shapes | `requests` (technical limiter only) | distributed rate-limit buckets, not the resource ledger | **no** | campaign guard attempt token where applicable | outbox attempt/guard | no budget settlement | campaign delivery uncertain, not budget | outbox retry/backoff | **NOT COVERED** (technical limits only) |

## 3. Infrastructure available vs integration effective

| Piece | Available | Effective for F.5 consumers |
| --- | --- | --- |
| Versioned budget policies and UTC periods | yes (F.2) | no tenant policy |
| Atomic multi-unit reservation | yes (F.2) | gateway; native/OCR guards reserve their page dimension |
| Idempotent settlement and release evidence | yes (F.2/F.4) | gateway/reconciliation and local document guards |
| Append-only ledger + rebuildable projection | yes (F.2) | document/external synthetic tests; no production enablement |
| Uncertain hold and evidence-based resolution | yes (F.2/F.4) | only external effects |
| `document_pages` unit in the closed catalogue | yes (F.2) | native `document.process` and OCR `document.ocr` mandatory guards |
| `quotation_requests` unit | yes (F.2) | **no budget consumer** (fairness only) |
| `input_tokens`/`output_tokens` units | yes (F.2) | **no AI consumer** |
| `extraction.structured` operation | yes (F.2) | **no consumer** |

## 4. Historical F.5.0 bypass inventory (document rows superseded)

The following list records the original F.5.0 findings. **Items 2 and 3 are
superseded by the mandatory native/OCR guards in F.5.1/F.5.2**, as reflected
in the current table above. Items 1, 4, 5 and 6 remain uncovered:

1. **AI execution** — `ProviderFactory` can construct `AnthropicProvider` /
   `OpenAIProvider` (NVIDIA endpoint) and the AI worker can invoke them. No
   budget call exists on that path.
2. **Document processing** — a sandboxed PDF extractor could run under
   `DocumentProcessingWorker` without reserving `document_pages`.
3. **OCR** — same job path, same absence of a hold.
4. **Structured extraction** — a real semantic provider could run without an
   `extraction.structured` hold.
5. **Quotation requests** — a real multicotizador adapter could run without a
   `quotation_requests` hold; the fair scheduler only orders work.
6. **Outbox** — a real WhatsApp send is bounded by the distributed rate limiter
   and semaphores, not by the resource budget ledger.

**These consumers must not be enabled until the gap is closed or explicitly
accepted as a documented condition.** RB-LIMITS stays open.

The external-tools gateway is the only path that reserves before dispatch, and
its production catalogue is entirely `blocked`; wiring it to a provider is a
separate authorization.

## 5. Provider reconciliation matrix (candidate adapters)

Legend: `yes` = evidenced by code/contract; `declared` = the catalogue declares
it but no provider contract proves it; `unknown` = no contract or evidence;
`no` = structurally absent. This matrix is about the *provider*, not the
reconciliation domain.

| Candidate | Operation type | Consumption possible | External effect possible | Idempotency supported | Status query available | Sufficient evidence | Timeout treatment | Retry allowed | Reconciliation supported | Human approval required |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Multicotizador (real) | quotation + effect | yes | yes (quote/offer) | `provider_key` declared; **unknown** in reality | **unknown** (no contract) | **no contract** | `uncertain` | only same identity + provider proof | policy exists; provider evidence **unknown** | yes (catalogue) |
| OpenAI / NVIDIA LLM | generation + cost | yes | no durable side effect (text) | provider may dedupe; **not guaranteed** | no | provider response only | `uncertain` | no automatic retry | limited: no status endpoint | yes (catalogue) |
| Anthropic LLM | generation + cost | yes | no durable side effect | same | no | provider response only | `uncertain` | no automatic retry | limited | yes |
| Google Document AI OCR | OCR + cost | yes | no durable side effect | `provider_status_query` declared | declared; not integrated | provider receipt/status | `uncertain` | no | possible with status evidence | yes |
| SMTP `email.send` | external effect | yes | **irreversible** | `none` | no | no | `uncertain` | **forbidden** | operator attestation alone is insufficient → effectively unreconcilable | yes |
| GCP Pub/Sub publish | external effect | yes | yes | `provider_key` | limited | provider receipt | `uncertain` | same key only | limited | yes |
| GCP Cloud Tasks enqueue | external effect | yes | yes | `provider_key` | limited | provider receipt | `uncertain` | same key only | limited | yes |
| GCS object read | read | yes (cost) | no | natural | n/a | object metadata | retry safe | yes | not needed | yes (catalogue) |
| Drive file export | read | yes | no | natural | n/a | file metadata | retry safe | yes | not needed | yes |
| Browser session | UI automation | unknown | yes | none | no | no | `uncertain` | no | no | yes; **blocked** |
| Local PDF parser | local compute | capacity only | no | deterministic by bytes | n/a | page hashes | release (no `uncertain`) | bounded retry | not an external effect | no |
| Local OCR | local compute | capacity only | no | deterministic by bytes + version | n/a | page hashes | release | bounded retry | not an external effect | no |

**The reconciliation domain does not automatically cover a provider.** A
provider can only be reconciled when it offers evidence that the closed policy
accepts. `D-REC` remains open for every row whose evidence is `unknown`/`no`.

## 6. Required changes before F.5 consumers are enabled

1. Wire reserve/settle into the consumer that is about to run a real adapter
   (parser/OCR first), using existing operations and units where possible.
2. Do not add units unless a real consumer needs them; `document_pages` already
   covers parser/OCR capacity.
3. Treat local parser/OCR holds as capacity, not commercial cost: release on
   failure, never `uncertain`.
4. Keep external effects on the existing gateway; do not create a second
   reservation path for them.
5. Create tenant policies only as an explicit product decision; tests use
   synthetic policies in disposable databases.
6. Do not count synthetic documents as commercial consumption.

## 7. Non-claims

- No budget policy, tenant, grant or provider was created or enabled.
- No usage was counted; no price or billing exists.
- A technical rate limiter is not an economic budget.
- One integrated gateway with zero enabled operations is not "complete
  coverage".

## Phase 2.8F.5.1 update (2026-12-15)

Native PDF extraction is now an **enforced** `document.process` /
`document_pages` consumer (`DocumentBudgetGuard`). Coverage becomes 2/7 wired
and 1/7 enforced. Every other adapter remains unwired; RB-LIMITS stays open.

## Phase 2.8F.5.2 update (2026-12-15)

Local OCR is now an **enforced** `document.ocr` / `document_pages` consumer with
its own hold, separate from the native one. Coverage becomes 3/7 wired and 2/7
enforced (native document stage and OCR stage of the same document worker). The
remaining adapters (AI execution, structured extraction, quotation requests,
outbox) are still unwired. No tenant policy exists outside disposable tests;
RB-LIMITS stays open. See `AI_OCR_BUDGET_ENFORCEMENT.md`.

## Phase 2.8F.5.3 note

Credential resolution is **not** a budgeted external operation and the GCP
Secret Manager adapter adds no budget consumer: coverage is unchanged at 3/7
wired and 2/7 enforced. A resolved secret never replaces a reservation,
permission or approval check; the external-effect gateway keeps its order.
No tenant policy or provider was enabled. See
`AI_PHASE_2.8F.5.3_ACCEPTANCE.md`.

## Phase 2.8F.5.4.0 — real extraction design, no coverage increase

F.5.4.0 changes no budget code or policy: coverage remains **3/7 wired, 2/7
mandatory-guard/test-enforced**, not productive enforcement. Proposed OpenAI
operation: `extraction.structured` with `input_tokens`, `output_tokens` and
`requests`, one reservation set owned by the existing gateway. First conservative
hold: 272,000 / 8,192 / 1; tenant limits require separate approval.

The current gateway settles held quantity, not measured tokens, and its
generic 4xx/invalid-response logic is not a real LLM accounting contract.
F.5.4.1 must add usage-aware dimensional settlement and separate execution,
consumption and semantic certainty. Invalid fields can still incur consumption.
Do not double-reserve at worker and gateway, release on schema failure or
present an estimate as provider-reported usage.

The historical reconciliation table is not provider proof. For the selected
OpenAI `store:false` path no usable lost-response status/charge-deduplication
guarantee is established. NVIDIA's model reference does declare 202 +
`NVCF-REQID`, but polling/usage sufficiency is not verified. `D-REC` stays open.
See `AI_PROVIDER_SELECTION_AND_MODEL_EVALUATION.md` and
`AI_PROVIDER_BUDGET_AND_CREDENTIAL_INTEGRATION_PLAN.md`.


## Phase 2.8F.5.4.1 update (2026-12-15)
| Consumer | F.5.4.1 status |
| --- | --- |
| OpenAI Responses structured extraction | Adapter + gateway budget path implemented and unit-tested; production operation BLOCKED; no productive policy |
| Other AI execution paths | Unchanged, still not resource-budget covered |

Coverage is code-and-test evidence, not productive enforcement approval.
`RB-LIMITS` remains open. See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.1.1 update (2026-12-15)
| Consumer | F.5.4.1.1 status |
| --- | --- |
| OpenAI Responses structured extraction | Reserve, measured settlement, overage, rollback and recovery crash-tested with synthetic local TLS; production operation still BLOCKED and no productive policy exists |

Coverage remains code/test evidence, not productive enforcement approval.
`RB-LIMITS` stays open. See
[F.5.4.1.1 acceptance](AI_PHASE_2.8F.5.4.1.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.2 update (2026-12-15)
No new budget dimension and no policy change. Semantic rejection remains
separate from economic settlement: an invalid, unsupported or ambiguous
candidate keeps the confirmed consumption and never releases the hold. The new
deterministic outcomes (evidence/value mismatch, provider-declared ambiguity,
withheld field, model mismatch) do not create a retry or a fallback.
`RB-LIMITS` remains open; no productive budget policy exists.
