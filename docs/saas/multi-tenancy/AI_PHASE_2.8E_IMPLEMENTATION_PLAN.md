# AI Phase 2.8E Implementation Plan (Phase 2.8E.0)

**Status:** planning only. No checkpoint below is implemented. The order is a
proposal subject to the effective-code dependencies recorded here.

---

## 1. Baseline and sequencing principle

The 2.8D engine is technically accepted with conditions. 2.8E must reuse it:
no second workflow engine, no second event inbox, no second document store and
no second AI runtime.

Dependency order from the effective code:

1. Inbound event/resource binding must exist before a message can resume a wait.
2. Handover/attendance revalidation belongs to the resume path and is a
   precondition for safe inbound resume.
3. Document extraction needs an attachment binding, which is a resource-binding
   concern (2.8E.1), not a new ownership model.
4. Structured extraction needs the document pipeline.
5. The quotation workflow needs extraction, a long-wait decision, a
   multicotizador operation and fake adapters.
6. Security acceptance needs all of the above, plus the inherited blockers.

If a checkpoint finds a critical defect in the workflow engine, stop and record
it; do not open a general stabilization phase without evidence.

---

## 2. Checkpoint 2.8E.1 — Inbound events and resource binding

**Status (2.8E.1):** implemented as a gated candidate producer and minimal
human-control containment. See `AI_PHASE_2.8E.1_ACCEPTANCE.md`. The catalogue
entry is enabled as a data row, the producer gate is off by default, and no
autonomous start exists. Full handover/approval remains 2.8E.2; attachment
evidence for AI steps remains 2.8E.3.

| Field | Contract |
| --- | --- |
| Objective | Make an authenticated inbound message a *candidate* to resume an existing wait, and close resource-binding gaps; never start a workflow. |
| Scope | Producer hook after message persistence; handover/attendance revalidation; attachment binding for AI steps; direct tests #9/#11. |
| Exclusions | Autonomous start; new principal; real WhatsApp enablement; document processing. |
| Dependencies | 2.8D.5.1; `AI_INBOUND_WORKFLOW_RESUME_DESIGN.md`; `AI_HANDOVER_AND_HUMAN_CONTROL_DESIGN.md`. |
| Candidate models | None required: `WorkflowEventInbox`, `WorkflowWait`, `AiRun` suffice. `DocumentExtraction` only if attachment evidence is in scope. |
| Potential migrations | None for the MVP; maybe an index `(tenant_id, producer, external_event_id)` already covered by the unique constraint. A migration is required only if a new evidence column is approved. |
| Candidate permissions | Reuse `tenant.workflows.execution.resume` for manual resume. No new permission for the producer (server-side). |
| Candidate capabilities | Reuse `workflows_execution`, `messaging_inbound`, `ai_execution`. No new capability. |
| Tests | Tenant A/B, conversation mismatch, phone mismatch, time window, schema mismatch, handover block, replay, crash before/after commit, event never starts an execution, foreign ticket, impersonated line. |
| Acceptance | One tenant-owned message resumes at most one matching wait; no cross-tenant match; handover blocks; no new execution; no duplicate consumption; both adversarial rows have direct no-side-effect tests. |
| Blockers | Handover/resume policy decision; payload schema ownership; `RB-WF-EVENTS` conditions. |

---

## 3. Checkpoint 2.8E.2 — Handover and human control

| Field | Contract |
| --- | --- |
| Objective | Define and implement the human-control contract: interruption, assignment, approval, resumption and return of control. |
| Scope | Handover revalidation at every AI boundary; explicit "return to bot does not resume workflows"; human approval contract (design or minimal implementation); audit. |
| Exclusions | Approval of irreversible commercial effects without product decision; tenant-wide assignment authority. |
| Dependencies | 2.8E.1; handover design. |
| Candidate models | `ApprovalRequest` / `ApprovalDecision` only if approval is approved; otherwise reuse audit + workflow wait. |
| Potential migrations | Only if an approval aggregate is approved. |
| Candidate permissions | `tenant.ai.approvals.decide` or a domain approval permission (proposal). No grant. |
| Candidate capabilities | Reuse `ai_execution`, `workflows_execution`, `tickets`. |
| Tests | Handover during model call, during tool call, during wait, after confirmed effect; assigned agent without domain permission; bot re-enable does not resume; approval separation of duties. |
| Acceptance | No new effect after handover; in-flight and uncertain effects are classified, never claimed cancelled; approval cannot be self-granted. |
| Blockers | Product decision on approval scope; ticket/handover permission model. |

---

## 4. Checkpoint 2.8E.3 — Private document pipeline

| Field | Contract |
| --- | --- |
| Objective | Turn a stored tenant attachment into bounded, validated text and page evidence without executing content or widening authority. |
| Scope | Ownership check; authorized read; bounded parse; active-content rejection; native text; OCR adapter; evidence; worker/lease; no model yet. |
| Exclusions | Structured fields; classification into a product class; sending text to a model; real customer documents. |
| Dependencies | 2.8E.1 attachment binding; `AI_PRIVATE_DOCUMENT_PIPELINE_ARCHITECTURE.md`. |
| Candidate models | `DocumentExtraction` if the checkpoint evidence is not representable in `Attachment` + workflow checkpoint. |
| Potential migrations | Additive: extraction row/status/hash/page count; tenant-leading index. No destructive change. |
| Candidate permissions | Reuse `messaging_media` + `ai_execution`; maybe `tenant.ai.documents.read`. |
| Candidate capabilities | Reuse existing. A new `document_intelligence` capability only if a separate module switch is justified. |
| Tests | Synthetic A/B documents; malformed; oversized; JS PDF; encrypted; bomb; path; timeout; two workers; storage-key mismatch; no network from parser. |
| Acceptance | Bytes are read only with proven ownership; no active content executes; bounds hold; evidence is redacted; extraction is tenant-isolated. |
| Blockers | Parser/library approval (no dependency installed now); OCR provider decision; retention. |

---

## 5. Checkpoint 2.8E.4 — Structured extraction and validation

| Field | Contract |
| --- | --- |
| Objective | Convert text into a versioned structured result with per-field state and evidence. |
| Scope | Schema registry; extractor adapter; validator; normalization; missing/ambiguous/contradictory; evidence; review state. |
| Exclusions | Quotation adapter; automatic acceptance of fields; OCR provider selection. |
| Dependencies | 2.8E.3; `AI_STRUCTURED_DOCUMENT_EXTRACTION_CONTRACT.md`. |
| Candidate models | `DocumentExtraction`, `DocumentExtractionField`, optional `DocumentReviewDecision`. |
| Potential migrations | Additive extraction/field/evidence tables and tenant-scoped indexes. |
| Candidate permissions | `tenant.ai.documents.extract`, `tenant.ai.documents.review` (proposals). No grant. |
| Candidate capabilities | Reuse `ai_execution`; no new capability unless approved. |
| Tests | Schema version pin; unknown field; missing; ambiguous; contradictory; fake model invents; injected text; confidence is not confirmation; deterministic normalization. |
| Acceptance | No field is `confirmed` from model output; every validated field has evidence; no invented value; unknown document is contained. |
| Blockers | Product field list; catalogue versions; human review decision. |

---

## 6. Checkpoint 2.8E.5 — Quotation workflow with fake adapters

| Field | Contract |
| --- | --- |
| Objective | Exercise the end-to-end DAG with a fake multicotizador and a fake AI provider, proving isolation, idempotency and uncertain handling. |
| Scope | Workflow definition, missing-info wait, fake adapter, fake document, fake provider, evidence, bounded output. |
| Exclusions | Real multicotizador, real credentials, real sends, real customer data. |
| Dependencies | 2.8E.1–2.8E.4; long-wait decision; approved AI-step shape. |
| Candidate models | Quotation result (or workflow checkpoint only); multicotizador credential reference (later). |
| Potential migrations | Additive if a quotation aggregate is approved; otherwise none. |
| Candidate permissions | `tenant.workflows.execution.start`, `tenant.ai.execution`, domain quotation permission (proposal). |
| Candidate capabilities | Reuse `workflows_execution`, `ai_execution`; no new capability. |
| Tests | A/B adapter isolation; duplicate request; timeout → uncertain; no resend; handover; deadline; missing field; injected document; output bound. |
| Acceptance | No second call for one request identity; uncertain never auto-resumed; A never uses B's adapter; result derived from persisted fields. |
| Blockers | Non-conversational AI execution; multiple AI steps; document step; long waits; multicotizador operation; field contract. |

---

## 7. Checkpoint 2.8E.6 — Security and acceptance

| Field | Contract |
| --- | --- |
| Objective | Adversarial verification and final technical acceptance of 2.8E. |
| Scope | Full two-tenant matrix, hostile fake provider, malicious documents, replay, revocation, deadline, handover, uncertain, retention dry-run; documentation. |
| Exclusions | Commercial enablement; independent review claim. |
| Dependencies | 2.8E.1–2.8E.5; inherited blockers. |
| Candidate models | None unless a verified defect requires an additive fix with its own review. |
| Potential migrations | None by default. |
| Candidate permissions | None new. |
| Candidate capabilities | None enabled. |
| Tests | All rows of `AI_CONVERSATIONAL_DOCUMENT_SECURITY_MATRIX.md`; regression of existing workflow/AI suites; upgrade path. |
| Acceptance | No open Critical/High defect without a documented blocker; every claimed guarantee has executable evidence; residual risks explicit; no gate enabled. |
| Blockers | `D-REVIEW`, `D-RET`, `D-REC`, `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`, `RB-CAPACITY`, `RB-WF-EVENTS`, `RB-WF-AUTONOMY`. |

---

## 8. Operational preparation

Effective wiring from 2.8D.5.1:

| Component | State |
| --- | --- |
| `WorkflowConsumerRuntime` | Single lifecycle owner; per-consumer interval; no overlap; fail closed |
| `WorkflowExecutionRunner` | Constructed by `worker.ts` only when the worker flag and capability gate are on |
| `AiExecutionWorker` | Same condition |
| `DurableAiExecutionDispatcher` | Passed to routes only when the AI worker is declared |
| `MessageMediaService` | Started by the worker for media archival |
| Default-off | `WORKFLOW_EXECUTION_WORKER_ENABLED`, `AI_EXECUTION_WORKER_ENABLED`, `TENANT_WORKFLOW_EXECUTION_ENABLED`, `TENANT_PRIVATE_AI_EXECUTION_ENABLED` all false by default |
| Shutdown | `stop()` clears timers and awaits in-flight cycles |
| Polling | Bounded interval 50–300000 ms |
| Heartbeat | Fenced lease renewal; never extends deadline |
| Recovery | Workflow and AI recovery paths exist; no deployment |

Additional future services: document extraction worker, OCR adapter process,
review API. They should have separate identities from the commercial workflow
worker where feasible (`RB-IDENTITY` remains open).

**Migration 97 upgrade:** mixed-version workers are incompatible because the old
`ON CONFLICT (tenant_id)` fails closed after the partition. A coordinated
consumer upgrade is mandatory. This plan does not deploy or migrate anything.

---

## 9. Privacy and retention classification

| Data class | Examples | Sensitivity | Required controls | Retention |
| --- | --- | --- | --- | --- |
| Messages | inbound/outbound text | High (personal) | Tenant scope, redacted logs, access permission | `D-RET` pending |
| Original files | PDF/image/audio | High | Private bucket, tenant prefix, signed short-lived access, hash | `D-RET` |
| Extracted text | OCR/native | High | Tenant scope, no full text in logs, hash | `D-RET` |
| Personal data | name, phone, VIN, address | High | Minimization, redaction, access context | `D-RET` |
| Structured results | quotation fields | High | Tenant scope, evidence, no cross-tenant cache | `D-RET` |
| Field evidence | page/span hash | Medium | Redacted, bounded | `D-RET` |
| Prompts / AI responses | prompt snapshot, model output | High | Existing `AiRun` fields; access permission | `D-RET` |
| Quotations | amount, provider ref | High | Tenant-owned, idempotent, no raw response | `D-RET` |
| Workflow checkpoints | step input/output | High | Bounded, hashes, tenant scope | `D-RET` |
| Receipts | effect identity/result hash | Medium | Append-only | `D-RET` |
| Audit | actor, action, target | Medium | Append-only, redacted | `D-RET` |

Controls required: minimization, encryption at rest/in transit (existing
infrastructure), contextual access (tenant + permission + capability),
redaction, retention, deletion, anti-replay evidence, human review for
ambiguous data. **No legal period is defined without approval.** `SEC-WF-04` and
`D-RET` remain pending.

---

## 10. Capabilities and permissions evaluation

| Need | Existing control | New control? |
| --- | --- | --- |
| Inbound AI | `ai_execution` + `tenant.ai.execution` + global gate | No; principal is the missing piece |
| Document processing | `messaging_media`, `ai_execution` | Maybe a review permission only |
| Extraction | `ai_execution` | No |
| Handover | ticket/conversation permissions | No |
| Conversational resume | `tenant.workflows.execution.resume` (manual) | No for manual; producer is server-side |
| Quotation | `workflows_execution`, domain permission | Domain permission only when the operation exists |

Least-control recommendation: add **nothing** until a concrete operation needs
it; then add one catalogue permission, never an automatic Owner grant. A
configuration permission is not execution authority; a capability is not a
permission.

---

## 11. Roadmap summary

| Checkpoint | Deliverable | Gate to proceed |
| --- | --- | --- |
| 2.8E.0 | Audit + architecture (this set) | Architecture acceptance |
| 2.8E.1 | Inbound candidate + binding | Approved resume policy + handover check |
| 2.8E.2 | Human control | Approved approval scope |
| 2.8E.3 | Document text/evidence | Approved parser + OCR + retention |
| 2.8E.4 | Structured extraction | Approved field contract |
| 2.8E.5 | Quotation DAG with fakes | Approved AI-step/long-wait/multicotizador changes |
| 2.8E.6 | Security acceptance | All blockers dispositioned |

---

## 12. Verdict F

**F. Preparation for Phase 2.8E.1: APPROVED WITH EXPLICIT CONDITIONS.**

Conditions: 2.8E.1 may start only as a design/test checkpoint with the
catalogue entry still blocked; it may not enable inbound AI, autonomous start or
any tenant. The handover revalidation and the two direct adversarial tests are
preconditions. No real document, provider or credential is used.

---

## 13. Checkpoint 2.8E.2 status (2026-12-14)

Implemented: a fail-closed control state machine over the existing fields, a
tenant-aware return-of-control route with audit and durable event, handover
containment for inbound and manual wait resume, a live control guard in AI
execution, a control check in `domain_tool` effects, assignment serialization,
and direct adversarial #9 evidence. No migration, permission, capability or
grant was added; all gates remain off. Approval remains design-only.

See `AI_PHASE_2.8E.2_ACCEPTANCE.md`. 2.8E.3 status follows.

## 14. Checkpoint 2.8E.3 status (2026-12-14)

The private document processing pipeline is implemented as durable, authorized,
bounded infrastructure with per-page evidence (migration 99). Native PDF
extraction and productive OCR remain blocked because no parser or OCR engine is
authorized; test adapters are explicitly fake and the production defaults are
`unavailable`. No gate, tenant, capability, permission or grant was enabled.
Structured extraction (2.8E.4) has not started. See
`AI_PHASE_2.8E.3_ACCEPTANCE.md`.

## Phase 2.8E.4 status (2026-12-14)

- E.4A parser/OCR evaluation: delivered as an evaluation and isolated-execution
  contract; **no dependency installed and no parser authorized**.
- E.4B structured extraction: implemented (schema registry, strict output
  parsing, evidence verification, deterministic validation, fake provider port,
  durable job/result/field/evidence persistence, minimal API, human
  confirmation). See `AI_PHASE_2.8E.4_ACCEPTANCE.md`.
- E.4C adversarial #18: DIRECT for the application boundary with a hostile fake
  provider.
- Phase 2.8E.5 was **not started**.

## Phase 2.8E.5 status

Phase 2.8E.5 (durable quotation case and workflow integration) is implemented
with synthetic fixtures and a fake adapter. Phase 2.8E.6 has not started. Real
multicotizador, real insurer APIs, browser automation, productive OCR/AI and
real credentials remain blocked.


## Phase 2.8E.6 status

Acceptance, security review and Phase 2.8F handoff documents were produced. Phase 2.8F has not started. See `AI_PHASE_2.8E.6_FINAL_ACCEPTANCE.md` and `AI_PHASE_2.8F_HANDOFF.md`.
