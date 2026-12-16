# Workflow Trigger Boundary and Autonomy (Phase 2.8D.4)

Status: resume implemented; every autonomous trigger remains blocked.

## 1. Three different decisions

| Class | Question | 2.8D.4 |
| --- | --- | --- |
| A. Start a new execution | Should a new run exist? | Not implemented for autonomous producers. `manual` human start already exists. |
| B. Resume an existing execution | May this admitted run continue from an event? | Implemented for a durable `WorkflowWait` under revalidated authority. |
| C. Parent-child coordination | May a workflow step observe a child? | Already implemented for `AiRun` (`waiting` + `settleAiChild`). |

A wait is **not** a trigger. The existence of a `WorkflowWait` never authorizes
starting a new workflow, never creates an execution and never enables a bot.

## 2. What is closed today

- `WorkflowExecution.triggerIdentity` is `manual`; `principal_kind` is
  `human_initiated` only.
- `inbound_provider`, `automation` and `platform_maintenance` are recognised
  principal kinds in the architecture and remain unavailable as commercial
  workflow principals.
- `conversation.message_received` is admissible as a wait/event candidate since
  2.8E.1, but its producer gate
  (`WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED`) is off by default and it has no
  manual resume. It can only satisfy an already admitted wait; it is still not
  a trigger.
- There is no scheduled trigger, no domain-event subscription and no generic
  webhook.
- No tenant capability, workflow, bot or line is enabled by migration 96 or 98.
  Migration 98 changes only one catalogue data row.

## 3. Requirements for a future autonomous policy

A persisted policy (ADR-007 / trigger policy design) must be an explicit,
versioned, revocable artifact, not a role snapshot:

tenant, workflow version, agent, trigger kind and bounded selector, allowed
operations, allowed resources, limits, state (`draft`/`published`/`suspended`/
`revoked`), valid-from/until, version, approver, approval evidence,
created-by/published-by, and revocation evidence.

Effective authorization is the intersection:

`policy envelope ∩ tenant state ∩ version state ∩ resource state ∩ capability ∩
gate ∩ operation permission of the principal`

Approval-time authority and runtime authority are different: a policy is a
revocable delegation, not an indefinite inheritance of the creator's
permissions. No autonomous grant is implemented without an explicit product
decision. No fake user executes an automation. No parallel RBAC is introduced.

## 4. Blocking condition

`RB-WF-AUTONOMY` stays blocked until the policy schema, approval workflow,
separation of duties, revocation semantics, two-tenant adversarial matrix and a
product decision on which triggers are commercially allowed are approved and
tested.

## 5. Future WhatsApp integration

`AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md` describes the intended flow:

1. the customer provides information;
2. the workflow validates the fields;
3. missing data is detected;
4. a wait is registered;
5. an authenticated message is received;
6. tenant, conversation and line are verified;
7. the required content is validated;
8. the execution resumes.

Only steps 3-4 and 7-8 exist in this checkpoint with synthetic events; 2.8E.1
adds step 6 (tenant, conversation and line verified from persisted rows) for an
already persisted inbound message. Sending WhatsApp, private inbound agents,
real PDFs and multiquoters remain blocked. A later message does not belong to
the wait automatically: it must match the bound conversation and the wait
schema, and human control must have been released.
