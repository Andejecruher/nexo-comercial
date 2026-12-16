# Phase 2.8F.5.3 Acceptance (2026-12-15)

**Scope:** GCP Secret Manager adapter, closed reference/version format,
ownership and revocation revalidation, external-effect compatibility, identity
and IAM design. Phase 2.8F.5.4 was **not** started. No AI provider was enabled.

**Repository:** `Andejecruher/nexo-comercial`, branch `develop` (no commit,
push, merge, reset, rebase or deployment).

**Last migration:** `00000000000106_document_ocr_budget_operation` (no new
migration).

---

## 1. Baseline (measured in this working tree)

| Item | Expected | Effective |
| --- | --- | --- |
| Prisma models | 111 | **111** |
| Prisma enums | 82 | **82** |
| Migration directories | 107 (last 106) | **107** (last 106) |
| Backend unit tests | 2507 passed | **2563 passed, 3 skipped** (+56) |
| PostgreSQL tests | 1147 passed, 1 skipped | **1153 passed, 1 skipped** (+6) |
| Frontend tests | 674 passed | **674 passed** |

The existing uncommitted 2.8E/2.8F change set was preserved; nothing was
reverted, stashed or committed.

## 2. Dependencies

| Item | Decision |
| --- | --- |
| `@google-cloud/secret-manager@8.1.0` | Exists (Apache-2.0, integrity recorded) but declares **Node `>=22`**; the production image is `node:20-alpine`. **Not installed.** |
| Exact alternative | `@google-cloud/secret-manager@6.3.0` (Node `>=18`, `google-gax ^5.0.0`) requires explicit owner authorization. |
| Substitution | **None made.** The adapter works with either SDK version behind the injected boundary. |
| Other dependencies | None added. `package.json` and the lockfile are unchanged for the SDK. |

## 3. Validation gate (before implementing)

| # | Check | Evidence |
| --- | --- | --- |
| 1 | Git state and inventory | `develop`, dirty tree preserved, 111/82/107 |
| 2 | Gates default-off | `GCP_SECRET_MANAGER_ENABLED=false`; document gates unchanged |
| 3 | CredentialResolver tests | 3 suites / 20 tests pass (pre-change) |
| 4 | Ownership and lifecycle | `provider-credentials.postgres.test.ts` 9/9 |
| 5 | Revocation while the store resolves | existing PostgreSQL rotation/revocation scenarios |
| 6 | No private fallback | resolver has no `process.env` path; productive registry has no fake |
| 7 | External-effect authorization | included in the full PostgreSQL suite |
| 8 | Parser/OCR receive no credentials | sandbox contract: bytes only; identity inventory grants none |
| 9 | Documental regressions | full PostgreSQL suite |
| 10 | No private consumer obtains secrets outside the boundary | only the registry references the adapter; no productive consumer is wired |

Existing code is distinguished from enabled behavior: the resolver and adapter
exist, but no gate, tenant, provider or identity is enabled.

## 4. Regression (fresh runs)

| Suite | Result |
| --- | --- |
| Prisma validate / generate | pass (schema unchanged) |
| Migration fresh | applied by the disposable PostgreSQL harness (107 migrations) |
| Migration upgrade | existing upgrade suites passed in the full PostgreSQL run; no new migration |
| Backend typecheck | pass |
| Backend test typecheck | pass |
| Backend lint | pass (0 errors, 3 pre-existing warnings) |
| Backend build | pass |
| Backend unit suite | **241 suites passed, 2 skipped; 2563 passed, 3 skipped**, exit 0 (344 s) |
| PostgreSQL suite | **97/97 suites; 1153 passed, 1 skipped**, exit 0 (1047 s) |
| Frontend suite | **111 files, 674 passed** |
| Frontend typecheck | pass |
| Frontend build | pass |
| Credential unit suites | **76/76** (F.1 20 + GCP adapter 56) |
| GCP adapter PostgreSQL | **6/6** |
| Provider credentials PostgreSQL | **9/9** |

PostgreSQL ran without a concurrent frontend suite, build, lint or typecheck.

## 5. Verdicts

Legend: **APPROVED** · **APPROVED WITH EXPLICIT CONDITIONS** · **CHANGES
REQUIRED** · **BLOCKED BY INSUFFICIENT EVIDENCE**.

| # | Axis | Verdict |
| --- | --- | --- |
| A | Dependency and compatibility | **CHANGES REQUIRED** — 8.1.0 declares Node `>=22` and does not match `node:20-alpine`; the exact alternative 6.3.0 is documented and awaits owner authorization. Nothing was installed. |
| B | GCP Secret Manager adapter | **APPROVED WITH EXPLICIT CONDITIONS** — real contract implemented through the official-SDK boundary with an injected client; no cloud connectivity was verified because the SDK is not installed. |
| C | Integrity, references and versioning | **APPROVED** — closed grammar, server-built resource name, exact numeric version, CRC32C, UTF-8 and size bounds, no `latest`. |
| D | CredentialResolver and authorization | **APPROVED WITH EXPLICIT CONDITIONS** — persisted owner tuple drives lookup, operation binding is passed to the store, cross-tenant/line denials are tested; principal membership is not re-read after the await and no productive consumer exists. |
| E | Revocation and recovery | **APPROVED WITH EXPLICIT CONDITIONS** — version and owner are revalidated after the store await and revocation during resolution is tested with real PostgreSQL; no atomicity between PostgreSQL and GCP is claimed and no retrospective revocation is possible. |
| F | Identities and IAM | **BLOCKED BY INSUFFICIENT EVIDENCE** — only a design and candidate runbook exist. `RB-IDENTITY` stays open. |
| G | Adversarial security and privacy | **APPROVED WITH EXPLICIT CONDITIONS** — 28-case matrix; IAM negatives, production logging and a deployed sandbox identity remain partial/pending. |
| H | Gateway integration | **APPROVED WITH EXPLICIT CONDITIONS** — the F.3 order is preserved and a secret cannot bypass budget, permission or approval; no real external operation is enabled and no provider was called. |
| I | Integral regression | **APPROVED WITH EXPLICIT CONDITIONS** — see §4; `RB-INV` is not closed by one green run. |
| J | Readiness for F.5.4 | **APPROVED WITH EXPLICIT CONDITIONS** — handoff in §7; provider selection, data-transfer policy and the SDK decision remain pending. |
| K | Commercial authorization | **BLOCKED** — no tenant, grant, provider or commercial operation is enabled; `RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET` and `D-REC` remain open. |

## 6. Explicit conditions

1. Resolve the SDK version: authorize `6.3.0` or upgrade the production runtime
   to Node 22+ and re-validate `8.1.0`.
2. No real project, secret or IAM until the owner approves the runbook.
3. Production logging must be wired to the typed audit event, never to raw SDK
   responses.
4. A deployed per-workload identity and negative IAM tests are required before
   `RB-IDENTITY` can close.
5. `CredentialResolver` still has no verified productive consumer.
6. `RB-INV` remains open despite green suites.

## 7. Handoff to F.5.4

A future authorized AI provider must integrate in this order:

```
closed operation catalogue
  → commercial authority (principal, owner, permission)
  → durable intent / external effect
  → ResourceBudgetPolicy + UsageReservation (when applicable)
  → CredentialResolver (persisted owner, exact version, gate)
  → GcpSecretManagerStore (exact version, integrity)
  → final barrier, fence, authorized adapter
  → structured output validation
  → secure transport (no model-selected endpoint/header)
  → settlement / UsageLedgerEvent
  → uncertain → reconciliation (no automatic retry)
```

Open decisions: which provider; its data-transfer policy; its closed output
schema; token metering; the SDK version; whether the external operation is
budgeted; the production runtime tier. No provider is selected or called here.

## 8. Non-claims

- No GCP connectivity, IAM behavior or ADC flow was verified.
- No real secret was read; all values are synthetic sentinels.
- No production isolation is approved by local tests.
- No OCR accuracy, provider accuracy or commercial readiness is claimed.
- No forensic erasure of JavaScript memory is claimed.

## 9. Addendum - Phase 2.8F.5.3.1 (2026-12-15)

Verdict **A (dependency and compatibility)** is superseded by
`AI_PHASE_2.8F.5.3.1_ACCEPTANCE.md`:

- Node 20 is EOL. Node 22.24.0 was evaluated and rejected (OCR sandbox WASM OOM
  at the 768 MiB limit). **Node.js 24.24.0 LTS** is pinned by tag and digest.
- `@google-cloud/secret-manager@8.1.0` is now installed exactly; the real SDK
  contract was verified against a local gRPC server (5 tests).
- IAM/identity and commercial authorization remain unchanged and blocked.
