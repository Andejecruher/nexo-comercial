# AI Phase 2.8E.0 Architecture Acceptance

**Repository:** `Andejecruher/nexo-comercial` · branch `develop` · HEAD `d8bc1b2`
**Date:** 2026-12-14
**Nature:** read-only architecture checkpoint. No functional code, schema,
migration, permission, capability or gate was changed. No commit, push or
deployment was made.

---

## 1. What was verified

| Item | Result |
| --- | --- |
| Git branch/HEAD | `develop` / `d8bc1b2`; working tree has pre-existing uncommitted 2.8D.5.1 changes |
| Prisma models / enums | 82 / 54 |
| Migrations | 98; last `00000000000097_work_class_fairness_partition` |
| Workflow step catalogue | 7 types; `external_tool` blocked |
| Workflow lifetime | 900 s default, 3600 s max |
| Event catalogue | 2 entries; one enabled (manual resume), one blocked (inbound provider) |
| Workflow principal | `human_initiated` only |
| AI principals | `historical_compat`, `human_initiated`; three blocked |
| Gates | AI/workflow/messaging outbound global gates default false |
| Inbound tenant AI | explicitly blocked at the orchestrator |
| Document AI turn | audio/image only; documents not processed |
| Native document text | stub returning `null` |
| OCR | available only on the internal test surface |

No regression suite was re-run. The accepted 2.8D.5.1 results are referenced,
not re-claimed. The PostgreSQL invalidation failure under contention and its
isolated rerun remain as recorded; `RB-INV` is open.

---

## 2. Deliverables

Created in `docs/saas/multi-tenancy/`:

- `AI_CONVERSATIONAL_INTEGRATION_AUDIT.md`
- `AI_INBOUND_WORKFLOW_RESUME_DESIGN.md`
- `AI_HANDOVER_AND_HUMAN_CONTROL_DESIGN.md`
- `AI_PRIVATE_DOCUMENT_PIPELINE_ARCHITECTURE.md`
- `AI_STRUCTURED_DOCUMENT_EXTRACTION_CONTRACT.md`
- `AI_DOCUMENT_QUOTATION_WORKFLOW_DESIGN.md`
- `AI_CONVERSATIONAL_DOCUMENT_SECURITY_MATRIX.md`
- `AI_PHASE_2.8E_IMPLEMENTATION_PLAN.md`
- `AI_PHASE_2.8E.0_ARCHITECTURE_ACCEPTANCE.md` (this file)
- `ADR-008-conversational-and-document-architecture.md` (Proposed, not Accepted)

Updated registers are listed in §6.

---

## 3. Decisions requiring approval

Each entry is a decision, not an approved change. "Recommendation" is advice.

| # | Decision | Alternatives | Recommendation | Risks | Consequence if approved |
| --- | --- | --- | --- | --- | --- |
| 1 | Inbound principal | A) keep `human_initiated` and resume only; B) add `inbound_provider`; C) no inbound resume | A for 2.8E.1; B only after policy | B can become implicit autonomy; C leaves the wait case unresolved | A needs no new principal; B needs ADR-006 amendment |
| 2 | Autonomous policy | A) no autonomy; B) persisted versioned policy; C) role snapshot | B, blocked until approved | C is a parallel RBAC and indefinite inheritance | `RB-WF-AUTONOMY` stays blocked |
| 3 | Conversational resume | A) inbound event resumes an existing wait only; B) inbound event starts a workflow | A | B is a trigger and bypasses authority | Start stays blocked |
| 4 | Handover at resume | A) deny AI resume; B) park for human; C) ignore attendance | A | B needs an operator surface; C lets AI act after handoff | No resume after handover |
| 5 | Human approval | A) required for every irreversible effect; B) required only for issuance/acceptance; C) none | A for irreversible effects; B for read-only quotation | C risks unauthorized commercial effect | New approval contract and separation of duties |
| 6 | Document model | A) reuse `Attachment` + workflow checkpoint; B) add extraction aggregates | B only if A cannot store queryable evidence | Premature models add migration surface | Additive models, no schema change now |
| 7 | Native extraction / OCR | A) native first, OCR fallback; B) OCR only; C) multimodal model only | A, with fake providers | OCR-only costs and leaks more; model-only is unverifiable | New approved parser dependency |
| 8 | AI providers | A) fake only for 2.8E; B) tenant-owned real providers | A | Real providers need credentials, budget and policy | No real call in 2.8E |
| 9 | Quotation schema | A) provisional candidate fields; B) wait for provider contract | A as a design, not final | Wrong fields cause rework | The contract is explicitly provisional |
| 10 | Field evidence | A) required for every validated field; B) optional | A | B allows invented values | Evidence table/contract required |
| 11 | Non-conversational AI executions | A) allow for document extraction; B) keep conversational only | A, but only with an approved change | B blocks the document workflow | Architectural change to ADR-006/007 scope |
| 12 | Multiple AI steps | A) keep one per workflow; B) allow bounded multiple steps | B only if required by extraction; otherwise A | B weakens `UNIQUE(source_message_id)` assumptions | Migration/validator/run-identity change |
| 13 | Long waits | A) short workflow + re-open; B) long-lived case object; C) extend deadline | A first | B adds an aggregate; C risks indefinite lifetime | Deadline semantics must be explicitly changed |
| 14 | Multicotizador | A) fake adapter now; B) real provider later | A for 2.8E.5 | Real effects need credentials, idempotency, uncertain handling | New closed `TenantOperation` |
| 15 | Retention | A) approved per data class; B) keep indefinitely | A | B is a privacy and cost risk | `D-RET` must close |
| 16 | Personal data | A) minimize to quotation fields; B) collect broadly | A | B violates minimization | Redaction and field allowlist |
| 17 | Capabilities | A) reuse existing; B) add `document_intelligence` | A unless a real module split appears | B adds a switch without a boundary | No new capability now |
| 18 | Permissions | A) add only a review/approval permission when needed; B) add a family now | A | B creates unused grants | No grant, no Owner default |

No decision above is assumed approved.

---

## 4. ADR-008 candidate

`ADR-008-conversational-and-document-architecture.md` is written with status
**Proposed**. It records the invariants (message ≠ authority, document = data,
reuse the bounded engine, one wait per step, no autonomy without policy) and
leaves the product-dependent decisions open. It is not accepted in this phase.

---

## 5. Verdicts

### A. Conversational pipeline audit

**APPROVED WITH EXPLICIT CONDITIONS.**
The effective pipeline is documented and matches the code inspected. The
tenant-aware AI turn is blocked; batching remains phone-keyed; documents are not
part of the AI turn.

### B. Inbound event and resume architecture

**APPROVED AS DESIGN WITH CONDITIONS.**
Resume of an existing wait is separated from starting an execution; the event
carries no authority. Conditions: catalogue stays blocked; handover revalidation
and payload schema ownership must be implemented and tested; no new principal.

### C. Handover and human control architecture

**APPROVED AS DESIGN WITH CONDITIONS.**
Conditions: attendance is revalidated at resume; reactivating a bot resumes no
workflow; assignment is not domain authority; in-flight effects are never
described as retrospectively cancelled; the approval contract needs a product
and security decision.

### D. Document architecture and structured extraction

**APPROVED AS DESIGN WITH CONDITIONS.**
Conditions: no tenant document processing before ownership, sandboxing,
active-content rejection, bounded parsing, evidence and retention; the internal
test surface is not promoted; no second document infrastructure without
evidence; extraction fields are provisional and never model-confirmed.

### E. Quotation workflow design

**APPROVED AS DESIGN WITH CONDITIONS.**
Conditions: the field contract is provisional; implementation requires approved
decisions on non-conversational AI execution, document binding, long waits and
a multicotizador operation; only fake adapters in 2.8E.5.

### F. Preparation for Phase 2.8E.1

**APPROVED WITH EXPLICIT CONDITIONS.**
2.8E.1 may proceed only as a design/test checkpoint with the inbound catalogue
entry blocked, no tenant enabled, handover revalidation designed, and the two
direct adversarial tests (#9, #11) planned. It must not enable inbound AI or
autonomous start.

### G. Commercial authorization

**BLOCKED BY INSUFFICIENT EVIDENCE.**
Technical acceptance of an engine is not commercial authorization. Open:
`D-REVIEW`, `D-RET`, `D-REC`, `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`,
`RB-CAPACITY`, `RB-WF-EVENTS`, `RB-WF-AUTONOMY`; no deployed worker identity;
no approved retention; no independent security review; no production capacity
evidence.

---

## 6. Register updates

The following documents receive a 2.8E.0 pointer: `AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md`,
`AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md`, `AI_SECURITY_MATRIX.md`,
`WORKFLOW_PHASE_2.8E_HANDOFF.md`, `COMMERCIAL_ROLLOUT_BLOCKERS.md`,
`CROSS_DOMAIN_DEPENDENCY_REGISTER.md`, `ROLLOUT_PLAN.md`, `SECURITY_MATRIX.md`,
`THREAT_MODEL.md`, `odd/tasks/multi-tenancy-phase-2.md`,
`odd/acceptance-report.md`.

---

## 7. Explicit non-authorization

This acceptance enables no tenant, bot, line, workflow, trigger, tool, provider,
automation, document processor, quotation or commercial process. It grants no
permission or capability. It does not start Phase 2.8E.1. It does not modify
`docker_nuke.sh`, migrations, `schema.prisma` or the operational gates.
