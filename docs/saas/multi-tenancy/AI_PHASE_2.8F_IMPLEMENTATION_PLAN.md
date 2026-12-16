# Phase 2.8F Implementation Plan (from 2.8F.0)

**Status:** checkpoints 2.8F.1–2.8F.4 are implemented as default-off
boundaries; 2.8F.5.0 (readiness and dependency approval) is completed as a
design/evidence gate and 2.8F.5.1 or later is not started. Every checkpoint
begins with gates default-off, capabilities default-false and no Owner grant.

The proposed sequence is **dependency-ordered**, not numerical marketing:

```
2.8F.1 credentials & identities
2.8F.2 budgets, usage ledger, fairness
2.8F.3 tool & external-effect boundary (intent, idempotency)
2.8F.4 reconciliation & human approval
2.8F.5 parser, OCR and authorized adapters
2.8F.6 security & acceptance
```

The original handoff listed parser as F.4. It is moved after reconciliation
because "security and effect identity must be defined before enabling a real
adapter". The labels are proposals; the order is the binding part.

---

## 2.8F.0 · Audit and architecture (this phase)

- **Objective:** evidence-based audit and design.
- **Scope:** documents listed in §7 of `AI_PHASE_2.8F.0_ARCHITECTURE_ACCEPTANCE.md`.
- **Exclusions:** any code, schema, migration, permission, capability or gate.
- **Dependencies:** Phase 2.8E.6 working tree.
- **Acceptance criteria:** inventory verified; providers and secrets inventoried
      without values; designs cover credentials, identities, budgets, effects,
      idempotency, reconciliation, approval, parser/OCR, privacy, threats;
      verdicts emitted; commercial authorization blocked.
- **Blockers:** none for documentation.

## 2.8F.1 · Credentials and identities

- **Objective:** one credential resolution boundary; no secret in domain code;
  explicit owner scope; versioned lifecycle.
- **Scope:** `CredentialResolver` contract, reference record, lease, audit,
  cache/epoch, wrap existing line credentials; workload identity target.
- **Exclusions:** provisioning a secret manager, migrating rows, real keys.
- **Dependencies:** 2.8F.0; decision on backend (recommendation: GCP Secret
  Manager via a reference row in PostgreSQL).
- **Candidate models:** `ProviderCredentialReference`, `ProviderCredentialAudit`,
  `CredentialEpoch`.
- **Potential migrations:** additive, tenant-leading; partial unique active
  reference; no data backfill in the same migration.
- **Candidate permissions:** `tenant.providers.credentials.manage`,
  `tenant.providers.credentials.rotate` (platform operator scope too).
- **Capabilities:** none new for tenants initially; a platform-only operator
  capability if needed.
- **Tests:** exact-owner resolution, no silent fallback, rotation in flight,
  revocation, cache bypass, sentinel never logged, cross-tenant denial.
- **Acceptance:** all resolution goes through the boundary; no direct
  provider `process.env` read remains; negative cross-tenant tests pass;
  `RB-IDENTITY` target documented with operational evidence still pending.
- **Blockers:** secret backend decision; production identity; `D-RET` for audit.
- **Status (implemented in 2.8F.1):** reference models + migration 102, exact-owner
  `CredentialResolver`, operation-scoped lease, version lifecycle, rotation,
  revocation, audit types, DTO redaction, SecretStore port and fake backend,
  private line-context boundary. The GCP adapter is unavailable. No secret was
  moved and no provider was enabled. See `AI_PHASE_2.8F.1_ACCEPTANCE.md`.

## 2.8F.2 · Quotas, budgets, usage ledger and fairness

- **Objective:** durable reserve/settle, append-only ledger, quota enforcement,
  and fair quotation selection.
- **Scope:** budget counters, reservation/settlement, ledger events,
  projections, quota administration, quotation fairness (E6-F04).
- **Exclusions:** billing, subscriptions, price lists.
- **Dependencies:** 2.8F.1 (owner scope); provider catalogue for dimensions.
- **Candidate models:** `ProviderBudget`, `ProviderBudgetCounter`,
  `ProviderUsageLedgerEvent`, `ProviderUsageProjection`, `ProviderQuota`.
- **Potential migrations:** additive; unique
  `(tenant, provider, operation, period)`; ledger unique
  `(tenant, logicalRequest, attemptOrdinal, eventKind)`.
- **Candidate permissions:** `tenant.providers.budgets.read`,
  `tenant.providers.budgets.manage`, `tenant.providers.usage.read`.
- **Capabilities:** a tenant capability only if tenant self-service is approved.
- **Tests:** 50-way reservation race, timeout → uncertain (hold), retry does not
  double-count, ledger rebuild equals projection, cross-tenant usage isolation,
  quota denial before provider call.
- **E6-F04 experiment (directed):**
  - Setup: two tenants; A has a backlog of N quotation requests, B has one;
    one quotation worker; fair cursor enabled.
  - Predeclared criteria: B is served within one round; over R rounds
    `max(nA,nB) - min(nA,nB) ≤ 1` when both have eligible work; A's share of
    in-flight work is capped; no request exceeds its deadline because of
    starvation.
  - Baseline (today): global FIFO, B waits behind A's backlog.
  - Options: (a) reuse `workflow` class; (b) add a `quotation` work class;
    (c) bound in-flight per tenant with the existing semaphore.
  - Recommendation: (b) + (c) **only if** the cursor stays order-not-budget and
    no new token bucket is created. `WORK_CLASSES` is a closed catalogue with a
    DB CHECK, so (b) needs a migration in this checkpoint, not now.
- **Acceptance:** reservation cannot exceed a limit under concurrency; timeout
  never releases; fairness criteria pass in a reproducible test.
- **Blockers:** budget policy decision; price source (if cost is stored).

## 2.8F.3 · Tool and external-effect boundary

- **Objective:** model cannot select endpoint/credential/header; durable effect
  intent; per-operation idempotency declaration; connect-time SSRF controls.
- **Scope:** provider catalogue, operation taxonomy, effect intent view,
  reuse of Outbox/WorkflowStepEffect/AiToolCall/QuotationRequest, DNS pinning,
  egress policy design.
- **Exclusions:** enabling any external tool; real credentials; new engine.
- **Dependencies:** 2.8F.1, 2.8F.2.
- **Candidate models:** `ProviderOperationCatalog` (or static config),
  `ExternalEffectIntent` view; extend existing aggregates with
  `providerId`, `operation`, `credentialReference`, `budgetReservationId`.
- **Potential migrations:** additive columns on existing effect tables;
  no new queue.
- **Candidate permissions:** `tenant.tools.external.execute` (only if approved).
- **Capabilities:** `external_tools` (default false), never auto-granted.
- **Tests:** hostile input cannot set URL/headers; redirect refused; private
  resolution refused; response schema enforced; budget reserved before call;
  receipt written once; stale attempt cannot settle.
- **Acceptance:** `external_tool` remains blocked; the boundary is enforced
  even if a tool is misconfigured; SSRF test passes without contacting a real
  private host.
- **Blockers:** egress infrastructure decision; provider approval.
- **Status (implemented in 2.8F.3):** migration 104 and the closed catalogue
  (all 11 operations blocked), default-off `EXTERNAL_EFFECTS_ENABLED` and
  `external_tools` capability, durable bindings/budget links/append-only
  evidence, authorization/revalidation gateway, resolve-and-pin SSRF guard,
  controlled HTTPS transport, output guard, fencing and `uncertain`
  containment. No production caller, HTTP API or real adapter is wired.
  Reconciliation and approval remain 2.8F.4. See
  `AI_PHASE_2.8F.3_ACCEPTANCE.md`.

## 2.8F.4 · Reconciliation and human approval

- **Objective:** resolve `uncertain` with evidence, and bind approvals to one
  effect.
- **Scope:** reconciliation record, dedicated permission, evidence kinds,
  audit, budget settlement; approval consumption under the effect fence.
- **Exclusions:** universal retry; automatic compensation; model-inferred
  resolution.
- **Dependencies:** 2.8F.3.
- **Candidate models:** `EffectReconciliation`, `ApprovalRequest` (if the
  existing `WorkflowWait` + `AuditLog` + receipt cannot represent it).
- **Potential migrations:** additive, tenant-leading, immutable decision rows.
- **Candidate permissions:** `tenant.providers.reconcile`,
  `tenant.ai.approvals.decide`.
- **Capabilities:** `provider_reconciliation`, `human_approval` (default false).
- **Tests:** reconcile with model output rejected; new identity rejected;
  confirmed settles budget; failed releases only with evidence; stale approval
  invalidated by payload change; self-approval rejected; AI principal cannot
  approve.
- **Acceptance:** no uncertain effect can be retried or laundered; every
  reconciliation has actor, reason and evidence.
- **Blockers:** product decision on who reconciles; `D-REC`; `D-RET`.

## 2.8F.5 · Parser, OCR and authorized adapters

- **Objective:** approve and sandbox one parser and one OCR, and add real adapters
  only after provider policy approval.
- **Scope:** `pdfjs-dist` candidate, self-hosted Tesseract candidate, sandbox
  process, provider policy record, AI adapter, multicotizador contract if one
  exists.
- **Exclusions:** installing dependencies before approval; remote OCR for
  tenant documents; browser automation; real customer documents.
- **Dependencies:** 2.8F.1–2.8F.4; parser/OCR approval decision; provider
  privacy approval.
- **Candidate models:** `ProviderPolicy`, `DocumentParserRun` (only if evidence
  cannot be stored on the existing processing result).
- **Potential migrations:** only if a durable policy record needs a table.
- **Candidate permissions:** `tenant.providers.policy.manage` (platform).
- **Capabilities:** `document_native_extraction`, `document_ocr`,
  `structured_extraction` (each default false).
- **Tests:** parser sandbox escape suite, quality on synthetic documents,
  OCR offline, provider policy enforced, no real document.
- **Acceptance:** parser runs with no network/DB/secrets; quality measured;
  provider policy recorded; adapters fail closed without approval.
- **Blockers:** parser/OCR approval; privacy approval; multicotizador contract.

## 2.8F.6 · Security and acceptance

- **Context:** final adversarial review, no new features.
- **Scope:** threat matrix rows, penetration-style tests on local fakes,
  documentation, verdicts.
- **Exclusions:** commercial enablement.
- **Dependencies:** all previous checkpoints.
- **Tests:** every row of `AI_EXTERNAL_PROVIDER_SECURITY_MATRIX.md` that is
  testable without real providers; full regression; independent review.
- **Acceptance:** no open Critical/High without an explicit condition;
  evidence levels honest; commercial verdict may remain blocked.
- **Blockers:** `D-REVIEW`, `D-RET`, `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`,
  `RB-CAPACITY`.

---

## Phase 2.8E pending items · effective classification

| Item | Effective state (evidence) | Owner checkpoint |
| --- | --- | --- |
| E6-F01 consumer wiring | Fixed in 2.8E.6 (quotation consumer registered behind gates) | closed |
| E6-F11 recovery/expiration caller | Fixed in 2.8E.6 (cycle runs expire/recover) | closed |
| E6-F02 concurrent confirmation | Verified in 2.8E.6: conditional `updateMany` with `decidedAt: null` | closed |
| E6-F04 quotation fairness | **Open**: global FIFO claim outside the fair cursor; no quotation work class (F-02) | 2.8F.2 |
| Variants C / L / M | **Partial**: see `AI_DOCUMENT_QUOTATION_END_TO_END_VERIFICATION.md`; never reported as DIRECT | 2.8F.5 / 2.8F.6 |
| RB-INV | Open: invalidation latency; authorization revalidated at use | 2.8F.6 |
| RB-IDENTITY | Open: no per-workload identities | 2.8F.1 |
| RB-LIMITS | Open: quotas/budgets absent | 2.8F.2 |
| RB-CAPACITY | Open: no capacity evidence | 2.8F.6 |
| RB-WF-EVENTS / RB-WF-AUTONOMY | Open per workflow register | 2.8F.6 |
| D-REVIEW | Open: no independent audit | 2.8F.6 |
| D-RET | Open: no retention decision | cross-cutting |
| D-REC | Open: no reconciliation | 2.8F.4 |
| Real PDF parser | Blocked | 2.8F.5 |
| Productive OCR | Blocked | 2.8F.5 |
| Real private AI provider | Blocked | 2.8F.5 |
| Real multicotizador | Blocked (no contract) | 2.8F.5 |

No item is declared closed with partial evidence.

---

## Decision register (none approved)

Each decision: alternatives → recommendation → risk → consequence. All remain
**pending explicit approval**.

| # | Decision | Alternatives | Recommendation | Main risk if wrong |
| --- | --- | --- | --- | --- |
| 1 | Secret manager | GCP Secret Manager / Vault / env / DB-only | GCP Secret Manager with a PostgreSQL reference row | lock-in; IAM misconfiguration |
| 2 | Service identities | one app identity / per-workload | per-workload | operational overhead |
| 3 | Tenant credentials | platform-only / tenant-owned references | tenant-owned references, values never tenant-visible | tenant admin abuse |
| 4 | Allowed providers | none / named list | none until each is approved | data transfer |
| 5 | Rotation | manual / scheduled / provider-driven | scheduled with manual emergency revoke | outage during rotation |
| 6 | Credential cache | none / short TTL / epoch | short TTL + epoch for sensitive ops | stale credential use |
| 7 | Operation catalogue | open / closed | closed declarative | model-selected endpoints |
| 8 | Quotas | per tenant / per line / per provider | hierarchy: provider × tenant, line sub-limit | unfair denial |
| 9 | Reservations | optimistic / pessimistic | pessimistic CAS with over-estimate | budget overrun |
| 10 | Usage ledger | counter only / event ledger | event ledger + projection | unauditable consumption |
| 11 | Quotation fairness | FIFO / workflow class / new class / cap | new `quotation` class + in-flight cap, no new bucket | starvation |
| 12 | PDF parser | pdfjs / poppler / mupdf | `pdfjs-dist` in a sandbox | memory exhaustion, license |
| 13 | OCR | tesseract.js / system / remote | self-hosted Tesseract | CDN data leak |
| 14 | Document isolation | process / container / VM | container or namespace with cgroup limits | parser escape |
| 15 | AI provider | NVIDIA / Anthropic / other | undecided; per data class | privacy, cost |
| 16 | Multicotizador | API / adapter / browser | API if a contract exists; browser last | fragility, ToS |
| 17 | Browser automation | none / isolated runner | isolated runner only after 2.8F.6 | session leakage |
| 18 | External effects | new engine / extend existing | extend existing aggregates + read model | duplicated truth |
| 19 | Reconciliation | retry / evidence / compensation | evidence-based, human, audited | laundering an uncertain effect |
| 20 | Human approval | none / workflow wait / aggregate | start with wait + audit; aggregate only if insufficient | self-approval |
| 21 | Retention | per class / indefinite | per class, pending D-RET | legal exposure |
| 22 | Permissions | reuse AI/messaging / new | new for credentials, budgets, reconcile, approval | over-broad authority |
| 23 | Capabilities | reuse ai_execution / new | new per module, default false | silent enablement |
| 24 | Rollout | all tenants / canary | canary with one tenant and one operation | blast radius |

## Budget non-multiplication rule

A new work class is an ordering identity, not a budget. Adding `quotation` to
`tenant_work_scheduler` must not add a token bucket, raise an existing limit or
duplicate a semaphore. Existing global/tenant/line/destination limits continue
to arbitrate every send.

## Non-claims

- No checkpoint after 2.8F.0 is implemented.
- No capacity, SLA or provider availability is claimed.
- No E6 item is closed without direct evidence.

## Phase 2.8F.2 status

Implemented: closed unit catalogue, versioned budget policies, UTC periods,
atomic multi-unit reservations, idempotent settlement, release evidence,
uncertain holds, overage recording, append-only ledger and projection
verification. The `quotation` work class and a per-tenant in-flight bound were
added to the existing scheduler, closing E6-F04 with real-PostgreSQL evidence.

Not started: 2.8F.3 or later. Not implemented: billing, prices, real providers,
universal reconciliation, a tenant-facing budget HTTP API. The non-claims above
describe the 2.8F.0 state at the time of writing; `AI_PHASE_2.8F.2_ACCEPTANCE.md`
records the current evidence and conditions.

---

## Phase 2.8F.4 status (2026-12-15)

2.8F.4 is implemented default-off: migration 105, reconciliation of one uncertain effect, operation-specific human approval, dedicated permissions without grants, tenant API and OpenAPI. 2.8F.5 was not started and no provider is enabled.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.

---

## Phase 2.8F.5.0 status (2026-12-15)

2.8F.5.0 is completed as a readiness gate only. It re-ran the F.4 targeted suites
(17 unit, 19 PostgreSQL, 1 upgrade 104→105), the F.3/F.2 PostgreSQL regression
(38), the full backend unit suite and the frontend suite/typecheck/build;
inventoried the baseline; evaluated exact parser, OCR, rasterizer and Secret
Manager candidates with recorded integrity hashes; defined the isolated
document runtime; and audited budget coverage across seven consumers.

No dependency was installed, no migration was created, no adapter was
implemented, no tenant policy or grant was added and no provider was enabled.
F.5.1–F.5.6 are **not started**. Decisions A–L remain pending explicit
approval. Evidence and verdicts: `AI_PHASE_2.8F.5.0_READINESS_ACCEPTANCE.md`;
the executable sequence: `AI_PHASE_2.8F.5_ADAPTER_IMPLEMENTATION_PLAN.md`.
