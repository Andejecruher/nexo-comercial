# LLM Crash Recovery Multiprocess Verification (Phase 2.8F.5.4.1.1)

## 1. Method

`backend/src/__tests__/postgres/structured-extraction-crash-recovery.postgres.test.ts`
uses a disposable migrated PostgreSQL database and an **independent child
process** (`helpers/structured-extraction-crash-child.ts`, launched with
`ts-node/register/transpile-only`). The child runs the real external-effect
gateway, real budget service, real binding repository, real attempt repository,
real controlled HTTPS transport and a local TLS server with an invocation
counter. It is killed with **SIGKILL** at a real boundary, never by a caught
JavaScript exception.

After the kill, the parent expires the lease and runs the real
`StructuredExtractionRepository.recoverExpired`. It then inspects the job,
binding, attempt, reservations and ledger.

## 2. Windows exercised

| Point | Boundary | Observed result |
| --- | --- | --- |
| A | After the durable binding intent | Binding `in_flight`, no attempt; recovery contains `invocation_uncertain`; **0** invocations |
| B | After reserve, before the fence | No binding; recovery retries; **0** invocations; the hold is retained (PARTIAL) |
| C | After the fence, before transport | Binding + dispatched attempt; recovery contains; **0** invocations |
| D | During the invocation (SIGKILL while the local server is responding) | **1** invocation; recovery contains; **no second invocation** |
| E | After the response, before it is persisted | **1** invocation; binding `in_flight`; recover contains; hold retained |
| F | After the durable receipt | **1** invocation; receipt terminal; recovery contains `result_unrecoverable`; one settlement set |
| G | During settlement (parent terminates the PostgreSQL backend) | **1** invocation; the settlement transaction rolls back: all reservations `reserved`, **0** `usage_settled` events |
| H | After settlement, before the checkpoint | **1** invocation; all reservations settled; recovery contains `result_unrecoverable`; a second recovery adds no ledger event |

The "during settlement" barrier is a test-only PostgreSQL trigger that sleeps
on the settlement update for a connection whose `application_name` is
`nexo_crash_settlement`; the parent terminates that backend. It is created in
the disposable database, not in a migration.

## 3. Guarantees demonstrated

- A possibly executed attempt is never re-invoked by recovery.
- A durable result is adopted without a provider call.
- A committed settlement is not repeated (recovery is a no-op the second time).
- A settlement interrupted by a backend crash leaves no partial ledger or
  projection state.
- A stale worker cannot write after recovery made the job terminal (fenced
  `UPDATE ... WHERE status='running' AND attempt_token=...`).

## 4. Conservative behavior to keep visible

- A crash after the fence but before bytes are sent is still treated as
  possibly executed: the job is contained, not retried. This favors never
  duplicating a provider call over availability.
- A crash after reserve but before the fence leaves an orphan hold; no
  component releases it automatically (PARTIAL, needs authorized resolution).
- A crash during settlement rolls back accounting but leaves the reservations
  held; a later authorized pass must settle or reconcile them.
- Local SIGKILL says nothing about provider-side execution. Exactly-once is
  **not** claimed against any external provider.

## 5. What this does not prove

- Provider idempotency or response retrieval.
- Production OpenAI availability, quality or privacy.
- That `AbortSignal` reverses provider-side consumption.
- Automatic settlement after a crash between binding completion and budget
  settlement.
