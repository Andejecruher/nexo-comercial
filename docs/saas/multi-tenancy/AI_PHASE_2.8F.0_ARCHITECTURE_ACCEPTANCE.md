# Phase 2.8F.0 Architecture Acceptance

**Date:** 2026-12-14 · **Branch:** `develop` · **Scope:** audit, architecture and
documentation only.

## 1. What this phase did

- Verified the effective inventory: 96 Prisma models, 64 enums, 102 migration
  directories, last migration `00000000000101_durable_quotation_cases`.
- Inspected the provider, adapter, credential, effect and fairness surfaces with
  CodeGraph and targeted source reads.
- Produced the designs and registers listed in §6.
- Updated the handoff, security matrices, rollout blockers, dependency
  register, rollout plan and ODD documents.

It did **not** change code, schema, migrations, permissions, capabilities or
gates, and did not commit, push or deploy.

## 2. Evidence levels

| Level | Meaning |
| --- | --- |
| DIRECT | Verified in source during this phase |
| HISTORICAL | Reported by a previous phase, not re-run here |
| DESIGN | Proposed contract, not implemented |
| POTENTIAL | A plausible weakness that was not proven |

No historical regression figure is presented as newly executed. No real
provider, credential or customer document was used.

## 3. Key findings

1. **No usage or budget ledger** (DIRECT). AI usage is normalized in memory and
   discarded; there is no reservation or consumption record.
2. **Quotation work is outside the fair cursor** (DIRECT): global FIFO claim
   with `SKIP LOCKED`, no `markServed`, no quotation work class. This is the
   effective evidence behind **E6-F04**.
3. **Provider credentials live in the line row** (DIRECT), decrypted into a
   process cache, encrypted with one application key, with no version,
   rotation record or read audit; legacy plaintext is silently accepted.
4. **Default-line fallback is possible** (POTENTIAL): `allowDefault` defaults
   to true and the default lookup is tenant-scoped only when a tenant is
   supplied. Cross-tenant reach was not proven.
5. **SSRF protection is literal-URL only** (DIRECT, documented in code): no DNS
   pinning, no egress policy, no connect-time address check.
6. **Uncertain has no reconciliation** (DIRECT): terminal state, no reconciler,
   permission or audit.
7. **External tools are closed but not fully proven**: empty credential
   catalogue, allowlisted headers, mandatory domain allowlist, manual
   redirects, bounded JSON response.

## 4. Verdicts

| # | Area | Verdict | Basis and conditions |
| --- | --- | --- | --- |
| **A** | Provider and secret audit | **APPROVED WITH EXPLICIT CONDITIONS** | Inventory and provider/secret map are grounded in source (DIRECT). Condition: the potential default-line fallback (F-04) needs a directed two-tenant test before it can be closed; no new regression was run. |
| **B** | Credential and identity architecture | **APPROVED AS DESIGN** | Resolver boundary, exact owner scope, versioned lifecycle and workload separation are coherent with existing tenant keys and invalidation. No backend is selected; `RB-IDENTITY` stays open. |
| **C** | Quotas, budgets and consumption | **APPROVED AS DESIGN** | Reserve/settle with single-statement CAS, append-only ledger, uncertain holds and projection rebuild. No price is invented; no billing. |
| **D** | Tool and external-effect boundary | **APPROVED AS DESIGN** | Closed declarative catalogue, model cannot choose endpoint/credential/header, intent before invocation, reuse of existing engines. `external_tool` stays blocked. |
| **E** | Idempotency and reconciliation | **APPROVED AS DESIGN** | No exactly-once claim; per-provider capabilities; same-identity evidence-based human reconciliation; no universal retry. `D-REC` stays open. |
| **F** | Parser, OCR and real adapters | **BLOCKED BY INSUFFICIENT EVIDENCE** | No engine approved, no sandbox implemented, no quality evidence on real forms, no provider policy. Candidates are registered, not authorized. |
| **G** | Privacy and security | **APPROVED WITH EXPLICIT CONDITIONS** | Threat matrix is grounded and separates confirmed/potential/design. Conditions: provider data policies, egress control, `D-RET`, `D-REVIEW`. |
| **H** | Preparation for Phase 2.8F.1 | **APPROVED WITH EXPLICIT CONDITIONS** | The credential/identity design is a valid input. Condition: decision 1 (secret backend) and decision 2 (identities) must be approved first; no provisioning is authorized. |
| **I** | Commercial authorization | **BLOCKED BY INSUFFICIENT EVIDENCE** | No real provider approved, no independent review, no retention decision, no operational identities or capacity, no multicotizador contract. |

## 5. Conditions summary

- Directed two-tenant test for the default-line fallback.
- Explicit decision on the secret backend and workload identities before 2.8F.1.
- Provider data-processing policies and retention (`D-RET`) before any real data.
- Connect-time SSRF and egress control before any external tool is enabled.
- Independent review (`D-REVIEW`) and capacity evidence (`RB-CAPACITY`).
- Fairness decision and test for quotation work (E6-F04).
- No parser/OCR/provider approved; `external_tool` remains blocked.

## 6. Documents produced

New:

- `AI_PROVIDER_AND_EXTERNAL_EFFECTS_AUDIT.md`
- `AI_PROVIDER_CREDENTIAL_MANAGEMENT_DESIGN.md`
- `AI_PROVIDER_IDENTITY_AND_SECRET_BOUNDARY.md`
- `AI_QUOTAS_BUDGETS_AND_USAGE_LEDGER_DESIGN.md`
- `AI_EXTERNAL_TOOL_EXECUTION_BOUNDARY_DESIGN.md`
- `AI_EXTERNAL_EFFECT_IDEMPOTENCY_AND_RECONCILIATION_DESIGN.md`
- `AI_PROVIDER_DATA_PRIVACY_AND_EGRESS_DESIGN.md`
- `AI_PARSER_OCR_AND_PROVIDER_APPROVAL_REGISTER.md`
- `AI_EXTERNAL_PROVIDER_SECURITY_MATRIX.md`
- `AI_PHASE_2.8F_IMPLEMENTATION_PLAN.md`
- `AI_PHASE_2.8F.0_ARCHITECTURE_ACCEPTANCE.md` (this file)
- `ADR-009-provider-credentials-budgets-and-external-effects-boundary.md`

Updated: `AI_PHASE_2.8F_HANDOFF.md`, `AI_SECURITY_MATRIX.md`,
`COMMERCIAL_ROLLOUT_BLOCKERS.md`, `CROSS_DOMAIN_DEPENDENCY_REGISTER.md`,
`SECURITY_MATRIX.md`, `THREAT_MODEL.md`, `ROLLOUT_PLAN.md`,
`odd/tasks/multi-tenancy-phase-2.md`, `odd/acceptance-report.md`.

## 7. Non-claims

- No commercial operation is enabled or authorized.
- No provider, parser, OCR engine or multicotizador is approved.
- No capacity, SLA or production readiness is claimed.
- No historical test count is reused as new evidence.
- Phase 2.8F.1 was not started.
