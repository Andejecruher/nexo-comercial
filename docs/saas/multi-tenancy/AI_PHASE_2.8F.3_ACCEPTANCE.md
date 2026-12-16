# AI Phase 2.8F.3 Acceptance

**Scope:** external operation authorization boundary, closed provider
catalogue, durable external-effect identity and binding, credential
resolution/revalidation, budget hold/settlement integration, controlled HTTPS
transport and SSRF boundary, idempotency, fencing and uncertain-result
containment.

**Not in scope / not started:** Phase 2.8F.4 reconciliation and human approval;
real providers/adapters; external tools; parser/OCR engines; productive Secret
Manager/IAM; billing, prices or commercial authorization. `external_tool`
remains blocked and every production operation is catalogued `blocked`.

---

## 1. Baseline and artifacts

| Item | Before F.3 | After F.3 |
| --- | --- | --- |
| Prisma models | 103 | 107 |
| Prisma enums | 75 | 78 |
| Migration directories | 104 (last 103) | 105 (last 104) |
| Tenant capability enum | closed without `external_tools` | `external_tools` added, default false |
| External permission | absent | `tenant.tools.external.execute`, zero grants |
| Production operations enabled | 0 | 0 (all 11 blocked) |

Migration `00000000000104_external_effect_authorization_and_binding` is
additive only and was verified both fresh and as a 103 → 104 upgrade with
existing tenant/outbox rows preserved on disposable PostgreSQL databases. No
previous migration was modified, no shared database was migrated, no reset/push
or backfill was run, and no real secret was read.

Implemented artifacts:

- `backend/prisma/migrations/00000000000104_external_effect_authorization_and_binding/`
- `backend/prisma/schema.prisma` — `ProviderOperationCatalog`,
  `ExternalEffectBinding`, `ExternalEffectBudgetBinding`,
  `ExternalEffectEvidence`; `ExternalEffectKind`, `ExternalEffectStatus`,
  `ExternalEffectEvidenceKind`; `external_tools` capability and relations.
- `backend/src/services/external/`:
  `address.policy.ts`, `destination.resolver.ts`,
  `external-operation.catalog.ts`, `external-transport.policy.ts`,
  `external-output.guard.ts`, `controlled-https.transport.ts`,
  `external-effect.contracts.ts`, `external-effect-binding.repository.ts`,
  `external-effect.gateway.ts`, `index.ts`.
- `backend/src/utils/http-safety.ts` refactored to share `address.policy.ts`.
- `backend/src/config/env.config.ts` — `EXTERNAL_EFFECTS_ENABLED` default false.
- `backend/src/services/tenants/tenant-capability.catalog.ts` and
  `.service.ts` — `external_tools` default false with global gate mapped to the
  env flag.
- Tests:
  `backend/src/__tests__/unit/external/external-effect-boundary.test.ts`,
  `backend/src/__tests__/unit/external/controlled-https.transport.test.ts`,
  `backend/src/__tests__/postgres/external-effect-boundary.postgres.test.ts`,
  `backend/src/__tests__/postgres/external-effect-migration-upgrade.postgres.test.ts`.

No HTTP route, controller, OpenAPI document or production worker was changed
to call the gateway. No real external network call, provider, message, IAM
grant, dependency install or secret access occurred.

## 2. Mandatory 42-case mapping

Evidence levels: **DIRECT** (executed against real code with real PostgreSQL or
a real local TLS socket/fake transport as named), **PARTIAL** (bounded sample
or adjacent guarantee), **PENDING** (not executed).

| # | Required case | Evidence | Level |
| --- | --- | --- | --- |
| 1 | Global gate default-off denies execution | env default false; unit gateway `gate_disabled`; PostgreSQL default gateway test | DIRECT |
| 2 | `external_tools` capability default-false and ineffective when gate off | unit catalog/service; PostgreSQL explicit enabled row still denied while global gate off | DIRECT |
| 3 | Closed catalogue has every production operation blocked with no destination/schema | production catalogue unit; migration seeds 11 blocked rows in fresh/upgrade PostgreSQL | DIRECT |
| 4 | Unknown operation rejected before side effects | unit unknown operation `operation_unknown`; production test blocked | DIRECT |
| 5 | Catalogue cannot be mutated at runtime | PostgreSQL `INSERT`/`UPDATE`/`DELETE` trigger rejections | DIRECT |
| 6 | New permission exists only as catalogue row with zero grants | PostgreSQL permission assertion, zero role and tenant-role permission rows | DIRECT |
| 7 | `external_tool` remains blocked; no production caller/route enabled | all blocked rows and no wiring/route; code inspection + tests | DIRECT (bounded) |
| 8 | Human-approval operation cannot be enabled in F.3 | catalogue rejects enabled definition with `requiresHumanApproval`; production rows blocked | DIRECT |
| 9 | Input validation requires tenant/effect/principal/correlation/owner/attempt ordinal | unit validation test; gateway and PostgreSQL cross-tenant tests | DIRECT |
| 10 | Hostile payload fields (URL/header/authority) rejected before credential, budget, DNS | unit hostile payload test; PostgreSQL pre-hold/binding count assertions | DIRECT |
| 11 | Payload depth/node/size bounds enforced | request policy unit tests | DIRECT |
| 12 | Header allowlist and CR/LF/control injection rejection | request policy unit tests; transport policy assertions | DIRECT |
| 13 | Destination URL requires HTTPS, default port, no embedded credentials | address/destination unit tests | DIRECT |
| 14 | Blocked internal hostnames/suffixes and private/reserved IPv4/IPv6 classes refused | address policy shared classification unit tests | DIRECT |
| 15 | Resolution with ANY private address refused before hold/binding | resolver unit tests; gateway unit; PostgreSQL `169.254.169.254` refusal with zero holds/bindings | DIRECT |
| 16 | DNS resolved once and pinned address used without re-lookup/rebinding | resolver pin test; gateway DNS-once assertion; local TLS pinned lookup test | DIRECT |
| 17 | HTTP redirect refused, never followed | local TLS redirect test; gateway transport redirect refusal containment | DIRECT |
| 18 | Compressed provider response refused without decompression | local TLS compressed response test; gateway unit containment | DIRECT |
| 19 | Non-JSON success response refused | local TLS content-type test; gateway output guard tests | DIRECT |
| 20 | Oversized response aborted at byte bound | local TLS streaming/declared bound test | DIRECT |
| 21 | Timeout aborts and becomes uncertain with retained hold | local TLS timeout test; gateway timeout classification; PostgreSQL uncertain hold | DIRECT |
| 22 | TLS certificate hostname mismatch fails closed | local TLS certificate mismatch test | DIRECT |
| 23 | Malformed, non-object or schema-violating provider output becomes uncertain | unit invalid JSON/schema/array tests; output guard unknown-key/type tests | DIRECT |
| 24 | Authority fields stripped recursively before closed schema validation | output guard tests; gateway/PostgreSQL stripped result assertions | DIRECT |
| 25 | Missing/inactive credential fails closed before hold or call | unit credential failure; real resolver tests with synthetic fake store | DIRECT |
| 26 | Credential owner/provider/purpose scope enforced in PostgreSQL | binding credential scope trigger tests (foreign tenant, wrong provider) + real resolver exact-owner tests | DIRECT |
| 27 | Credential revoked between intent and send stops call and releases hold | unit exact-version revalidation; PostgreSQL live revocation test with zero transport calls and released holds | DIRECT |
| 28 | Authorization denied initially or revoked before call | unit authorize-before-budget and revalidation tests | DIRECT |
| 29 | Cross-tenant effect binding denied; unused hold released | PostgreSQL binding owner trigger and real gateway cross-tenant release test | DIRECT |
| 30 | Budget refusal denies before binding and provider call | unit budget denial test; no transport request | DIRECT |
| 31 | Budget hold committed and linked before transport; confirmed settles once | unit timeline/status/settle assertions; PostgreSQL send-time binding `in_flight`, holds `reserved`, post-send `settled`, consumed/ledger deltas | DIRECT |
| 32 | Database triggers enforce hold before dispatch, exact hold match, immutable identity/snapshot, transport evidence, terminal lifecycle, append-only evidence | PostgreSQL trigger suite covering all these rejections | DIRECT |
| 33 | Confirmed 2xx settles with `confirmedQuantity` and records transport evidence/hash | gateway settle call assertions; PostgreSQL period/reservation/evidence assertions | DIRECT |
| 34 | Definitive 4xx fails and releases hold with `not_invoked` evidence | unit 4xx test; budgets fake settlement assertions | DIRECT |
| 35 | 408/429/5xx and malformed 2xx contained as uncertain | unit param tests 500/502/408/429, invalid JSON/schema/array; PostgreSQL timeout path | DIRECT |
| 36 | Uncertain is terminal, retains hold, records `contained` evidence, never auto-retries/releases | unit replay uncertain test; PostgreSQL uncertain replay, zero new sends/settlements, both reservations `uncertain` | DIRECT |
| 37 | Confirmed replay returns stored outcome without call, hold or settlement | unit confirmed replay with second gateway and count assertions; PostgreSQL replay assertions | DIRECT |
| 38 | Same identity with different payload/evidence is incompatible replay | unit incompatible replay test; budget reserve incompatible evidence path; PostgreSQL replay different payload | DIRECT |
| 39 | Concurrent attempt while in-flight is rejected | unit in-flight conflict (forced durable row); PostgreSQL concurrent interleaved execute | DIRECT |
| 40 | Stale attempt token cannot complete/settle a newer outcome | unit stale fence `fencing_rejected` with no settlement; PostgreSQL stale `completeInFlight` `applied:false` leaving row in flight | DIRECT |
| 41 | Fresh deploy and 103 → 104 upgrade preserve data and leave gates/capabilities/grants off | disposable PostgreSQL fresh and upgrade suites; existing tenant/outbox preserved, 11 blocked catalogue, zero permission grants, no tenant capability row | DIRECT |
| 42 | Secret sentinel never appears in result, intent snapshot, evidence, audit or catalogued payload | unit + PostgreSQL sentinel assertions across result/snapshot/evidence | DIRECT |

## 3. Regression record

| Command / suite | Result |
| --- | --- |
| `prisma validate` / `prisma generate` | valid / generated |
| `tsc --noEmit -p tsconfig.json` | pass |
| `tsc --noEmit -p tsconfig.test.json` | pass |
| External unit suites (`external-effect-boundary.test.ts`, `controlled-https.transport.test.ts`) | 2 suites, 91 tests passed |
| External PostgreSQL suites (boundary + migration upgrade) | 2 suites, 14 tests passed |
| Full backend unit suite (`npm test`) | 233 passed, 2 skipped suites (235 total); 2397 passed, 3 skipped tests (2400 total) |
| Full backend PostgreSQL suite (`npm run test:postgres`) | 93 suites passed, 93 total; 1108 passed, 1 skipped, 1109 total; 0 failed (355 s) |
| Backend `npm run lint` | 0 errors, 3 pre-existing warnings in `department.repository.ts` |
| Backend `npm run build` | pass |
| CodeGraph sync (`codegraph sync -q .`) | exit 0; 1448 files / 27,278 nodes indexed |

The focused external tests were re-run after the budget-port `confirmedQuantity`
adjustment, test-fixture type fixes and final lint cleanup (2 unit suites /
91 tests and 2 PostgreSQL suites / 14 tests green on the final tree). The full
PostgreSQL suite was run alone with no overlapping frontend/typecheck/lint
contention; the only later source edit was a lint-only `async` removal on the
default deny port plus comments, re-covered by the focused tests above. No test
assertion was weakened.

## 4. Delivered documentation

- `AI_EXTERNAL_OPERATION_CATALOG.md`
- `AI_EXTERNAL_EFFECT_AUTHORIZATION_AND_BINDING.md`
- `AI_EXTERNAL_EFFECT_BUDGET_INTEGRATION.md`
- `AI_SECURE_TRANSPORT_AND_SSRF_BOUNDARY.md`
- `AI_EXTERNAL_EFFECT_FENCING_AND_RECOVERY.md`
- `AI_PHASE_2.8F.3_ACCEPTANCE.md` (this file)
- updates: `ADR-009-provider-credentials-budgets-and-external-effects-boundary.md`,
  `AI_EXTERNAL_TOOL_EXECUTION_BOUNDARY_DESIGN.md`,
  `AI_EXTERNAL_EFFECT_IDEMPOTENCY_AND_RECONCILIATION_DESIGN.md`,
  `AI_EXTERNAL_PROVIDER_SECURITY_MATRIX.md`, `AI_SECURITY_MATRIX.md`,
  `SECURITY_MATRIX.md`, `THREAT_MODEL.md`,
  `AI_PHASE_2.8F_IMPLEMENTATION_PLAN.md`,
  `odd/tasks/multi-tenancy-phase-2.md`, `odd/acceptance-report.md`.

## 5. Verdicts A–K

**A. Validation gate and baseline — APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: the full PostgreSQL run and CodeGraph sync are recorded in §3;
all tests used disposable databases, synthetic secrets and local fakes; no
shared database or real secret was touched. The migration is additive and
fresh/upgrade verified.

**B. Closed catalogue and default-off posture — APPROVED WITH EXPLICIT
CONDITIONS.** Conditions: every production operation remains blocked; enabling
any operation requires both a code change and a migration because the physical
catalogue is immutable; no tenant self-service catalogue or HTTP API exists;
`external_tool` remains blocked and no provider is authorized.

**C. Authorization and credential boundary — APPROVED WITH EXPLICIT
CONDITIONS.** Conditions: authorization is an explicit port owned by callers;
no production caller is wired; real per-workload IAM and productive Secret
Manager remain unavailable (`RB-IDENTITY`); revocation is revalidated before
send but cannot revoke a request a provider already accepted.

**D. Durable effect binding and evidence integrity — APPROVED WITH EXPLICIT
CONDITIONS.** Conditions: bindings reference existing aggregates logically
with tenant ownership triggers rather than altering prior tables; no workflow,
outbox, AI or quotation engine calls the gateway yet; evidence stores metadata
only. Crash recovery across separate reservation/binding/settlement
transactions is not implemented.

**E. Budget integration and settlement — APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: reservation precedes dispatch and links are physically checked;
confirmed settlement uses the catalogued held quantity, not a provider-measured
token/cost meter (`provider_reported` is the response-path evidence label, not
a metered usage value); `uncertain` retains the hold; no tenant policy/grant
exists; a crash between binding completion and settlement can leave a terminal
binding with an active hold and no auto-repair job exists.

**F. Secure transport and SSRF boundary — APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: application-layer controls are directly tested against a local TLS
server and address policy fakes, with no real host contacted; network-level
egress deny-by-default, proxy/sandbox isolation and production provider
approval remain pending; only `https_json` is executable; `managed_sdk`,
`smtp_client` and `browser_session` have no transport.

**G. Idempotency, replay and conflict semantics — APPROVED WITH EXPLICIT
CONDITIONS.** Conditions: guarantees are at-most-one durable intent and honest
replay classification, not exactly-once provider delivery; provider-side
idempotency semantics for `provider_key` are declared, not proven against a
real provider; confirmed replay returns the stored status without re-emitting
stored output; `provider_status_query` has no query adapter yet.

**H. Fencing, uncertain containment and recovery — APPROVED WITH EXPLICIT
CONDITIONS.** Conditions: attempt-token conditional updates and terminal
triggers are directly tested, but no process-kill crash-injection test exists;
`uncertain` is terminal and contained in F.3; reconciliation and human
approval are **not implemented** and remain Phase 2.8F.4 (`D-REC` open).

**I. Adversarial security, privacy and regression — APPROVED WITH EXPLICIT
CONDITIONS.** Conditions: direct evidence exists for authority injection,
SSRF/rebinding, redirect/compression/oversize/timeout/TLS, cross-tenant access,
budget/fencing/evidence invariant and sentinel redaction; independent security
review (`D-REVIEW`) is absent and log-redaction evidence is bounded to the
tested boundary paths; prior functionality regression passed in the recorded
runs.

**J. Readiness for Phase 2.8F.4 — APPROVED WITH EXPLICIT CONDITIONS.**
Conditions: Phase 2.8F.4 must add explicit evidence-based reconciliation and
single-use human approval with dedicated permissions/capabilities, respecting
existing effect identity/hash and terminal fence rules; it must not introduce
automatic retry/compensation, budget release without evidence, or approval for
a changed payload; unresolved crash/settlement gaps should be addressed or
kept explicitly blocked.

**K. Commercial authorization — BLOCKED BY INSUFFICIENT EVIDENCE.** No real
provider is approved; no contract, SLA, capacity, pricing, data-processing
approval, productive IAM/Secret Manager or legal retention decision (`D-RET`)
exists. Synthetic and fake outputs are not commercial evidence.

## 6. Open blockers / conditions

`RB-IDENTITY`, `D-REVIEW`, `D-RET`, `D-REC`, external egress network policy,
productive Secret Manager, real provider approval, crash-injection recovery,
automatic stale-hold repair, provider usage metering, production caller wiring,
parser/OCR approval and real multicotizador remain open or blocked. Phase
2.8F.4 was not started and no commit/push/deploy was performed.

## 7. Non-claims

- No real external tool, provider, message, document parser/OCR, browser or
  multicotizador call was made or enabled.
- No exactly-once external delivery, provider-side hard quota, reliable
  reconciliation or crash recovery is claimed.
- No capability, permission grant, tenant policy, credential, IAM identity or
  commercial authorization was enabled.

---

## Phase 2.8F.4 status (2026-12-15)

Follow-up: 2.8F.4 adds reconciliation and human approval on top of this boundary (migration 105). The F.3 facts stated here (all operations blocked, zero grants) still hold; `requiresHumanApproval` is now enforced by the gateway instead of forbidden by the catalogue.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.
