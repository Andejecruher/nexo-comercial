# AI Document Quotation Workflow Design (Phase 2.8E.0)

**Status:** design only. No workflow is created, published or executed. No
multicotizador exists. No real document, credential or quotation was used.
**Companions:** `AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md`,
`AI_STRUCTURED_DOCUMENT_EXTRACTION_CONTRACT.md`,
`AI_PRIVATE_DOCUMENT_PIPELINE_ARCHITECTURE.md`.

---

## 1. Reference case

A customer sends a vehicle-related document through WhatsApp; the system
extracts bounded fields, asks for what is missing, and prepares data for a
future multicotizador. The quotation is not a contract, a policy, a payment or
an issuance.

The insurance field list below is a **candidate** derived from the general
shape of a vehicle insurance quotation. It must be confirmed with the real
multicotizador requirements. No catalogue, provider identifier or rule is
invented.

---

## 2. Candidate data contract

### 2.1 From the document (candidate values)

| Group | Field | Type | Source | Notes |
| --- | --- | --- | --- | --- |
| Vehicle | make | enum | document | Pinned brand catalogue |
| Vehicle | model | enum/string | document | Must belong to make |
| Vehicle | year | integer | document | Range-checked |
| Vehicle | version/trim | enum/string | document | Ambiguous if several match |
| Vehicle | VIN | string | document | Format + checksum if available; never used as authorization |
| Vehicle | plate | string | document | Optional |
| Vehicle | invoice value | money | invoice | Only when the document is an invoice |
| Location | postal code | string | document/user | May be on the policy
| Location | state | enum | document/user | Catalogue |
| Location | municipality | enum | document/user | Must belong to state |
| Person | person type | enum | document | `individual` / `legal_entity` candidate |
| Person | name | string | document | Minimize; do not send to model unless needed |
| Driver | driver age / birth date | date | user or document | Prefer asking the user |
| Driver | driver license years | integer | user | Not reliably in a document |
| Usage | private use | boolean | user | Document may not state it |
| Equipment | adaptations / special equipment | list | document/user | Confirm with user |

### 2.2 Must be confirmed by the customer

- driver data (age or birth date, license seniority);
- use of the vehicle (private/commercial);
- postal code / municipality if not unambiguous from the document;
- adaptations or special equipment;
- the invoice value when the document is not a valid invoice;
- any field marked `ambiguous` or `contradictory`.

### 2.3 Minimization

Do not extract CURP, voter key, full address, GPS metadata, or unrelated family
data. Identification documents are classified but their data is read only for
the fields the quotation needs. Raw document text is not sent to the provider
unless its contract explicitly requires it and a data-processing basis exists.

---

## 3. Conceptual DAG

```mermaid
flowchart TD
  V[validate_input] --> X[ai_execution: extract + validate]
  X --> T[transform_data: build field report]
  T --> C{condition: missing or ambiguous?}
  C -->|yes| Q[transform_data: build question]
  Q --> W[wait_for_event: customer answer]
  W --> T2[transform_data: merge answer]
  T2 --> C2{condition: complete?}
  C2 -->|no| Q
  C2 -->|yes| DT[domain_tool: fake quote adapter]
  C -->|no| DT
  DT --> F[finish]
```

Mapping to the existing closed step types:

| Node | Existing type | Feasibility today |
| --- | --- | --- |
| validate_input | `validate_input` | EX; must be the start step |
| extract + validate | `ai_execution` | PA; conversational AI only, requires `sourceMessageId`, one per workflow |
| field report | `transform_data` | EX; closed operation set |
| missing? | `condition` | EX |
| question | `transform_data` or `domain_tool` | transform builds text; sending needs authorization |
| customer answer | `wait_for_event` | EX for manual resume; inbound provider blocked |
| merge answer | `transform_data` | EX |
| quote | `domain_tool` | BL; `TenantOperation` is closed and has no multicotizador operation |
| finish | `finish` | EX |

---

## 4. Incompatibilities with the MVP (must be approved)

1. **One AI step per workflow.** `UNIQUE(source_message_id)` on `AiRun` and the
   graph validator's `maxAiExecutionSteps = 1` prevent separate extraction,
   validation and question-generation AI steps. A document workflow needs either
   one combined AI step or an approved multi-step change.
2. **Conversational AI execution only.** `ai_execution` requires a tenant-owned
   inbound source message and a conversational agent/topic/prompt. A
   document-centric, non-conversational extraction run is not representable.
3. **No document step.** There is no `document_extraction` step type; extraction
   cannot be expressed in the DAG without a new step type or an AI step that
   reads the attachment (it cannot today).
4. **Attachment is not an AI binding.** The AI binding is message →
   conversation → citizen/line; the attachment must be added explicitly.
5. **Absolute deadline.** Default 15 minutes, maximum 1 hour. A customer may
   answer hours or days later.
6. **Wait is capped by the deadline.** `WorkflowWait.expires_at =
   min(wait timeout, execution deadline)`, so a long wait cannot exist today.
7. **No inbound event producer.** `conversation.message_received` is blocked.
8. **No multicotizador operation.** `TenantOperation` is a closed list; adding
   one is a code change with its own authorization and receipt.
9. **No quotation persistence model.** Results would live only in workflow
   output/checkpoint today.
10. **No approval contract.** Irreversible effects need one.

Any change to 1, 2, 3, 6 or 8 is an architectural change requiring explicit
approval, not a silent extension in a later checkpoint.

---

## 5. Preserved invariants

- One `ai_execution` step in the MVP; `UNIQUE(source_message_id)` is not weakened.
- Immutable published version; execution pins version + digest.
- Resource binding from persisted rows, never from model/document output.
- Deadline and budget persisted at admission, never reset by resume/recovery.
- Checkpoints and receipts; a confirmed effect is adopted, never repeated.
- Authorized resume only, under the original principal's revalidated authority.
- No fictitious message, citizen or conversation is created.
- `uncertain` is terminal for automation and requires an operator.

---

## 6. Multicotizador adapter contract (future)

This is a contract shape, not an implementation. Nothing is known about the real
provider; no endpoint, field or credential is invented.

```
MulticotizadorInput {
  requestIdentity: uuid          // persisted before the call
  tenantId:        uuid          // from execution, never the model
  quoteRequest:    QuoteRequest  // validated fields only
  schemaVersion:   string
  correlationId:   uuid
}

QuoteRequest {
  vehicle:  { make, model, year, version, vin?, plate? }
  location: { postalCode, state, municipality }
  person:   { type }             // minimal
  driver?:  { age?, licenseYears? }
  usage?:   private | commercial
  equipment?: string[]
  invoiceValue?: { amountMinor, currency }
}

MulticotizadorResult {
  status: succeeded | failed | rejected | timeout | uncertain
  providerReference?: string
  quotedAt?: timestamp
  currency?: string
  amountMinor?: integer
  validity?: { from, to }
  rawResponseHash?: sha256
  errorClass?: string
  retriable?: boolean
}
```

Adapter rules:

1. One tenant-owned credential, resolved server-side; no global fallback.
2. Closed input schema derived from the real provider contract.
3. Persist intent + input hash + idempotency key **before** the call.
4. Attempt token fences late writers.
5. A timeout is not a failure proof: without a provider reference the result is
   `uncertain`, never auto-resent.
6. Provider response is untrusted: validate types, ranges, currency, identifiers.
7. Read (quote) and irreversible (accept/issue) are separate operations.
8. Respect tenant and provider rate/concurrency limits.
9. No cross-tenant credential, session or cached quotation.
10. The model may propose data; it cannot approve, alter tenant or choose key.

### 6.1 Fake adapter for 2.8E.5

The fake adapter must be deterministic and tenant-aware:

- fixed fixtures per tenant (A and B produce different amounts);
- configurable `succeeded`, `failed`, `timeout`, `uncertain`;
- records the input hash and idempotency key it received;
- refuses a credential/tenant mismatch;
- never performs network I/O;
- exposes whether it was called twice for the same request identity.

Real external effects belong to a later phase.

---

## 7. Missing information and long waits

### 7.1 Missing information

- The field report lists `missing | ambiguous | contradictory`.
- A question is an outbound messaging effect with its own authorization.
- A wait is created only if an inbound answer is expected and a schema exists.
- A later message satisfies the wait only if conversation, schema and time
  window match (see `AI_INBOUND_WORKFLOW_RESUME_DESIGN.md`).
- One wait per logical step; one event per consumption.

### 7.2 Long waits

Current distinctions:

| Concept | Current behavior |
| --- | --- |
| Lease | 5–300 s, renewed by a fenced heartbeat; never extends deadline |
| Active processing time | bounded by step lease and execution deadline |
| Step deadline | execution deadline |
| Wait expiration | `min(wait timeout, execution deadline)` |
| Workflow lifetime | default 900 s, max 3600 s |
| Accumulated budget | attempts, 8 model iterations / 8 tool calls per AI child, output bytes; not reset by resume |

Alternatives (none implemented):

- **A. Short-lived workflow + re-open on answer.** The workflow finishes or parks; the answer starts a *new* human-authorized workflow with a reference to the prior extraction. Pros: no deadline change. Cons: loses the wait identity; needs an idempotent re-link and a new admission authority.
- **B. Separate durable "case" object.** A long-lived, tenant-owned case holds state; workflows are short segments. Pros: matches hours/days reality. Cons: new aggregate, new model, new authority.
- **C. Extend the deadline for waits only.** Rejected as proposed: it would let a wait outlive the execution and contradict the current invariant; it also risks indefinite workflow lifetime.
- **D. Wait outside the workflow (messaging/ticket state).** The conversation stores the pending question; the next message resumes a new execution. Pros: reuses existing durable messaging. Cons: no workflow wait evidence unless linked.

Recommendation: evaluate **A** first for 2.8E.1 (smallest change), and **B** only if product requires continuous case state. Do not extend deadlines during resume.

---

## 8. Test plan (2.8E.5, future)

- Fake adapter A/B isolation; no B credential in A.
- Document A never reaches B.
- Missing field asks once; a mismatched message does not resume.
- Duplicate customer message consumes one event, not two.
- `uncertain` is not auto-resent; a second call with the same request identity is not made.
- Handover before the quote stops new steps.
- Deadline expiry during a wait marks the wait expired; no resume after deadline.
- Injected document text cannot select the adapter, tenant or amount.
- A model-claimed value never exceeds the stored extraction.
- Final output is bounded and contains no raw document text.

---

## 9. Verdict E

**E. Quotation workflow design: APPROVED AS DESIGN WITH CONDITIONS.**

Conditions: the field contract is provisional until the real multicotizador
requirements are known; the workflow cannot be implemented in the MVP without
an approved decision on non-conversational AI execution, document binding,
long waits and a multicotizador operation; no real effect is enabled.

## Phase 2.8E.4 boundary update (2026-12-14)

A structured extraction result is now a safe reference for a future workflow
step: result id, tenant scope, schema id/version/digest, source content hash,
status and the authorized field projection. Binary documents and unlimited
page text are **not** transported through the DAG.

No new workflow step type was added and the complete quotation case is not
implemented. A later `WorkflowWait` may bind one missing field to the
conversation, but it must still match the wait resource, schema and temporal
window; any later message is not automatically the answer. Confirming a field
does not approve a commercial operation.

## Phase 2.8E.5 implementation status

The design is implemented for the synthetic reference flow: a durable case
aggregate, verified document references, deterministic readiness, three
quotation domain operations, existing `WorkflowWait` resume, and a durable
simulated quotation request. See `AI_QUOTATION_WORKFLOW_INTEGRATION.md` and
`AI_PHASE_2.8E.5_ACCEPTANCE.md`. Real multicotizador integration remains out of
scope.
