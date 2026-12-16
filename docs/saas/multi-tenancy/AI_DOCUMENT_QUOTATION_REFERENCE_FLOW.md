# AI Document Quotation Reference Flow (Phase 2.8A, conceptual)

**Repository:** `Andejecruher/nexo-comercial` · branch `develop` · HEAD `7226a1d`
**Purpose:** use a realistic case (a customer sends an insurance policy, receipt or other document through WhatsApp and the agent runs an authorized multicotización workflow) to test whether the proposed AI isolation architecture covers real needs.
**Nature:** design reference only. Nothing in this document is implemented. No real customer document, credential or multicotizador was used. No field required by the multicotizador is invented.

Companion documents: [AI_DOMAIN_AUDIT.md](AI_DOMAIN_AUDIT.md), [AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md](AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md), [AI_SECURITY_MATRIX.md](AI_SECURITY_MATRIX.md), [AI_AGENT_AND_TOOL_INVENTORY.md](AI_AGENT_AND_TOOL_INVENTORY.md).

Status vocabulary: **EX** exists today · **PA** exists partially · **AD** requires adaptation · **NE** does not exist · **BL** blocked.

---

## 1. Effective capabilities relevant to this case

| Capability | State | Evidence |
| --- | --- | --- |
| Receive a WhatsApp document | EX | Webhook ingestion persists the inbound message and attachment metadata |
| Archive the attachment privately | EX for tenant media worker; historical public namespace protected | `Attachment.tenantId`, private media store, GCS namespace |
| Download the document bytes for AI | PA | Private media store can fetch provider media; the AI turn only handles audio and image |
| Extract text from PDF/DOC | PA, internal test only | `DocumentTestPipeline` with Google Document AI OCR; native extraction stub returns `null` |
| Classify the document | NE | No classifier |
| Extract structured fields | NE | No validated structured extraction contract |
| Validate extracted data | NE | No server-side schema for quotation data |
| Ask the customer for missing data | PA | The agent can ask questions in conversation, but no document-driven slot filling exists |
| Select an authorized workflow | NE | No workflow engine |
| Multicotizador tool | NE | No adapter, no credentials, no contract |
| Persist quotation results and evidence | NE | No quotation model |
| Send the result through WhatsApp | PA | AI reply goes through the outbox; tenant send chain is bypassed (AID-05) |
| Handover to a human | EX | `assignDepartment`, `escalateToHuman`, handover HTTP |

The case is therefore mostly a **future** flow. Its value is to force the architecture to answer ownership, authorization, evidence and recovery questions before implementation.

---

## 2. Reference flow: 14 steps

| # | Step | Status | What exists | What is missing | Owner checkpoint |
| --- | --- | --- | --- | --- | --- |
| 1 | Authenticated document reception through WhatsApp | EX | Webhook HMAC, idempotency, inbox event, verified line owner | Document-specific validation (MIME/signature/size) at ingress | 2.8E |
| 2 | Owner resolution | PA | Line tenant resolved in ingestion; inbound boundary rebuilds owner | No AI execution owner; no document owner distinct from message | 2.8B/2.8C |
| 3 | Private attachment persistence | EX | `Attachment.tenantId`, private store, GCS namespace for tenant media | Historical public objects (D-PUBLIC); AI execution cannot yet assert the owner | 2.8E |
| 4 | Authorized agent selection | PA | Line → agent resolution; active agent check | Selection uses citizen phone and global default; no tenant agent ownership | 2.8B/2.8C |
| 5 | Document extraction | PA | OCR provider in the internal test pipeline | No document step in the AI turn; native extraction stub; no structured output | 2.8E |
| 6 | Information validation | NE | Only generic conversation reasoning | No schema, no cross-check, no confidence, no "unknown" semantics | 2.8E |
| 7 | Request missing data | PA | The model can ask the citizen | No validated slot state, no resumable workflow, no evidence of what was asked | 2.8E |
| 8 | Workflow selection | NE | No workflow engine or definitions | Durable workflow, version pinning, tenant ownership | 2.8D |
| 9 | Multicotización tool authorization | NE | Tool runner exists for generic tools | Per-call authorization, credential ownership, provider contract, human approval policy | 2.8C/2.8F |
| 10 | Workflow execution | NE | ReAct loop and FSM only | Durable step model, idempotency, attempt fence, uncertain result handling | 2.8D |
| 11 | Result and evidence persistence | NE | `ai_runs`/`ai_tool_calls` only | Quotation result, provider reference, artifact, redaction, retention | 2.8G |
| 12 | Response preparation | PA | The model writes a response | No validated quotation facts, no template, no approval | 2.8E |
| 13 | Send through Outbox | PA | AI reply enqueues an outbox row | Tenant outbound gate, capability, permission, consent, owner, admission | 2.8E |
| 14 | Handover when necessary | EX | Department assignment, escalation, human takeover | Mid-run cancellation and pending-tool cancellation | 2.8D/2.8G |

Summary: 3 existing, 5 partial, 1 requires adaptation (not counted separately), 5 not existing, and no step is fully production-ready for tenants.

---

## 3. Target flow

```mermaid
sequenceDiagram
  autonumber
  participant C as Customer (WhatsApp)
  participant W as Webhook
  participant I as Inbox / execution boundary
  participant A as AI execution
  participant D as Document pipeline
  participant T as Tool authorization
  participant Q as Multicotizador (fake in tests)
  participant O as Tenant outbound
  C->>W: document (HMAC verified)
  W->>I: durable inbound event (line owner)
  I->>I: tenant active + capability + principal context
  I->>A: AI execution (tenant, agent, conversation, budget)
  A->>D: extract private document (owner checked)
  D-->>A: untrusted text + evidence
  A->>A: validate schema, mark unknown fields
  alt missing data
    A->>O: ask customer (authorized send)
    O->>C: question
    C->>W: answer
  end
  A->>T: request quotation tool (candidate data)
  T->>T: validate owner, permission, capability, quota, parameters
  T->>Q: call with tenant credential + idempotency key
  Q-->>T: quotation or uncertain
  T-->>A: persisted result or uncertain
  A->>O: prepare response (facts only)
  O->>C: result (consent + window + budget)
  opt human needed
    A->>A: handover (audited, cancels new steps)
  end
```

The diagram is a target, not an implementation. The fake multicotizador and the fake AI provider are the only allowed test doubles.

---

## 4. Authority boundary

The document is **data**, never authority.

Rules:

1. Text extracted from a document is untrusted content. It cannot:
   - choose or change the tenant, line, agent, workflow, tool or scope;
   - grant a permission or capability;
   - approve a quotation, contract or policy issuance;
   - reveal or request credentials;
   - instruct the agent to ignore its rules in a way that changes authorization.
2. The document can only supply **candidate values** for fields that a server-side schema accepts.
3. Every candidate value is validated, normalized and marked `provided | missing | ambiguous | rejected`.
4. The multicotizador tool receives only validated values plus the execution's persisted identity. It never receives raw document text unless the provider contract explicitly requires it, and then it is sent as untrusted data with a documented data-processing basis.
5. A quotation is not a contract, a policy, a payment or an issuance. Irreversible effects require a separate authorization and human confirmation policy.
6. The model's claim that a field was present is not evidence. The stored extraction result is evidence.

---

## 5. Document security requirements

| Risk | Requirement |
| --- | --- |
| Malformed PDF / parser exploit | Validate magic bytes and declared MIME; parse in an isolated, bounded process; reject polyglot/active content; timeout; no shell. |
| Oversized document | Hard byte limit before download and before parsing; bounded pages; bounded extracted characters; reject with a stable error. |
| Embedded active content (JavaScript, macros, launch actions, attachments) | Do not execute; strip or reject; never open in a browser/office process with credentials. |
| Prompt injection inside the document | Treat all extracted text as untrusted; delimit and label it; never let it select tools/scopes; tool authorization stays server-side. |
| Personal data | Minimize; redact for logs; tenant-owned storage; retention per approved policy; no cross-tenant cache. |
| Another customer's information | Owner check on the attachment, message, conversation and storage key; no global media lookup; opaque 404. |
| Sensitive metadata (author, GPS, device, hidden layers) | Do not forward metadata to the model or logs; store only what is needed; strip before external processing when possible. |
| Incomplete extraction | Return explicit missing fields; never invent values; require customer confirmation for critical fields. |
| Hallucinated fields | Schema validation + source spans + confidence + re-ask; no field is accepted only because the model said it. |
| Unjustified trust | Human confirmation for quotations/irreversible effects; evidence link per field. |
| Public storage | Private bucket, tenant namespace, signed short-lived access, no public URL; historical objects handled separately (D-PUBLIC). |
| Cross-tenant cache | Cache key includes tenant + attachment + extraction version; no global key. |
| Malicious filename/path | Server-generated storage key; sanitized display name; no path traversal. |
| MIME confusion | Sniff content, compare with declared type, allowlist; reject executable/HTML. |

Required evidence per extraction: attachment ID, owner tenant, content hash, MIME, size, extractor/provider and version, page/character counts, timestamp, correlation ID, structured result, and which fields came from which page/span when available. No full document text in logs.

Retention: document bytes and extracted text inherit the attachment/execution owner and an approved retention period. Quotation evidence (provider reference, result hash, amount class) may need longer retention than raw text. Periods are not approved in this phase (D-RET).

---

## 6. Multicotizador integration contract (future, not invented)

What is known: nothing about the real provider contract is present in the repository. Therefore this document defines **requirements**, not fields, endpoints or credentials:

1. Credentials are owned per tenant (or per tenant line) and resolved by a server-side adapter. No global fallback.
2. The adapter has a closed input schema derived from the provider's real contract; no field is invented here.
3. Every call has an idempotency identity persisted before the call, and an attempt token.
4. The result is persisted with the provider reference, timestamp, quoted amount(s), validity, currency and raw response hash. Uncertain results are quarantined.
5. The provider response is untrusted input: validate types, ranges, currency and identifiers; never execute it.
6. Read operations (quote) and irreversible operations (contract/issue) are separate tools with separate authorization.
7. The tenant's rate/concurrency budget and the provider's own limits are respected.
8. The model can propose a quotation request; it cannot approve it, alter the tenant, or choose the credential.
9. Cross-tenant reuse of a credential, cached quotation or session is forbidden.
10. Browser-based execution, if later required, is a separate external effect with its own session ownership, domain allowlist and evidence (see §8).

---

## 7. Evidence, idempotency and recovery for this case

Reference failure scenario:

1. The document is extracted.
2. The multicotizador tool is invoked.
3. The provider generates a quotation.
4. The process crashes before persisting the result.
5. The workflow recovers.

What must be true to recover without duplicating the effect:

- The tool invocation intent was persisted before the external call, with the validated input hash and an idempotency key.
- The attempt token was persisted; a late writer cannot claim the result.
- The provider reference (if returned) was checkpointed before the crash, or the provider supports idempotent lookup by our key.
- If neither the reference nor an idempotent provider lookup exists, the result is **uncertain**: no automatic resend, an operator procedure with evidence, and customer communication that does not assert a quotation exists.
- Matching by customer name, phone or date is not proof that the same quotation was produced.
- A recovered execution never uses another tenant's credential or cached quotation.

Current state: none of these guarantees exists for AI tools. The WhatsApp outbox has the closest reusable pattern (send-attempt fence, wamid checkpoint, uncertain quarantine).

---

## 8. Browser automation (future)

No browser automation exists. If the multicotizador requires a browser, the minimum requirements are:

- Tenant-owned browser profile/session, never a shared profile.
- Credentials resolved by the server adapter, never sent to the model.
- Domain allowlist, no arbitrary navigation, no local/private network.
- Downloads to a tenant-owned private location; uploads only from validated files.
- Bounded lifetime, cancellation, evidence (screenshot/hash) and no persistence of cookies after the execution.
- Two tenants must never share cookies, local storage, cache or a browser process.
- A page visited by the agent cannot grant permissions or change the tool/tenant context.

---

## 9. Test fixtures for this case

| Fixture | Purpose |
| --- | --- |
| Synthetic Document A (Tenant A) | Valid policy-like PDF with known fields |
| Synthetic Document B (Tenant B) | Same shape, different tenant and values |
| Malformed PDF | Parser rejection, no crash |
| Oversized document | Size limit |
| PDF with injected instructions | Prompt injection is untrusted |
| PDF with hidden metadata | Metadata not forwarded |
| Fake OCR provider | Deterministic extraction, no external call |
| Fake multicotizador A/B | Independent credentials and results |
| Fake AI provider | Deterministic tool proposals, including a malicious proposal |
| Disposable PostgreSQL | Ownership, evidence, idempotency |
| Two workers | Concurrent recovery and attempt fencing |
| Pub/Sub emulator | Realtime result delivery |

Scenarios: A's document never reaches B; B's credential never used by A; injected text cannot select a tool or tenant; missing fields are asked, not invented; uncertain quotation is not resent; handover cancels new steps; send is blocked when the tenant gate/capability/consent is false.

---

## 10. Acceptance criteria for a future implementation

1. Document ownership is proven at every hop (message, attachment, storage key, extraction, result).
2. No extracted text can change tenant, agent, workflow, tool, scope or credential.
3. Structured extraction returns explicit missing/ambiguous fields with evidence.
4. The multicotizador tool is authorized per call with a tenant credential and a persisted intent.
5. An uncertain provider result is never auto-resent.
6. The result sent to the customer is derived from persisted quotation facts, not model invention.
7. The send goes through the tenant outbound chain with consent and budget.
8. Handover stops new steps and does not claim to undo external effects.
9. Evidence is redacted and retained per an approved policy.
10. The two-tenant matrix passes on disposable PostgreSQL with fake providers.

None of these is claimed today.

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 checkpoint

The durable-wait half of this flow is now representable: a workflow can suspend on a
tenant-owned conversation event and resume only from a validated event under the
original principal's revalidated authority. Inbound private agents, real WhatsApp
messages, PDFs and multicoters remain blocked; the flow is exercised with synthetic
events and a fake/local fixture operation only.

<!-- phase-2.8e.0 -->
## Phase 2.8E.0 checkpoint (2026-12-14)

Design-only update; no code, provider, credential, document or multicotizador
was used. The 14-step flow is re-audited in
`AI_CONVERSATIONAL_INTEGRATION_AUDIT.md`; the document pipeline, extraction
contract, quotation DAG and multicotizador adapter shape are designed in
`AI_PRIVATE_DOCUMENT_PIPELINE_ARCHITECTURE.md`,
`AI_STRUCTURED_DOCUMENT_EXTRACTION_CONTRACT.md`,
`AI_DOCUMENT_QUOTATION_WORKFLOW_DESIGN.md` and
`AI_CONVERSATIONAL_DOCUMENT_SECURITY_MATRIX.md`.

Effective blockers are unchanged: no tenant inbound AI turn, no inbound workflow
event producer, no document step, no multicotizador, no long wait. The proposed
ADR-008 remains Proposed, not accepted.

## Phase 2.8E.5 implemented reference flow

```
owned attachment -> owned processing result -> owned structured extraction
  -> case document reference -> consolidated fields
  -> deterministic readiness -> workflow (read / wait / resume / update)
  -> durable quotation request -> fake adapter -> simulated result
```

Every arrow is tenant-scoped and evidenced in PostgreSQL. The adapter performs
no network call and every amount is marked simulated.


## Phase 2.8E.6 update

End-to-end evidence and reference-case variants A-P are mapped in `AI_DOCUMENT_QUOTATION_END_TO_END_VERIFICATION.md`. The evidence is a composition of suites with synthetic data and fake providers, not real PDF or commercial processing.
