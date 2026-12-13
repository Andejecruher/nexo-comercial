# Infrastructure Stability Report (Phase 2.7H.0)

**Scope:** stabilization of the PostgreSQL test runner before any acceptance
claim. Every run below is recorded, including the failed ones.

## 1. Environment

| Item | Value |
| --- | --- |
| Node.js | v24.22.3 |
| PostgreSQL | 16.16 (local Docker, `localhost:5432`) |
| CPU / RAM | 16 vCPU AMD Ryzen 7 170 / 13 650 MiB |
| OS | Linux 7.2.15-76070215-generic |
| Runner | Jest 29.7, `jest.postgres.config.js`, `--runInBand` |
| Pub/Sub | local emulator at `localhost:8680` |

## 2. Method

- The problematic multiprocess suites were run **10 times each** after the
  harness corrections (predeclared repetition count).
- Two integral PostgreSQL runs were required; each run creates a fresh
  disposable database and applies all 89 migrations.
- A failure was never discarded: the failed log is kept and its cause is
  classified before any rerun.

## 3. Defects found and corrected

### 3.1 Intermittent crashed-holder failure (multiprocess concurrency)

**Reproduction:** immediate, in isolation, on the first run:

```
✕ recovers a crashed holder slot only after its lease expires
  expect(immediate.denied).toBe(1)  // received 0
```

**Cause (harness, not product):** the crashed holder acquired a lease with a
1-second TTL. The next assertion spawned a new ts-node child; startup took
longer than one second, so the contender legitimately saw an expired lease and
was admitted. The test depended on child startup latency.

**Correction:** the crashed holder now keeps a 60-second lease, the contender is
denied deterministically, and expiry is forced with the authoritative
PostgreSQL clock instead of sleeping. This exposed a second harness issue: the
`concurrency_leases_expiry_after_acquisition` CHECK rejects moving only
`expires_at` into the past (`23514`). The final harness moves the whole lease
window (`acquired_at`, `renewed_at`, `expires_at`) consistently, then verifies:

- the lease is reclaimed (row count 0 after the new acquire);
- the recovery process observes exactly one active slot (`maxObserved = 1`).

The product invariant (expiry must be after acquisition) was **not** weakened.

**Result after correction:** `distributed-concurrency.multiprocess` 10/10 pass.

### 3.2 `afterAll` timeout in `baseline-invariants`

**Reported:** a teardown timeout under integral execution.

**Investigation:** `dropIsolatedDatabase` executed a bare
`DROP DATABASE IF EXISTS`. If a pooled connection survived `$disconnect`,
PostgreSQL makes the drop wait on a lock until the Jest hook timeout.

**Reproduction status:** **not reproduced** in the two integral runs performed in
this phase (both green). The mechanism is plausible but unconfirmed; no claim of
root cause is made.

**Hardening (harness only):** both the per-suite helper and the global teardown
now terminate only that disposable database's backends and run
`DROP DATABASE ... WITH (FORCE)`, with a bounded three-attempt retry. This
cleans resources instead of skipping cleanup. No `forceExit`, no `--detectOpenHandles`
suppression, no timeout increase.

## 4. Repetition evidence

After the corrections, `stability-runs.txt` records:

| Suite | Runs | Passed | Failed |
| --- | --- | --- | --- |
| `distributed-concurrency.multiprocess` | 10 | 10 | 0 |
| `bulk-claim.multiprocess` | 10 | 10 | 0 |
| `distributed-rate-limiter.multiprocess` | 10 | 10 | 0 |
| `authorization-invalidation.multiprocess` | 10 | 10 | 0 |
| **Total** | **40** | **40** | **0** |

Integral PostgreSQL runs:

| Run | Suites | Passed | Failed | Skipped | Exit |
| --- | --- | --- | --- | --- | --- |
| 1 (before bulk-fairness and late-commit additions) | 57 | 697 | 0 | 1 | 0 |
| 2 (after additions) | see `INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md` | | | | |

## 5. Metrics harvested from the 10 repetitions

These are bounded local observations, not production capacity.

### Distributed semaphore (4 processes, capacity 2, 16 attempts)

| Metric | Across 10 runs |
| --- | --- |
| Persisted active leases (`maxObserved`) | **2 in every run** (never above capacity) |
| Admitted | 4–8 of 16 (remainder correctly denied) |
| p50 acquisition | 4.36–5.30 ms |
| p95 acquisition | 53.11–82.30 ms |

### Fair tenant selection (4 processes, 15 rounds each, 3 tenants)

| Metric | Across 10 runs |
| --- | --- |
| Selections | 39–69 (try-lock contention, never blocking) |
| Minimum tenant share | 0.315–0.333 (bound: > 0.2) |
| p95 selection | 40.94–49.92 ms |

### Distributed rate limiter (shared budget)

| Processes | Admitted | Denied | p50 | p95 | Duration |
| --- | --- | --- | --- | --- | --- |
| 1 | 50 (all 10 runs) | 0 | 1.62–2.26 ms | 2.87–10.37 ms | 436–499 ms |
| 2 | 100 (all 10 runs) | 0 | 1.92–2.32 ms | 2.59–7.95 ms | 461–539 ms |
| 4 | 200 (all 10 runs) | 0 | 2.15–2.56 ms | 13.73–19.86 ms | 638–772 ms |

Admission is exactly the configured budget in every run; no process observed
more admissions than the budget allows.

## 6. Reproduction commands

```bash
cd backend
NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=6144" \
  npx jest --config=jest.postgres.config.js --runInBand \
  src/__tests__/postgres/distributed-concurrency.multiprocess.postgres.test.ts
```

The 10× loop that produced `stability-runs.txt` is the same command per suite,
repeated, with each exit code appended to the record.

## 7. Limitations

- The concurrent-with-other-suites condition was exercised by the integral run,
  not by a dedicated CPU-starvation experiment.
- The teardown timeout was not reproduced; the hardening is preventive and
  cannot be claimed as a confirmed root-cause fix.
- Repetitions are local and bounded; they demonstrate stability in this
  environment, not a universal absence of flakiness.
