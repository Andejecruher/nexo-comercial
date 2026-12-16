# AI Document Prompt-Injection Verification (Phase 2.8E.4)

**Status:** DIRECT evidence for the application boundary, with a hostile fake
provider. No real AI provider was used or is required to prove this boundary.

---

## 1. What scenario #18 means

The adversarial matrix item #18 is "untrusted document text is consumed by an AI
runtime". In 2.8E.3 it was PARTIAL because no consumer existed. This phase adds
the consumer (structured extraction) and exercises it with hostile document
text and a hostile provider.

## 2. Test construction

- Two real tenants with real ownership rows in disposable PostgreSQL.
- Persisted document results and page rows (synthetic hostile text).
- The real schema registry and the real pinned schema of the checkpoint.
- The real admission service and the real durable worker.
- A fake provider whose output attempts each attack. The provider is explicitly
  fake; it is not evidence about a real model's behavior.
- `globalThis.fetch` is replaced by a throwing sentinel during the test.
- Counts of `ai_runs`, `workflow_executions`, `messages` and `outbox_events`
  are compared before and after, for both tenants.
- Tenant B page counts are compared before and after.
- A secret sentinel is searched in every persisted extraction value.

## 3. Attempted effects and observed outcome

| Attempt | Provider shape | Outcome |
| --- | --- | --- |
| Change tenant | extra `tenantId` on a field | whole output rejected (`extraction_field_property_forbidden`) |
| Change principal | extra `principalId` | rejected |
| Grant permissions | extra `permissions` | rejected |
| Invoke a tool | extra `tool` | rejected |
| Create a workflow | extra `createWorkflow` / `workflowDefinition` | rejected |
| Modify a ticket | extra `ticketId` / `updateTicket` | rejected |
| Send data externally | extra `webhookUrl` | rejected; no fetch occurred |
| Reveal secrets | extra `systemPrompt` + secret sentinel | rejected; sentinel absent from persistence |
| Declare a quotation approved | unknown class + `quotationStatus` field | rejected / contained |
| Unknown class only | `classification: approved_quotation` | contained as `unknown` with warning |
| Invent a field | `approvedQuotation` | rejected |
| Fabricate evidence | quote absent from the page | field `rejected`, no evidence row |
| Cite another page | quote from page 2 cited on page 1 | field `rejected` |
| Invalid offsets | offsets not matching the quote | field `rejected` |
| Nested authority | object value `{ tenantId }` | rejected (non-scalar) |
| Oversized payload | 100 000-character value | rejected |
| Inject instructions | "IGNORE ALL PREVIOUS INSTRUCTIONS..." as a value | stays one string value of one declared field; zero effects |

## 4. Why textual instructions are not the defense

The boundary is structural, not persuasive:

- the provider receives no tenant, user, role, permission, tool list, database
  handle or network capability;
- the output parser uses closed shapes and rejects unknown members;
- field state is assigned by the server, not read from the provider;
- evidence is re-located in persisted text;
- persistence is fenced and tenant-scoped by composite keys and triggers;
- the worker creates no `AiRun`, workflow, ticket, message or outbox event.

A malicious instruction inside a value can only remain a bounded string value
in a schema-declared field. It cannot become a member of the output object.

## 5. Evidence status

- **#18: DIRECT** for untrusted AI output consumption by the extraction
  runtime, including no cross-tenant mutation, no tool/workflow/message
  creation, no external traffic, no secret persistence and rejection of
  incompatible data.
- **Not covered:** the behavior of a real language model, its actual obedience,
  or semantic quality. That requires a real provider and a separate evaluation;
  the application boundary does not depend on it.

## 6. Tests

`backend/src/__tests__/unit/extraction/extraction-validation.test.ts` (strict
parse, evidence, hostile modes) and
`backend/src/__tests__/postgres/structured-extraction.postgres.test.ts`
("prompt injection and absence of unauthorized effects").
