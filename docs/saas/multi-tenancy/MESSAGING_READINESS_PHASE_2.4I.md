# Messaging readiness — Phase 2.4I

Status: **technically implemented in part; not complete; no tenant enabled.**
Phase 2.4 is **not** declared complete and Phase 2.5 has not started.

Legend: I+V = implemented and verified · I = implemented, not verified ·
P = partial · B = blocked · N = not started.

## Inventory verified at the start

- Branch `develop`, 1 commit ahead of `origin/develop` (`fd14066`), uncommitted
  local work preserved (including `.atl/*`, `docker_nuke.sh`, frontend changes).
- 65 Prisma models after this checkpoint (64 + `TenantCapability`), 41 enums
  (40 + `TenantCapabilityKey`), 72 migration directories (71 + `00000000000071`).
- No commit, push, merge or deployment performed. No real data migrated.

## Subcheckpoint status

| Subcheckpoint | State | Notes |
| --- | --- | --- |
| 2.4I.0 Security closure gate | P | Fencing residual fixed + PostgreSQL race test; legacy HTTP attachment suite, exhaustive route audit and Pub/Sub emulator still pending |
| 2.4I.1 Capability persistence | I+V | Model, migration, catalog, service, audit, admin endpoints |
| 2.4I.2 Capability enforcement | P | TenantContext, HTTP messaging, outbound worker, media worker, realtime; inbound policy documented only |
| 2.4I.3 Authorized media access | P | Tenant-scoped download endpoint implemented; signed-URL policy documented; dedicated HTTP suite pending |
| 2.4I.4 Frontend workspace foundation | P | Provider/store/transition implemented + tested; not mounted in a full workspace UI |
| 2.4I.5 Distributed verification | B | Pub/Sub emulator not available; media two-worker PostgreSQL suite not added |
| 2.4I.6 Rollout readiness | P | Plan updated; independent review still blocked |

## 1. Fencing residual (fixed)

The residual race was the path that released the attempt fence **before**
writing the terminal state (WhatsApp window closed), and failure updates that
were not token-conditional. Changes in `outbox-processor.service.ts`:

- Every state write performed by an attempt owner is conditional on
  `sendAttemptToken` (terminal, retry, sent, checkpoint, quarantine).
- The fence is cleared only **after** the outcome write, and only for a retry
  that this execution still owns; terminal/uncertain outcomes keep it.
- The final `sent` transition is token-fenced inside the transaction; a lost
  lease throws `OutboxLeaseLostError`, rolls back and never resends.
- `terminateTenantEvent` is token-fenced when a token is held.
- The conservative uncertain policy is unchanged; no exactly-once claim is made.

Evidence: `backend/src/__tests__/postgres/outbox-fencing.postgres.test.ts`
(real PostgreSQL; forces lease expiry, worker B claims and pauses at the
provider, worker A resumes its late writes; final row must be B's `sent`).

## 2. TenantCapability (implemented and verified)

See `TENANT_CAPABILITIES.md` and `CAPABILITY_AUTHORIZATION.md`. Default deny,
closed catalog, global gate precedence, tenant independence, idempotency,
audit, Owner rejection and FK/CHECK invariants are covered by
`tenant-capabilities.postgres.test.ts` (12 tests).

## 3. Enforcement

- **TenantContext**: effective snapshot added to summaries and contexts.
- **HTTP**: tenant messaging routes require the corresponding capability in
  addition to RBAC.
- **Outbox worker**: parks (no-op) when `messaging_outbound` is disabled; owns
  no deletion, preserves ownership, revalidates on resume.
- **Media worker**: parks a claimed attachment back to `pending` when
  `messaging_media` is disabled.
- **Realtime**: subscriptions require `messaging_realtime`; missing resolver
  fails closed.
- **Inbound**: policy documented (see below); no new consumer was enabled.

## 4. Inbound policy (documented, not newly implemented)

- Valid HMAC, ownership and idempotency are preserved.
- When inbound is disabled, events must be persisted/quarantined, never silently
  dropped; provider retries remain safe due to idempotency.
- Enabling inbound never enables AI, campaigns or automations.
- The capability row exists in the catalog, but no ingestion gate was added in
  this checkpoint: inbound stays governed by its existing isolation. Marked P.

## 5. Realtime

- New subscriptions require the tenant capability.
- Existing documented 60 s revalidation window remains; not accepted
  commercially without a decision.
- `platform:admin` separation is unchanged.

## 6. Media download

- New tenant-scoped route redirects to a short-lived signed URL after full
  authorization.
- Chosen mechanism: signed URL (the storage client exposes no streaming read).
  Exposure window: signed URL lifetime (15 min default). Immediate revocation is
  **not** promised.
- Proxy would be preferred for per-request revocation; it requires a streaming
  storage API. Documented limitation.

## 7. Tests executed

| Suite | Result |
| --- | --- |
| Backend unit | 183 passed + 1 skipped; 1841 passed, 2 skipped (+3 vs baseline) |
| Backend PostgreSQL (disposable DBs) | all isolated suites green, including 2 new suites |
| Backend PostgreSQL (shared local DB) | 7 suites fail: local dev DB is 4 migrations behind (68–71 unapplied). Re-run on a freshly migrated disposable DB: all pass. Not a regression. |
| Frontend vitest | 109 files, 662 tests passed (+10) |
| Typecheck backend + tests | clean |
| Build backend | passed |
| Lint backend | 0 errors, 3 pre-existing warnings |
| Frontend lint (new files) | clean |
| Frontend typecheck | 1 pre-existing error in `RegisterForm.tsx` (untouched) |
| Frontend structure test | pre-existing failure (`register` vs `registro`) |

No migration was applied to the real/dev database.

## 8. Blockers

1. **Independent security review**: no independent reviewer available. Not
   represented as approved.
2. **Pub/Sub emulator**: not available in the environment; distributed fan-out,
   duplication, revocation and capability-disable tests were not executed.
3. **Dedicated media two-worker PostgreSQL suite**: not added.
4. **Legacy HTTP attachment matrix**: not added as a dedicated suite.
5. **Exhaustive legacy route audit**: partial.
6. **Inbound capability gate**: policy documented, enforcement not added.
7. **Full frontend workspace UI**: not built (Phase 2.9).
8. **Historical backfill**: intentionally not done; no verifiable ownership
   source.

## 9. Next steps (Phase 2.5 is not started)

Before any commercial enablement: close blockers 1–5, run the distributed
suites, complete the route matrix, add the media concurrency suite, and only then
revisit per-tenant pilot authorization. `TENANT_OUTBOUND_MESSAGING_ENABLED`
stays `false`.
