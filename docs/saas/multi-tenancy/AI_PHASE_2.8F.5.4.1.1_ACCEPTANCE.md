# Phase 2.8F.5.4.1.1 Acceptance

**Date:** 2026-12-15/16. **Scope:** durable receipt adoption, crash recovery and
final validation of F.5.4.1.
**Outcome:** the recovery gap is closed with real multiprocess crash injection;
F.5.4.1 H moves from CHANGES REQUIRED to **APPROVED WITH EXPLICIT CONDITIONS**.
F.5.4.2 was not started.

Repository: `Andejecruher/nexo-comercial`, `develop`, existing dirty tree
preserved. No commit, push, merge, reset, rebase or deploy. No dependency was
installed. No real secret, document, GCP access or provider call was used.
Gates remain default-off and the production operations remain BLOCKED.

## 1. Baseline and migration decision

| Item | Observation |
| --- | --- |
| Last migration | 107 |
| New migration | **None.** 108 was not needed: the existing binding, attempt, reservation, ledger and result tables already express the recovery identity. Only repository decisions changed |
| Prisma | Valid and generated |
| Node | 24.24.0 runtime; no dependency change |

## 2. Validation gate

Reproduced before implementing: P-13 denial, structured job ownership,
effect binding, local HTTPS contract, three-dimensional reservation,
`settleBatch`, overage and uncertain-hold retention. The effective worker
recovery mechanism is `StructuredExtractionWorker.runOnce` →
`StructuredExtractionRepository.recoverExpired`, inside the existing worker
loop (not a test-only method).

What a receipt actually keeps: tenant/job/binding/attempt identity, adapter and
model, request/schema digests, bounded provider ids/status, measured token
counts and usage source. It does **not** keep the provider response body, the
document text or a structured result. A receipt is not a result.

## 3. Recovery matrix (effective)

| Result | Binding | Attempt | Reservation | Action | Re-invocation |
| --- | --- | --- | --- | --- | --- |
| Pinned result | any | any | any | Adopt, job succeeded | No |
| Result with different pins | any | any | any | Integrity failure (PostgreSQL rejects the row first) | No |
| absent | absent | absent | absent | Retry | Allowed |
| absent | authorized/denied | absent | reserved | Retry; orphan hold retained | Allowed (nothing was sent) |
| absent | in_flight | dispatched | reserved | Contain `invocation_uncertain` | **No** |
| absent | uncertain | any | reserved/uncertain | Contain `invocation_uncertain` | **No** |
| absent | confirmed | any | settled/uncertain | Contain `result_unrecoverable` | **No** |

Recovery authority is the repository row lock plus the job state transition.
It adopts historical evidence without requiring the old attempt token to remain
valid, and it never rewrites the original binding, attempt or receipt. A stale
worker's fenced update affects zero rows.

## 4. Multiprocess crash injection

Independent child process, real PostgreSQL, real gateway/budget/binding/
attempt/transport, local TLS server with an invocation counter, SIGKILL.

| Point | Observed |
| --- | --- |
| A after durable intent | 0 invocations; contained `invocation_uncertain` |
| B after reserve, before fence | 0 invocations; retry; hold retained (PARTIAL) |
| C after fence, before send | 0 invocations; contained |
| D during invocation | 1 invocation; contained; no second |
| E after response, before persist | 1 invocation; contained; hold retained |
| F after durable receipt | 1 invocation; `result_unrecoverable`; one settlement set |
| G during settlement (backend terminated) | 1 invocation; full rollback; 0 `usage_settled`; all reservations reserved |
| H after settlement, before checkpoint | 1 invocation; all settled; no double settlement |

The crash-recovery suite is **10/10 passed**. It also adopts a pinned durable
result without a provider call and proves that PostgreSQL refuses a result with
a mismatched schema digest.

Conservative behavior kept visible: a crash after the fence but before bytes
are sent is still contained, not retried; the provider is never assumed to be
idempotent; local SIGKILL says nothing about provider-side execution.

## 5. Integral regression (fresh, after the last correction)

| Check | Command | Result | Exit |
| --- | --- | --- | --- |
| Backend suite | `jest --runInBand` | 248 suites (246 passed, 2 pending); 2614 tests (2611 passed, 3 skipped, 0 failed) | 0 |
| PostgreSQL suite | `jest --config=jest.postgres.config.js --runInBand` | 99 suites; 1170 tests (1169 passed, 1 skipped, 0 failed) | 0 |
| Frontend suite | `npm test` | 111 files; 674 passed | 0 |
| Backend typecheck | `tsc --noEmit` | Clean | 0 |
| Test typecheck | `tsc --noEmit -p tsconfig.test.json` | Clean | 0 |
| Backend lint | `npm run lint` | 0 errors, 3 pre-existing warnings | 0 |
| Backend build | `npm run build` | Success | 0 |
| Frontend typecheck | `npm run typecheck` | Clean | 0 |
| Frontend build | `npm run build` | Success | 0 |
| Prisma validate/generate | `prisma validate` / `generate` | Valid | 0 |

The historical baselines (2568 / 1153 / 674) are superseded by these fresh
runs; the counts increased because F.5.4.1 added tests. No assertion was
weakened.

## 6. Verdicts

- **A. Validation gate - APPROVED.**
- **B. Durable result adoption - APPROVED WITH EXPLICIT CONDITIONS.**
  Adoption requires a persisted, pinned checkpoint. A response lost before
  persistence is not reconstructible.
- **C. Receipt and binding integrity - APPROVED WITH EXPLICIT CONDITIONS.**
  Composite tenant/job FK, write-once receipt identity and bounded metadata.
  A receipt remains evidence, not a result.
- **D. Multiprocess crash injection - APPROVED WITH EXPLICIT CONDITIONS.**
  Eight real windows covered. Orphan hold after a pre-fence crash and manual
  follow-up after a mid-settlement rollback remain.
- **E. Fencing and concurrency - APPROVED WITH EXPLICIT CONDITIONS.**
  Stale workers are fenced and terminal jobs are not reactivated. Recovery
  concurrency relies on `FOR UPDATE SKIP LOCKED`; a many-worker stress run is
  not claimed.
- **F. Settlement and budget recovery - APPROVED WITH EXPLICIT CONDITIONS.**
  Rollback and no double settlement proven; post-crash settlement still needs
  an authorized pass.
- **G. Cancellation and revocation - APPROVED WITH EXPLICIT CONDITIONS.**
  AbortSignal cancels the local transport; no claim that provider consumption is
  reversed.
- **H. Effective recovery wiring - APPROVED WITH EXPLICIT CONDITIONS.**
  `recoverExpired` runs in the worker loop, gates stay off.
- **I. Integral regression - APPROVED.**
- **J. Technical closure of F.5.4.1 - APPROVED WITH EXPLICIT CONDITIONS.**
- **K. Preparation for F.5.4.2 - APPROVED WITH EXPLICIT CONDITIONS.**
- **L. Commercial authorization - BLOCKED BY INSUFFICIENT EVIDENCE.**

`RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET` and
`D-REC` remain open. A green run does not close `RB-INV` or `D-REC`.
