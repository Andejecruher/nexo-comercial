# AI Usage Reservation and Settlement (Phase 2.8F.2)

**Status:** implemented and exercised against real PostgreSQL with synthetic
data. No real provider is called. No billing concept exists.

Related: `AI_RESOURCE_BUDGET_IMPLEMENTATION.md`,
`AI_USAGE_LEDGER_AND_RECONSTRUCTION.md`, `AI_USAGE_UNCERTAINTY_AND_OVERAGE.md`,
`DISTRIBUTED_CONCURRENCY_CONTROL.md`.

---

## 1. Contract

```
reserved ──settle──▶ settled
    │
    ├──release──▶ released
    │
    └──uncertain──▶ uncertain ──(Phase 2.8F.4 reconciliation)──▶ settled | released
```

`ResourceBudgetService` (`backend/src/services/budgets/resource-budget.service.ts`)
exposes:

```ts
reserve(input): Promise<{ reservationIds, periodIds, replayed }>
settle(input): Promise<{ status, replayed, overage }>
readStatus(input): Promise<BudgetStatusDto>
checkPeriodProjection(tenantId, periodId): Promise<ProjectionCheck>
```

`reserve` throws `ResourceBudgetError` instead of returning a soft denial. A
caller cannot continue by ignoring a boolean.

## 2. Reserve algorithm

Inside one short transaction:

1. Read `clock_timestamp()` from PostgreSQL.
2. Look up the reservation identity. A complete, compatible existing set is a
   replay; an incompatible or partial set is rejected.
3. Resolve one effective policy per unit.
4. Upsert and `SELECT … FOR UPDATE` every period, in deterministic unit order.
5. Publish a newer version of the same policy on the period if needed.
6. Check every unit: `limit - consumed - reserved >= quantity`.
7. Apply a conditional `UPDATE` per period; zero rows means denial.
8. Insert one reservation row per unit and one `reservation_created` ledger
   event per row.

Any denial throws, so the whole transaction rolls back: multi-unit operations
reserve all dimensions or none. No transaction is held while a provider is
invoked; the caller reserves, commits, calls, then settles.

## 3. Reservation identity

```
(tenant, provider, operation, logicalRequestId, attemptOrdinal, unit)
```

- A technical retry with the same attempt is a replay and cannot double-hold.
- A new external attempt uses a new `attemptOrdinal` and its own hold.
- The request hash is checked, not part of the identity: same identity with a
  different hash is `incompatible_replay`, not a second hold.
- The policy version is recorded as evidence, not identity, so an
  administrative limit change cannot turn one attempt into two holds.

## 4. Settlement algorithm

The reservation row is read to find its period. Locks are always taken in the
order **period → reservation**, matching reserve's order, so settlement and a
concurrent replay cannot deadlock.

- `settled` requires `confirmedQuantity` and a declared evidence source
  (`provider_reported`, `local_verified`, `estimated`). The hold is removed and
  the confirmed amount is consumed. If confirmed exceeds the hold, the full
  amount is consumed and an overage is recorded (§ `AI_USAGE_UNCERTAINTY_AND_OVERAGE.md`).
- `released` requires evidence `kind ∈ {not_invoked, confirmed_zero,
  authorized_resolution}` plus a reference. A timeout or a local cancel alone
  is rejected.
- `uncertain` keeps the hold, increases the uncertain projection, and records
  evidence (`timeout`, `crash_after_send`, `unknown`). It is never released
  automatically.

Repeated compatible settlement returns `replayed: true` and writes nothing.
An incompatible settlement is rejected. An uncertain reservation cannot be
settled or released in 2.8F.2; it fails with `reconciliation_required`.

## 5. Evidence and privacy

Evidence is bounded to 4096 serialized characters and rejects keys that could
carry a prompt, secret, header or provider response body. The ledger stores
references, hashes and counters, never document text, prompts or credentials.

## 6. Concurrency evidence

`backend/src/__tests__/postgres/resource-budget.postgres.test.ts` (24 tests,
real PostgreSQL, parallel transactions):

- two concurrent reservations of 60 against a limit of 100: exactly one is
  admitted and the period holds 60;
- a denied multi-unit reservation leaves neither a reservation nor a period
  row;
- compatible replay keeps one reservation and one hold;
- incompatible replay is rejected;
- duplicate settlement keeps one consumed amount and one ledger event;
- release without evidence is rejected and keeps the hold;
- uncertainty keeps reserved and uncertain amounts and blocks settlement;
- overage is recorded without truncation;
- settlement after a newer period exists writes only to the original period;
- cross-tenant settlement is not found;
- direct SQL identity mutation, negative/zero quantities, ledger updates and
  deletes are rejected by the database.

## 7. Evidence level

| Guarantee | Evidence | Level |
| --- | --- | --- |
| No over-admission under concurrency on one period | two parallel real transactions | DIRECT (bounded sample) |
| Multi-unit atomicity | rollback assertion | DIRECT |
| Replay and duplicate settlement | postgres test | DIRECT |
| Uncertain hold retained | postgres test | DIRECT |
| Overage not truncated | postgres test | DIRECT |
| Real provider usage accounting | no real provider | PENDING |
| 50-way race of the plan | not run; two-way race | PARTIAL |

## 8. Authorization order around a private operation

When a runtime eventually consumes this boundary, the order is:

```
tenant status
  → principal identity
  → domain permission
  → tenant capability
  → feature gate
  → resource binding (owned row)
  → provider policy
  → required credential metadata
  → budget reservation (all units or none)
  → deadline / fencing token
  → [credential resolved only now]
  → provider invocation
  → settlement (idempotent)
```

Rules enforced by the pieces that exist:

- A reservation is not an authorization. It never replaces the principal or
  the domain permission check.
- A credential is not resolved while waiting for budget capacity. The
  reservation transaction is short and closes before resolution.
- Authority is revalidated at use: the credential resolver re-reads the exact
  version and owner after the SecretStore await.
- A budget policy cannot grant a provider, tool or domain permission.
- A deadline/fence belongs to the durable operation, not to the budget row.

The runtime wiring of this order into AI and document workers is not
implemented in 2.8F.2; it is an explicit condition in the acceptance.

## Phase 2.8F.5.4.1 update (2026-12-15)
`ResourceBudgetService.settleBatch` settles all reservations of one attempt in
a single transaction with the same lock order and ledger invariants as single
settlement. Measured quantities are integers; a quantity above the hold records
overage; a missing quantity is settled as `uncertain`, never as the full hold.
See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).
