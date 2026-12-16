# Phase 2.8F.5.3.1 Acceptance (2026-12-15)

**Scope:** Node.js runtime modernization and Secret Manager SDK closure. Phase
2.8F.5.4 was **not** started. No AI provider, tenant, grant or external tool was
enabled.

**Repository:** `Andejecruher/nexo-comercial`, branch `develop` (no commit,
push, merge, reset, rebase or deployment).

**Last migration:** `00000000000106_document_ocr_budget_operation` (no new
migration, no schema change).

---

## 1. Inventory

| Item | Expected | Effective |
| --- | --- | --- |
| Prisma models | 111 | **111** |
| Prisma enums | 82 | **82** |
| Migration directories | 107 (last 106) | **107** (last 106) |
| `schema.prisma` | unchanged | **unchanged** |

## 2. Runtime decision

| Candidate | Result |
| --- | --- |
| Node.js 20 (current) | **EOL** per the official release page; incompatible with the SDK |
| Node.js 22.24.0 LTS | **REJECTED** - isolated OCR child aborts with WASM OOM under the 768 MiB cgroup; 2 suites / 3 tests fail |
| Node.js 24.24.0 LTS | **SELECTED** - OCR suites 23/23, all backend/frontend suites pass, SDK engines satisfied |

Docker pin: `node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4`
(Alpine 3.25). CI and `.nvmrc` pin `24.24.0`; both `package.json` declare
`engines.node >= 24.24.0`. Details: `NODE_RUNTIME_MODERNIZATION_REPORT.md`.

## 3. SDK

| Item | Value |
| --- | --- |
| Installed | `@google-cloud/secret-manager@8.1.0` (exact) |
| Engines | `>=22` - satisfied |
| Transitive pins | `google-gax 6.18.0`, `google-auth-library 11.4.0` (exact-version overrides for the pnpm release-age policy) |
| Contract tests with the real SDK | **5/5** on a local gRPC transport |
| GCP calls | **none** |

Details: `AI_SECRET_MANAGER_SDK_COMPATIBILITY_VERIFICATION.md`.

## 4. Regression under Node 24.24.0

All commands used the downloaded official `v24.24.0` binary, not the host Node.

| Check | Result |
| --- | --- |
| Prisma validate / generate | pass |
| Fresh migration | 107 migrations applied to a disposable PostgreSQL 16 database (`prisma migrate deploy`) |
| Backend typecheck | pass |
| Backend test typecheck | pass |
| Backend lint | pass (0 errors, 3 pre-existing warnings) |
| Backend build | pass |
| Backend unit suite | **242 suites passed, 2 skipped; 2568 passed, 3 skipped**, exit 0 (78 s) |
| PostgreSQL suite | **97/97 suites; 1153 passed, 1 skipped**, exit 0 (359 s) |
| Frontend suite | **111 files, 674 passed** |
| Frontend typecheck | pass |
| Frontend build | pass |
| SDK contract | **5/5** |
| GCP adapter unit (F.5.3) | 56/56 (included) |
| GCP adapter PostgreSQL | 6/6 (included) |
| CredentialResolver / lifecycle | pass (included) |
| External effect gateway, budgets, reconciliation, approvals | pass (included in the PostgreSQL suite) |
| PDF nativo, OCR, sandbox, extracción híbrida | pass (included in the document suites) |
| WhatsApp campaigns | pass (included) |
| Authorization invalidation | pass (included) |

PostgreSQL ran without a concurrent frontend suite, build, lint or typecheck.

Baseline delta: backend +5 tests (SDK contract); PostgreSQL and frontend
unchanged. No assertion was weakened.

## 5. Docker (built locally, not pushed)

| Item | Evidence |
| --- | --- |
| Backend image | `nexo-comercial-api:f531-node24` → `node --version` v24.24.0 |
| Frontend image | `nexo-frontend:f531-node24` → v24.24.0, HTTP 200 |
| API | `/health` ok; SIGTERM → clean shutdown, exit 0 |
| Worker | `worker.started` → `worker.stopped`, exit 0 |
| Disposable PostgreSQL | used for startup only; removed afterwards |

## 6. Verdicts

Legend: **APPROVED** · **APPROVED WITH EXPLICIT CONDITIONS** · **CHANGES
REQUIRED** · **BLOCKED BY INSUFFICIENT EVIDENCE**.

| # | Axis | Verdict |
| --- | --- | --- |
| A | Runtime compatibility | **APPROVED WITH EXPLICIT CONDITIONS** for Node 24.24.0; **CHANGES REQUIRED** for Node 22 (OCR WASM OOM) and Node 20 (EOL) |
| B | Node.js modernization | **APPROVED WITH EXPLICIT CONDITIONS** - pinned tag + digest, CI and `.nvmrc` aligned; the Node 22 → 24 decision is documented, not silent |
| C | Existing dependency compatibility | **APPROVED WITH EXPLICIT CONDITIONS** - full suites pass; no preventive upgrades; the two scoped pins must be revisited |
| D | Docker build and run | **APPROVED WITH EXPLICIT CONDITIONS** - local images only; API/worker/frontend verified with synthetic config |
| E | Official SDK installation | **APPROVED WITH EXPLICIT CONDITIONS** - 8.1.0 exact; release-age overrides documented; OSV empty is not proof |
| F | Effective SDK integration | **APPROVED WITH EXPLICIT CONDITIONS** - real SDK on a local transport; no GCP connectivity or IAM claimed |
| G | Security and revocation | **APPROVED WITH EXPLICIT CONDITIONS** - retry disabled, deadline honored, CRC verified, revocation revalidated after await; `RB-INV` stays open |
| H | Document runtime preservation | **APPROVED WITH EXPLICIT CONDITIONS** - runtime unchanged and passing on Node 24; Tier 2 production isolation still pending |
| I | Integral regression | **APPROVED WITH EXPLICIT CONDITIONS** - see §4; `RB-INV` is not closed by a green run |
| J | Technical closure of F.5.3 | **APPROVED WITH EXPLICIT CONDITIONS** - the SDK dependency is closed; IAM/ADC remain unverified |
| K | Readiness for F.5.4 | **APPROVED WITH EXPLICIT CONDITIONS** - provider, data policy, output schema and budget wiring remain open |
| L | Commercial authorization | **BLOCKED** - no tenant, grant, provider or commercial operation; `RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET`, `D-REC` remain open |

## 7. Explicit conditions

1. Node 24.24.0 (or a later reviewed LTS) is the minimum; Node 20 and Node 22
   are not approved for this repository.
2. The image digest must be re-verified when the pin is updated.
3. The SDK overrides are a temporary pin tied to the release-age policy.
4. Real ADC/IAM behavior needs an authorized isolated project; `RB-IDENTITY`
   stays open.
5. No provider is enabled; F.5.4 needs its own approvals.

## 8. Non-claims

- No GCP connectivity, IAM, quota or ADC flow was verified.
- No real secret was read; all values are synthetic.
- No cloud image was published or deployed.
- No commercial authorization and no provider enablement.
- No forensic erasure of JavaScript memory is claimed.
