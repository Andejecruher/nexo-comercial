# Workflow Phase 2.8E Handoff

**Status:** Phase 2.8E was **not started**. This document records what 2.8E may
build on and what it must not assume.

## 1. What 2.8D leaves behind

| Capability | State |
| --- | --- |
| Tenant-owned workflow definitions and immutable published versions | Implemented (migration 92) |
| Durable execution, steps, attempts, claims, leases, fencing, checkpoints | Implemented (migration 93) |
| AI step with durable dispatch and a fenced worker heartbeat | Implemented (migrations 94–95) |
| Domain tool effects with durable receipts and `uncertain` terminal state | Implemented (migration 95) |
| Durable waits, closed event catalogue, event inbox, authorized resume, expiry, cancellation | Implemented (migration 96) |
| Autonomous triggers | **Blocked** (`RB-WF-AUTONOMY`) |
| Inbound provider event producer | **Blocked** (catalogue entry `conversation.message_received` is `blocked`) |
| Deployed workflow/AI worker | **Not deployed**; consumers are now wired behind default-off gates (2.8D.5.1) |
| Administrative reconciliation of uncertain effects | **Not implemented** |
| Cross-class cursor partition | **Implemented** in 2.8D.5.1 (migration 97; `(tenant_id, work_class)`) |
| Retention/legal periods | **Not approved** |

## 2. Event catalogue: what remains for 2.8E

Implemented and enabled:

- `customer.information_provided` (`manual_resume`, resource `conversation`).

Recognized but blocked:

- `conversation.message_received` (`inbound_provider`). No producer is wired;
  the inbound path must not start a workflow by itself.

Still absent (no row, by design):

- Any autonomous/automation event type. Adding one requires an approved
  trigger policy, approval evidence, separation of duties and revocation
  semantics first.

The catalogue must not be widened merely to close `RB-WF-EVENTS`.

## 3. Distinctions 2.8E must preserve

- **Resume** of an existing execution is not **start** of a new one.
- **Parent-child coordination** (AI step inside a workflow) is not a second
  workflow admission.
- An event is transport evidence, never authority: the tenant, principal,
  resource and permission are revalidated at resume.
- A workflow cannot create an autonomous execution from a tool result or a
  model output.

## 4. Required decisions before 2.8E enables anything

1. Autonomous trigger policy schema, approver and revocation (Product +
   Architecture + Security).
2. Whether inbound provider messages may ever resume/start workflows, and with
   which principal.
3. Administrative reconciliation contract for `uncertain` effects, with
   evidence requirements and audit (not a universal "mark delivered").
4. Legal retention periods per data class.
5. ~~Cross-class cursor partition or an accepted fairness bound.~~ Closed in
   2.8D.5.1: the cursor is partitioned by work class.
6. Production capacity and limits.
7. Independent security review.
8. Deployment of real consumers with separate identities (the wiring exists;
   no process is deployed).

## 5. Explicit non-authorization

No tenant, bot, workflow, trigger, messaging capability, external tool, private
AI provider, automation or commercial process is enabled by the 2.8D.5
acceptance. Technical acceptance of the engine is not commercial authorization.
Phase 2.8E must obtain its own scope, gates and approvals.

<!-- phase-2.8e.0 -->
## Phase 2.8E.0 architecture checkpoint (2026-12-14)

Status: audit and architecture only. No code, schema, migration, permission,
capability or gate changed. **Phase 2.8E.1 was not started.**

- Effective state: `AI_CONVERSATIONAL_INTEGRATION_AUDIT.md`.
- Inbound event/resume: `AI_INBOUND_WORKFLOW_RESUME_DESIGN.md`.
- Handover/human control: `AI_HANDOVER_AND_HUMAN_CONTROL_DESIGN.md`.
- Documents: `AI_PRIVATE_DOCUMENT_PIPELINE_ARCHITECTURE.md` and
  `AI_STRUCTURED_DOCUMENT_EXTRACTION_CONTRACT.md`.
- Quotation reference: `AI_DOCUMENT_QUOTATION_WORKFLOW_DESIGN.md`.
- Security: `AI_CONVERSATIONAL_DOCUMENT_SECURITY_MATRIX.md`.
- Plan and verdicts: `AI_PHASE_2.8E_IMPLEMENTATION_PLAN.md`,
  `AI_PHASE_2.8E.0_ARCHITECTURE_ACCEPTANCE.md`; ADR-008 is Proposed.

Confirmed constraints: `conversation.message_received` stays blocked; inbound
events may only resume an existing execution after revalidation, never start
one; `human_initiated` remains the only workflow principal; the tenant inbound
AI turn is explicitly blocked; a document is data, never authority; waits are
capped by the execution deadline (900 s default, 3600 s max).

Verdicts: A/C/D/E/F approved as design with explicit conditions; G commercial
authorization blocked by insufficient evidence. No decision in the acceptance
register is approved by this checkpoint.
