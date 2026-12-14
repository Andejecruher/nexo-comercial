# Workflow Distributed Effect Recovery Verification (Phase 2.8D.3.1)

Status: real multiprocess evidence for the local domain effect path. External
providers and commercial tools remain out of scope.

## 1. Method

Independent Node processes (`helpers/workflow-effect-child.ts` and
`helpers/ai-worker-child.ts`) connect to the same disposable PostgreSQL
database with their own Prisma pools. Barriers are files; crashes are real
process exits or `SIGKILL`. No scenario is simulated with an in-process
exception.

Every scenario uses a tenant-owned workflow, a tenant-owned tool, a persisted
inbound message and the real effect runtime with the real receipt table.

## 2. Domain effect windows

| Window | Scenario | Observed |
| --- | --- | --- |
| Before the effect | child claims then exits 1 | step running, no receipt; after lease expiry recovery re-arms the step; the next process applies the effect once |
| During the transaction | rollback path | receipt and effect commit together or not at all (in-process rollback tests) |
| After effect + receipt, before checkpoint | child executes the effect then exits 1 | receipt confirmed, tag applied once; recovery adopts the receipt and checkpoints without a second tag |
| After checkpoint | child confirms the checkpoint | step succeeded; the effect is not repeated |
| After losing the lease | held child keeps its old claim while another process recovers and confirms | late `confirmSuccess` returns `fenced` (`attempt_settled`); one receipt, one domain mutation |

Identity and request hash are unchanged across recovery: the receipt is looked
up by `(execution, step, operation, invocation_ordinal)` and the stored request
hash must match. An incompatible request is rejected.

## 3. AI worker scenarios

Covered with independent processes:

1. two workers claim the same pending run; exactly one completes, the other is
   idle;
2. crash after claim and before the model; recovery plus a restarted worker
   completes it;
3. a prolonged fake call with heartbeat; a second worker finds no work;
4. a killed worker stops renewing; recovery after the lease completes the run;
5. a late worker cannot renew and its tool invocation is denied;
6. cancellation during a prolonged call leaves the run skipped with no model
   response;
7. revocation during a prolonged call ends with `authority_changed`, not
   success;
8. the absolute deadline aborts a heartbeating run and is not extended.

## 4. Non-goals and remaining gaps

- No external side effect is executed; there is no claim of atomicity between
  PostgreSQL and a provider.
- Uncertain outcomes are exercised in-process; a real external uncertainty
  source is not used.
- Parent-child recovery with the parent interrupted in a *separate process*
  from the child is covered by the atomic settlement design and the in-process
  recover sweep, not by a dedicated multiprocess scenario yet.
- Fairness across work classes is not measured.
- These are local results, not production SLAs.
