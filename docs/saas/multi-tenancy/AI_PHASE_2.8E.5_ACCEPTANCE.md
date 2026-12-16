# Phase 2.8E.5 Acceptance - Durable Quotation Case and Workflow Integration

## Scope

Implemented: a durable commercial quotation aggregate, verified document
references, deterministic readiness, structured missing information, quotation
domain operations inside the existing workflow engine, `WorkflowWait` resume, a
provider-neutral adapter port and a deterministic fake multicotizador with
idempotent, fenced, recoverable processing.

Not started: Phase 2.8E.6. Not integrated: any real multicotizador, insurer API,
browser, credential, productive OCR/PDF parser/AI provider, WhatsApp send,
extended wait, universal reconciliation, definitive legal retention or billing.

## Regression evidence

Environment: local disposable PostgreSQL, synthetic fixtures, fake providers.

| Check | Command | Result |
| --- | --- | --- |
| Prisma validate | `npx prisma validate` | PASS |
| Prisma generate | `npx prisma generate` | PASS |
| Fresh migration set (102 migrations) | `prisma migrate deploy` on a new database | PASS |
| Upgrade 100 -> 101 | deploy on a database already at 100 | PASS |
| Backend typecheck | `npx tsc --noEmit` | PASS |
| Backend test typecheck | `npx tsc --noEmit -p tsconfig.test.json` | PASS |
| Backend lint (changed files) | `npx eslint ...` | PASS |
| Backend unit suite | `NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand` | 2275 passed, 3 skipped, 0 failed (2278) |
| PostgreSQL suite | `NODE_OPTIONS=--experimental-vm-modules npx jest --config=jest.postgres.config.js --runInBand` | 1051 passed, 1 skipped, 0 failed (88 suites, 1052) |
| Backend build | `npm run build` | PASS |
| Frontend suite | `npm test` in `frontend` | 674 passed, 0 failed (111 files) |
| Frontend typecheck | `npm run typecheck` | PASS |
| Frontend build | `npm run build` | PASS |

The pre-existing baseline was backend 2246 passed / 3 skipped, PostgreSQL 1029
effective passed / 1 skipped, frontend 674 passed. RB-INV remains open: p95
authorization-invalidation latency under load was 6977 ms against a 5000 ms
threshold; an isolated rerun measured 1477 ms. This phase does not change that
component and does not claim it fixed.

## Required-test evidence map

| # | Guarantee | Evidence | Level |
| --- | --- | --- | --- |
| 1 | Authorized admission | quotation-cases: "creates an owned case"; HTTP chain test | DIRECT |
| 2 | Default-off | quotation-cases: "is default-off and requires the tenant capability" | DIRECT |
| 3 | Foreign case | "hides it from another tenant" | DIRECT |
| 4 | Foreign document | "links only an owned, succeeded extraction" + composite FK | DIRECT |
| 5 | Foreign extraction | same test, `EXTRACTION_NOT_FOUND` | DIRECT |
| 6 | Incompatible schema | service check + trigger; acceptance DB guard | DIRECT |
| 7 | Invalid evidence | field-not-linked trigger test | DIRECT |
| 8 | Missing field | readiness unit + missing-information | DIRECT |
| 9 | Ambiguous field | readiness unit | DIRECT |
| 10 | Contradiction | consolidation + readiness units | DIRECT |
| 11 | Human confirmation | quotation-cases `completeCase`; extraction confirmation suite | DIRECT |
| 12 | Private use not confirmed | readiness unit | DIRECT |
| 13 | Invoice value required | readiness unit (age and configuration) | DIRECT |
| 14 | Adaptations not declared | readiness unit | DIRECT |
| 15 | Deterministic readiness | readiness unit + case transition test | DIRECT |
| 16 | WorkflowWait | quotation-workflow: wait is `waiting`, one event consumed | DIRECT |
| 17 | Manual resume | quotation-workflow: `recordEvent` + resume | DIRECT |
| 18 | Authenticated inbound resume | existing Phase 2.8E.1/2.8E.2 suites; not re-run in this new graph | PARTIAL |
| 19 | Handover | effect runtime control check; existing handover suites | PARTIAL |
| 20 | Deadline | engine deadline preserved; no extension introduced | PARTIAL |
| 21 | Case preserved after expiry | design + terminal request status; no dedicated expiry scenario | PARTIAL |
| 22 | New authorized admission | documented policy; no scheduler implemented | PARTIAL |
| 23 | Successful fake quotation | "reuses one logical request and one result" | DIRECT |
| 24 | Explicitly simulated | fake adapter unit + result DTO | DIRECT |
| 25 | Compatible replay | service replay + adapter replay units | DIRECT |
| 26 | Incompatible replay | adapter unit + request identity guard | DIRECT |
| 27 | Concurrent claim | "lets only one of two workers claim" | DIRECT |
| 28 | Crash | fencing/recovery design; no process-kill scenario in the new suite | PARTIAL |
| 29 | Fencing | "fences a stale attempt token" | DIRECT |
| 30 | Revocation | permission context test; workflow runtime recheck | PARTIAL |
| 31 | Cancellation | "cancels a case and never reopens it" | DIRECT |
| 32 | Uncertain | "never resends an uncertain request" + timeout | DIRECT |
| 33 | Private DTOs | unit DTO shape; HTTP extraction privacy test | DIRECT |
| 34 | Prompt injection | existing 2.8E.4 hostile-provider suite + readiness purity | DIRECT |
| 35 | No autonomous execution | no trigger exists; workflow requires explicit admission | DIRECT |
| 36 | Fresh and upgrade | both migration paths executed | DIRECT |

`PARTIAL` means the guarantee is designed and covered by adjacent suites but a
dedicated new scenario was not built in this phase. None is claimed as direct
new evidence.

## Verdicts

### A. Durable commercial aggregate and ownership

**APPROVED.** Six aggregate tables, composite tenant FKs, versioned state and
append-only events. Cross-tenant inserts are rejected by PostgreSQL.

### B. Validation, readiness and human confirmation

**APPROVED.** Readiness is a pure server function; ambiguity, contradiction,
missing booleans, conditional invoice value, catalogue ambiguity and authority
are covered. Concurrent extraction confirmation is serialized by a conditional
update.

### C. Document integration and workflow

**APPROVED.** Extraction references are revalidated against tenant, attachment,
document chain and pinned schema. The workflow reads the case, waits, resumes
once and updates a permitted field.

### D. WorkflowWait and commercial continuity

**APPROVED WITH EXPLICIT CONDITIONS.** The existing wait is reused with
principal, correlation, single consumption and deadline preservation. A future
new-execution policy is documented but no autonomous continuation exists.

### E. Fake adapter and idempotency

**APPROVED.** The port is provider-neutral. The fake covers success, invalid
data, commercial rejection, timeout, recoverable failure and uncertain, with
explicit simulated labels and compatible/incompatible replay.

### F. Recovery, fencing and uncertain

**APPROVED.** Claim, lease, attempt token, fenced settlement and recovery reuse
the established pattern. Uncertain is terminal, keeps identity and enables no
later effect.

### G. Adversarial security and regression

**APPROVED WITH EXPLICIT CONDITIONS.** Cross-tenant, hostile-output, replay and
uncertain vectors are covered; RB-INV remains open and real providers remain
blocked. The PostgreSQL/frontend suite results are recorded above.

### H. Preparation for Phase 2.8E.6

**APPROVED WITH EXPLICIT CONDITIONS.** The adapter port and receipt model are
ready for a real integration, but no real multicotizador contract, endpoint or
credential exists.

### I. Commercial authorization

**BLOCKED BY INSUFFICIENT EVIDENCE** (corrected in Phase 2.8E.6; the technical
evidence above is unchanged). All gates are default-off, no permission or
capability was added or granted, and no real commercial quotation is available.
The Owner gains nothing automatically. No approved real provider, independent
security review, retention decision, service identity or production capacity
exists, so commercial authorization cannot be granted from this evidence.
