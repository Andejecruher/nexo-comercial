# ADR-008: Conversational and document integration over the bounded workflow engine (proposed)

- **Status:** Proposed, **partially accepted for Phase 2.8E.1**. Decisions 1, 4
  (inbound message chain), 6 (handover containment at resume) and 10 are
  implemented for inbound candidates and resource binding. Decisions about an
  inbound principal, autonomous policy, documents, OCR, extraction, quotation,
  long waits and multicotizador remain proposed.
- **Date:** 2026-12-14
- **Phase:** 2.8E.0 (audit and architecture); 2.8E.1 (inbound events and binding)
- **Context:** ADR-001 (tenant RBAC), ADR-002 (capabilities), ADR-003
  (PostgreSQL coordination), ADR-004 (invalidation), ADR-005 (AI
  configuration ownership), ADR-006 (AI principal), ADR-007 (bounded workflow
  engine).
- **Supersedes:** none.
- **Related:** `AI_CONVERSATIONAL_INTEGRATION_AUDIT.md`,
  `AI_INBOUND_WORKFLOW_RESUME_DESIGN.md`,
  `AI_HANDOVER_AND_HUMAN_CONTROL_DESIGN.md`,
  `AI_PRIVATE_DOCUMENT_PIPELINE_ARCHITECTURE.md`,
  `AI_STRUCTURED_DOCUMENT_EXTRACTION_CONTRACT.md`,
  `AI_DOCUMENT_QUOTATION_WORKFLOW_DESIGN.md`,
  `AI_PHASE_2.8E_IMPLEMENTATION_PLAN.md`.

## Context

The repository already has tenant-owned inbound messaging, private media
storage, a bounded AI execution boundary, and a durable workflow engine with
waits, receipts and recovery. It does not have a tenant-aware inbound AI turn, a
document intelligence pipeline, an inbound workflow event producer, or a
multicotizador.

Phase 2.8E needs to connect messaging, AI, workflows, handover and documents
without introducing a second engine, a second event inbox, a second document
store, or an implicit autonomous principal.

## Decision (proposed)

1. **Reuse the bounded PostgreSQL workflow engine.** A document or message
   integration is expressed as durable workflow steps, checkpoints and waits.
   No new queue, broker or orchestrator.
2. **A message is transport evidence, never authority.** Receiving a message,
   resuming an existing wait and starting a new execution are three separate
   decisions. Inbound resume is allowed only for an already admitted execution,
   under the original principal's revalidated authority. Inbound start remains
   blocked (ADR-006, ADR-007).
3. **A document is data, never authority.** Extracted text, OCR, metadata and
   model output can fill only schema-declared fields. They cannot select tenant,
   agent, tool, workflow, schema version, credential or permission.
4. **One ownership chain.** Line → inbox → conversation → message → attachment →
   extraction → field evidence → workflow result. Every hop re-proves the owner;
   a storage prefix is never authorization.
5. **No new AI principal in the MVP.** Resume reuses the existing execution;
   a future `inbound_provider` or `automation` principal requires an approved,
   persisted, versioned and revocable policy with separation of duties.
6. **Handover stops new effects, not history.** Attendance and bot state are
   revalidated at every boundary, including resume. A confirmed effect cannot be
   undone; an uncertain one is quarantined.
7. **Evidence per field.** A validated field needs a source page/span reference
   and an extractor version. Confidence is not accuracy unless calibrated.
8. **Missing, ambiguous and contradictory are explicit states.** They are never
   auto-resolved or invented.
9. **External effects are fenced and idempotent.** Intent + input hash +
   idempotency identity are persisted before the call; a timeout without a
   provider reference is `uncertain`, never auto-resent.
10. **Default deny and default off.** No capability, permission or gate is
    enabled by this ADR.

## Alternatives considered

| Alternative | Why not chosen now |
| --- | --- |
| New document pipeline with its own queue and store | Duplicates storage, worker, lease and evidence already present; no demonstrated need. |
| Inbound message starts a workflow | Turns transport into a trigger and bypasses the principal/policy boundary. |
| Model or document selects the tenant/tool | Contradicts ADR-006 and the tool authorization boundary. |
| OCR-only pipeline | More cost and data exposure than native-first with OCR fallback; still unverifiable without evidence. |
| Real multicotizador in 2.8E | No contract, no credentials, no idempotency evidence; fake adapter first. |
| Extend the workflow deadline for waits | Risks indefinite lifetime and contradicts the absolute deadline; a case object or re-open model is preferable. |

## Consequences

- Positive: one authority store, one evidence chain, one revocation path; the
  existing guarantees are reused.
- Negative: the team owns the document parser sandbox, extraction evidence and
  long-wait design; these are real engineering costs.
- Neutral: a future external document service or multicotizador remains
  possible through a server-side adapter.
- Operational: capacity, identity separation and retention remain open
  (`RB-CAPACITY`, `RB-IDENTITY`, `D-RET`).

## Open decisions

See `AI_PHASE_2.8E.0_ARCHITECTURE_ACCEPTANCE.md` §3. At minimum: inbound
principal, autonomous policy, conversational resume, handover at resume, human
approval, document model, native/OCR strategy, AI provider, quotation schema,
field evidence, non-conversational AI, multiple AI steps, long waits,
multicotizador, retention, personal data, capabilities and permissions.

This ADR remains Proposed until those are decided. Phase 2.8E.1 accepts only
the inbound-candidate and resource-binding slice; it does not decide the inbound
principal, autonomous policy, document model, OCR, extraction, quotation, long
waits or multicotizador.

---

## 2.8E.2 update — human control and conversational authority

Accepted: conversational control is derived from the existing
`attendanceMode`, `botEnabled`, `flowState`, `handoverAt` and conversation
status, with a fail-closed state machine
(`backend/src/config/conversational-control.ts`). Return of control is an
explicit, audited tenant transition that never resumes a workflow or AI run.
Assignment is not authority; a ticket or conversation assignment grants no
domain permission. `domain_tool` and wait consumption re-read control in their
own transactions. No new model, migration, permission or capability was added.
Decision record: `AI_TENANT_HANDOVER_AND_HUMAN_CONTROL.md`,
`AI_CONVERSATIONAL_AUTHORITY_BOUNDARY.md`,
`AI_HANDOVER_CONCURRENCY_AND_RECOVERY.md`.

## Phase 2.8E.3 decision: private document processing identity

Accepted (2026-12-14): a manual, authorized attachment processing gets its own
durable identity (`document_processing_jobs`) instead of reusing `AiRun` or a
workflow checkpoint. `Attachment` remains the original file and private object
storage remains the only store. Results are versioned and per-page
(`document_processing_results`, `document_processing_pages`), with composite
tenant foreign keys. Native extraction precedes OCR, but both engines are
adapter ports; no parser/OCR engine is authorized yet. All gates stay default-off
and no permission, capability or grant was added. See
`AI_PRIVATE_DOCUMENT_PROCESSING_IMPLEMENTATION.md` and
`AI_PHASE_2.8E.3_ACCEPTANCE.md`.

## Phase 2.8E.4 addendum (2026-12-14)

Structured extraction is a durable document-domain workload with its own
identity: source processing result, pinned schema id/version/digest, extractor
identity, result, per-field state and verified evidence. It reuses the document
work class and the PostgreSQL claim/lease/fencing pattern; it does not add a
scheduler or a second budget.

A semantic provider receives only authorized page text and a pinned schema. It
receives no tenant, principal, permission, tool or workflow context. The
conversational `AiRun` is **not** turned into a universal structure: the
extraction tables are separate, and any future unification requires an explicit
architectural decision. Human confirmation of a field never grants commercial
authority.

## Phase 2.8E.5 decision (durable quotation case)

**Decision:** model the commercial quotation as a durable aggregate
(`QuotationCase`) and keep `WorkflowExecution` as the technical engine. They
are linked, never merged. A case references existing private documents and
structured-extraction results; it never copies them.

**Why:** commercial state (missing information, human review, readiness,
request identity, uncertain outcomes) outlives one workflow execution and must
survive its deadline without becoming a second workflow engine.

**Consequences:** readiness is deterministic and server-derived; a simulated
adapter sits behind a provider-neutral port; all gates stay default-off. See
`AI_DURABLE_QUOTATION_CASE_ARCHITECTURE.md`.


## Phase 2.8E.6 update (2026-12-14)

Final technical acceptance of 2.8E.0-2.8E.5 was performed. The quotation request consumer is now actually constructed behind its gates (previously only declared). No architectural decision changed; commercial authorization remains blocked. See `AI_PHASE_2.8E.6_FINAL_ACCEPTANCE.md`.
