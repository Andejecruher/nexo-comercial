# Workflow Domain Tool Authorization (Phase 2.8D.3D)

Status: implemented behind the workflow effect runtime. Default-off.

## 1. One authorization boundary

`domain_tool` does not fabricate an `AiRun`, an `AiToolCall` or a message. It
requires:

- an admitted workflow execution and a claimed attempt (lease + attempt token);
- an actor with live tenant, user, membership, `workflows_execution` capability
  and the domain permissions of the operation;
- a tenant-owned, active `AiTool` whose `internal_key` is a recognized
  `TenantOperation`;
- input validated against the compiled tool schema and the operation's closed
  field allowlist;
- resource binding derived from a persisted inbound message;
- an unexpired execution deadline.

The permission table is shared with AI tool calls:
`services/authorization/domain-operation-permissions.ts`.

## 2. Resource binding

The workflow input must carry `sourceMessageId`. The runtime resolves:

```
message (tenant-owned, inbound)
  -> conversation (same tenant)
    -> citizen, communicationLine
```

`conversationId`, `citizenId` and `phone` supplied in the tool input are
compared with that binding. A mismatch is denied. A UUID proposed by a previous
step is never proof of access: it is only accepted when it equals the persisted
binding.

## 3. Adapter classification (explicit enablement)

| Operation | Class | Enabled in this checkpoint |
| --- | --- | --- |
| `validateNeighborhood` | contextual read | yes |
| `updateCitizenProfile` | local transactional mutation | yes |
| `tagCitizen` | local transactional mutation | yes |
| `closeTicket` | mutation + durable ticket event | yes |
| `closeConversation` | mutation + event + handover | yes |
| `assignDepartment` | mutation + event + handover | yes |
| `escalateToHuman` | mutation + event + handover | yes |
| `createCitizen` | creation contract | blocked |
| `confirmCitizenRegistration` | multi-effect registration | blocked |

Blocked operations stay blocked until an explicit contract exists. Historical
municipal operations are not silently promoted to commercial SaaS tools.
`external_tool`, private `sendMessage`, HTTP tools, browser automation and the
real multicotizador remain blocked.

## 4. Execution

The adapter runs inside the caller's transaction with repositories bound to it.
It never opens a nested transaction or a second `PrismaClient`. The model
cannot choose a tenant, actor or resource outside the binding.

## 5. Evidence

`workflow-ai-domain-effects.postgres.test.ts`: tenant-owned tool, authorized
mutation, receipt committed with the effect, crash adoption, incompatible
arguments and uncertain outcome. Foreign/unauthorized tool and permission cases
are enforced by the same SQL predicates documented in
`WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN.md`.

## Human control (2.8E.2)

Before a receipt is created, the effect transaction reads the bound
conversation's live control facts. If the state is not `automated` (human
attendance, handover marker, kill switch, closed, or inconsistent), the step
fails with `WORKFLOW_HUMAN_CONTROL_ACTIVE`; no receipt and no domain effect are
committed. The check is in the same transaction as the effect, not in the
caller and not in memory. A handover performed by an earlier step is therefore
effective for every later step.

Evidence: `conversational-ticket-binding.postgres.test.ts`,
`AI_HANDOVER_CONCURRENCY_AND_RECOVERY.md`.
