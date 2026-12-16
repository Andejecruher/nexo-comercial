# LLM Dispatch Recovery and Uncertain Outcomes (Phase 2.8F.5.4.1)

## 1. Outcome classes

| Situation | Recorded outcome | Automatic retry |
| --- | --- | --- |
| Denied before the fence (gate, authorization, kind, budget) | No binding; error | No |
| Binding opened, receipt failed, nothing sent | `failed`; hold released | No |
| Transport failed after dispatch | `uncertain`; hold retained/measured | **Never** |
| HTTP 408/429/5xx | `uncertain`; hold retained/measured | **Never** |
| Definitive 4xx | `failed`; hold released | No |
| Response received, output invalid | binding `uncertain`; measured usage settled | No |
| Response received, valid | `confirmed`; measured usage settled | No |
| Local deadline / cancellation after dispatch | `uncertain` | No |

A new internal idempotency key does not make an uncertain invocation retryable.
No provider idempotency header is invented; the operation declares `none`.

## 2. Durable evidence

The binding records identity, attempt fence, request hash and intent snapshot.
The attempt receipt records the exact job/binding/attempt and the bounded
provider metadata. The extraction result, when persisted, is the only
checkpoint that can be adopted safely.

## 3. Adoption rules

- Result received and persisted: a compatible later worker may adopt it
  without a new provider call.
- Result received in memory but lost by a crash: it cannot be reconstructed.
  The provider is not asked to return a stored response; `store:false` is not
  a retrieval guarantee.
- Durable receipt without an extraction checkpoint: uncertainty remains.
- Settlement committed: no second settlement (budget replay rules).
- Obsolete worker: its attempt token is stale; writes are rejected.
- Late result: cannot overwrite a terminal job.

## 4. Cancellation

The controlled transport accepts an `AbortSignal` and destroys the local
socket. Cancellation before reservation prevents any hold; after reservation
but before dispatch releases; after dispatch is `uncertain`, because local
cancellation cannot prove the provider did not execute. Revocation, deadline
and worker shutdown are separate triggers with the same honesty rule.

## 5. What is NOT demonstrated

- Multi-process crash injection at each window (not implemented in this
  checkpoint).
- Automatic settlement after a crash between binding completion and budget
  settlement.
- Provider-side idempotency or response retrieval.
- Proof that local cancellation stops provider-side work.

These are explicit conditions for F.5.4.2/hostile acceptance; `D-REC` stays
open.

## Phase 2.8F.5.4.1.1 update (2026-12-15)
The recovery path is now implemented in `StructuredExtractionRepository.
recoverExpired`. It adopts a pinned durable result, contains any dispatched
attempt or non-authorized/denied binding, and retries only a crash before the
fence. Multiprocess SIGKILL evidence covers A-H; no possibly executed attempt
was re-invoked. See
[F.5.4.1.1 acceptance](AI_PHASE_2.8F.5.4.1.1_ACCEPTANCE.md).
