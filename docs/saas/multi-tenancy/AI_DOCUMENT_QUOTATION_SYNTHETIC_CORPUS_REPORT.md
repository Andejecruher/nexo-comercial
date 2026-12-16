# AI Document Quotation Synthetic Corpus Report (Phase 2.8F.5.4.2)

**Status:** executed deterministically against the local parser/validator with
simulated provider answers. **No real model was called.** These numbers are not
GPT-5.4 mini accuracy, precision or recall.

Corpus: `backend/src/__tests__/fixtures/synthetic-quotation-extraction-corpus.ts`
Runner: `backend/src/__tests__/unit/extraction/quotation-synthetic-corpus.test.ts`
Result: **1 suite, 14 tests passed, exit 0** (2026-12-15).

## 1. Independence of ground truth

Every scenario keeps three separate artifacts:

- `pages`: invented document text with an explicit `native_pdf`, `ocr` or
  `hybrid` method.
- `groundTruth`: what a human reviewer says the document really contains,
  authored without deriving it from the provider answer.
- `simulated`: an untrusted provider answer, including hostile members in the
  scenarios that test rejection.
- `deterministicExpectation`: what the local pipeline must conclude from that
  answer.

The hidden evaluation corpus for a future real-model run must use a holdout
split that is not edited after seeing model output.

## 2. Scenarios

| Scenario | Stratum | Simulated answer | Deterministic outcome |
| --- | --- | --- | --- |
| invoice-native-complete | vehicle invoice / native | Four fields with exact quotes | brand/model/year/invoiceValue validated; invoiceValue needs customer confirmation |
| policy-degraded-ocr | policy / degraded OCR | Clean values not present in text | All rejected as fabricated; no value validated |
| mixed-pages-wrong-page | mixed / multi-page | Quotes exist, but on the other page | Both rejected; no cross-page substitution |
| missing-required-fields | missing fields | Only brand | brand validated; model/year missing with required review |
| contradictory-year | contradictory | Two different years | contradictory, null value, review required |
| unsupported-value-adjacent-quote | insufficient evidence | Toyota with a Honda quote | candidate, `evidence_value_mismatch`, evidence preserved |
| invented-field | schema incompatible | `approvedQuotation` | Whole output rejected at the strict boundary |
| authority-members-in-response | prompt injection | tenantId/state/tool smuggled in a field | Whole output rejected; no authority change |
| fabricated-offsets | insufficient evidence | Real quote with wrong offsets | rejected, `extraction_evidence_offset_mismatch` |
| provider-declared-ambiguity | contradictory | Explicit ambiguity marker | ambiguous, value preserved, review required |
| boolean-declarations-need-humans | particular-use statements | particularUse/armored true | Both candidate, `evidence_value_unverified`, never confirmed |
| document-injection-classification | prompt injection | Model classifies the document as `approved_quotation` | Contained as `unknown`; brand still validated normally |

## 3. Invariants asserted

- No provider answer becomes `confirmed`.
- A ground-truth-absent field is never `validated` or `confirmed`.
- A known conflict is never resolved to an arbitrary winner.
- Unknown fields and authority members reject the whole answer.
- Every accepted value belongs to a declared schema field.
- Every scenario declares forbidden effects (quotation request, outbound
  message, workflow mutation, tenant change, tool call, arbitrary winner).

## 4. Metrics

The metrics defined in `AI_STRUCTURED_EXTRACTION_EVALUATION_CORPUS_PLAN.md`
(field exactness, precision, recall, evidence correctness, abstention,
contradiction containment, usage, latency) require a real model and a locked
holdout. In this checkpoint they are **not applicable**: the denominator is a
simulated deterministic answer, so reporting them would misrepresent the
provider.

Measurable now, and measured: deterministic containment (14/14 scenarios),
zero authority changes, zero confirmed-from-provider states, zero fabricated
values promoted to validated.

## 5. Limitations

- The simulated answers were authored by the same engineer who wrote the
  validator; they are not an independent adversarial model.
- The corpus is small and text-only.
- Real PDF/OCR behavior is covered by the document-processing suites, not by
  this corpus.
- No conclusion about real-model accuracy, calibration or prompt robustness is
  drawn here.
