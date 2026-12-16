# Quotation Case Ownership and Authorization

## Physical ownership

Ownership is enforced by the database, not by a service convention:

| Child | Composite foreign key |
| --- | --- |
| `quotation_cases` | `(tenant_id, citizen_id) -> citizens(citizen_tenant_id, id)` |
| `quotation_cases` | `(tenant_id, conversation_id) -> conversations(conversation_tenant_id, id)` |
| `quotation_case_documents` | `(tenant_id, case_id) -> quotation_cases(tenant_id, id)` |
| `quotation_case_documents` | `(tenant_id, attachment_id) -> attachments(tenant_id, id)` |
| `quotation_case_documents` | `(tenant_id, processing_result_id) -> document_processing_results(tenant_id, id)` |
| `quotation_case_documents` | `(tenant_id, extraction_result_id) -> structured_extraction_results(tenant_id, id)` |
| `quotation_case_fields` | `(tenant_id, case_id) -> quotation_cases(tenant_id, id)` |
| `quotation_case_fields` | `(tenant_id, source_extraction_result_id) -> structured_extraction_results(tenant_id, id)` |
| `quotation_case_fields` | `(tenant_id, source_extraction_field_id) -> structured_extraction_fields(tenant_id, id)` |
| `quotation_requests` | `(tenant_id, case_id) -> quotation_cases(tenant_id, id)` |
| `quotation_results` | `(tenant_id, request_id) -> quotation_requests(tenant_id, id)` |
| `quotation_case_workflows` | `(tenant_id, execution_id) -> workflow_executions(tenant_id, id)` |

A UUID from another tenant therefore cannot be inserted even by direct SQL. The
PostgreSQL suite proves this with a raw insert.

## Additional database guards

- A linked processing result must belong to the linked attachment and its job
  must be `succeeded`.
- A linked structured extraction must belong to the same attachment and
  processing result, with a `succeeded` or `partial` result.
- A consolidated field cannot cite an extraction result that is not linked to
  the same case.
- Field source columns are immutable after creation.
- A request can only be inserted while its case is `quoting`.
- A result must match its request's case, status and adapter.
- Commercial events and results are append-only.

## HTTP authority chain

```
JWT -> active session -> TenantContext -> membership
    -> tenant.messaging.read AND tenant.ai.execution
    -> ai_execution capability -> quotation gate -> owned case
    -> valid state -> deterministic readiness -> durable request
```

The service rebuilds authority from the verified context on every method. A body
never names a tenant, actor, permission or capability. A foreign case returns
`404 QUOTATION_CASE_NOT_FOUND`, indistinguishable from a missing one.

## Permissions and capabilities

Phase 2.8E.5 adds **no** permission and **no** tenant capability. It reuses:

- `tenant.messaging.read` and `tenant.ai.execution` for the HTTP surface;
- the `ai_execution` capability for manual case operations;
- the `workflows_execution` capability for any workflow-driven operation.

The Owner role is not granted anything automatically. New gates default off:

- `TENANT_QUOTATION_CASES_ENABLED`
- `QUOTATION_SIMULATED_ADAPTER_ENABLED`
- `QUOTATION_REQUEST_WORKER_ENABLED`

## Workflow domain operations

Three operations extend the existing closed catalogue:

| Operation | Effect class | Required permission |
| --- | --- | --- |
| `readQuotationCase` | read | `tenant.messaging.read` |
| `updateQuotationCaseField` | mutation | `tenant.ai.execution` |
| `requestSimulatedQuotation` | mutation | `tenant.ai.execution` |

The workflow engine separately requires the `workflows_execution` capability,
an active membership, the actor's live permissions and automated conversational
control. The adapter additionally requires the case to belong to the execution's
tenant, conversation and citizen binding. A `domain_tool` step cannot confirm a
field: it writes `operator_entered`, so it can never manufacture readiness by
itself.
