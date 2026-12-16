# Commercial Authorization Boundary Review (Phase 2.8E.6)

Scope: effective authority of the conversational, document, extraction and
quotation surfaces. Evidence: source inspection of the wired routes and
services plus the PostgreSQL HTTP-chain suites. No grant, permission,
capability, tenant or provider was created or enabled by this review.

## 1. Effective authority chain

Every tenant HTTP surface in scope runs, in order:

```
JWT -> active session -> TenantContext -> membership -> permission(s)
    -> capability -> gate -> owned resource -> state -> operation
```

- `backend/src/routes/tenant-documents.routes.ts`
- `backend/src/routes/tenant-quotations.routes.ts`
- `backend/src/routes/tenant-messaging.routes.ts`
- `backend/src/middlewares/tenant-context.middleware.ts`

`resolveTenantContext` derives the tenant from the authenticated membership,
never from the body, query or path. There is no route that accepts a
`tenantId`, `userId`, `principal` or `actor` from the client for authorization.

## 2. Operation matrix

| Operation | Permission(s) | Capability | Gate | Resource check |
| --- | --- | --- | --- | --- |
| Read conversation / messages | `tenant.messaging.read` | `messaging_read` | - | tenant-scoped query |
| Handover / assign / release / status | `tenant.conversations.manage` | `messaging_read` | - | conversation of tenant |
| Download attachment content | `tenant.messaging.read` | `messaging_media` | - | attachment + message + conversation + storage namespace |
| Admit document processing | `tenant.messaging.read` + `tenant.ai.execution` | `messaging_media` | `TENANT_DOCUMENT_PROCESSING_ENABLED` + consumer | owned attachment |
| Read / cancel document job | both permissions | - | - | tenant-scoped job |
| Admit structured extraction | both permissions | `messaging_media` | `TENANT_STRUCTURED_EXTRACTION_ENABLED` + consumer | owned succeeded result |
| Read / cancel extraction | both permissions | - | - | tenant-scoped job |
| Confirm extraction field | both permissions | - | - | owned result + field |
| Create / read / update quotation case | both permissions (`manage` for writes) | `ai_execution` for writes | `TENANT_QUOTATION_CASES_ENABLED` | owned case |
| Request simulated quotation | both permissions | `ai_execution` | case gate + `QUOTATION_SIMULATED_ADAPTER_ENABLED` + consumer + automated control | ready owned case |
| Read request / result | both permissions | - | - | request/case of tenant |
| Workflow domain tool | `TENANT_OPERATION_PERMISSIONS` entry | `ai_execution` (AI step) | workflow + tenant gates | execution-bound |

Source: `backend/src/services/authorization/domain-operation-permissions.ts`
adds `readQuotationCase: ['tenant.messaging.read']`,
`updateQuotationCaseField: ['tenant.ai.execution']` and
`requestSimulatedQuotation: ['tenant.ai.execution']`. No new slug was created.

## 3. Read is not write

`assertReadAuthority` accepts only `tenant.messaging.read` + `tenant.ai.execution`
and an active tenant. Every mutation calls `assertManageAuthority`, which first
requires read authority and then adds `ai_execution` capability and the
relevant server gate. Therefore:

- A read permission alone cannot admit, confirm, update or request.
- `tenant.ai.execution` alone cannot even read: both slugs are required.
- A capability is availability, not authorization: it never substitutes for a
  permission, and a permission never turns a capability on.
- A disabled gate returns 503 (`*_DISABLED`, `EXECUTION_CONSUMER_UNAVAILABLE`),
  not a partial operation.

## 4. AI execution is not unlimited commercial authority

Executing an AI step grants no authority over a commercial case beyond the
specific operation:

- `QuotationService` re-checks tenant status, both permissions, the
  `ai_execution` capability and the quotation gate on every call.
- `requestQuotation` re-evaluates deterministic readiness and conversational
  control, pins an input snapshot and a request hash, and only then creates a
  durable request. It never calls a provider inline.
- A workflow `domain_tool` is bound to its execution and to the permission
  catalogue; a step output cannot substitute a resource.
- Human field confirmation (`confirmField`) writes decision columns only. It
  starts no quotation, workflow or tool; a later quotation must pass the whole
  chain again.
- Confirming a field, updating a case, requesting a quotation, approving a
  commercial operation and delivering a real offer are five distinct acts;
  only the first three exist, and the last two are blocked.

## 5. Workflow and conversational authority

- `WorkflowWait` resume revalidates the original principal, capability, gate
  and human-control state at consumption time (`inbound-workflow-resume`
  suite). Producing an event never transfers authority.
- Handover: a human-owned conversation blocks automated quotation and
  automated workflow effects; manual authorized edits remain possible.
- Replying or releasing control does not reactivate a workflow by itself.

## 6. Rollout requirement

The current surfaces reuse `tenant.messaging.read`, `tenant.ai.execution`,
`messaging_media` and `workflows_execution`. That reuse is acceptable for this
non-commercial phase because every gate is off and no real effect exists. For a
commercial rollout, **separating document-processing and commercial-quotation
permissions from generic messaging read / AI execution should be treated as a
rollout requirement**, evaluated before any tenant is enabled. This review does
not create those permissions.

## 7. Non-grants

- No permission was granted to any role, user or tenant.
- No capability row was enabled.
- No tenant, agent, bot, workflow or provider was enabled.
- The Owner role gains nothing automatically.

## 8. Verdict

**APPROVED WITH EXPLICIT CONDITIONS** for the non-commercial boundary: the
authority chain is layered and fail-closed, read does not imply write, and AI
execution does not imply commercial authority. Conditions: all gates stay
default-off; permission separation is a rollout requirement; real providers
remain blocked.

---

## Phase 2.8F.4 status (2026-12-15)

Phase 2.8F.4 resolves uncertain holds with evidence but does not implement commercial authorization. RB-LIMITS and D-REC remain open; commercial authorization stays blocked.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.
