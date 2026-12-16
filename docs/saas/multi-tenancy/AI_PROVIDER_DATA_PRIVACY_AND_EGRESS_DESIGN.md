# AI Provider Data Privacy and Egress Design (Phase 2.8F.0)

**Status:** design only. No data-processing agreement, retention decision or
provider policy is approved. `D-RET` stays open. No real customer document was
used.

Related: `AI_DOCUMENT_CONTENT_SECURITY.md`,
`AI_DOCUMENT_PROMPT_INJECTION_VERIFICATION.md`,
`AI_CONVERSATIONAL_DOCUMENT_FINAL_SECURITY_REVIEW.md`, `DATA_RETENTION_AND_MAINTENANCE.md`,
`ADR-009`.

---

## 1. Data classes that could leave the boundary

| Class | Examples | Sensitivity | Current path |
| --- | --- | --- | --- |
| Document text | extracted policy/INE pages | high | private pipeline: no external provider (stubs) |
| Personal data | name, phone, CURP, address, voter key | high | WhatsApp, CRM, LLM prompts |
| Images | ID scans, policy photos | high | Document AI (INE/test), NVIDIA vision (test) |
| Audio | customer voice notes | high | NVIDIA Riva (test/internal) |
| Vehicle data | brand, model, plates, VIN | medium-high | extraction prompts |
| Driver data | name, license | high | extraction prompts |
| Prompts | system prompt + context | medium-high | LLM provider |
| Tool results | provider JSON | depends | AI run, external tools (blocked) |
| Commercial data | case status, amounts | medium | quotation (fake) |
| Credentials | tokens, secrets | critical | **never** in a prompt or payload |

## 2. Current egress inventory (verified names, not values)

| Destination | Data that can leave | State |
| --- | --- | --- |
| Meta WhatsApp Cloud API | phone, message content, media | functional, gated |
| NVIDIA LLM / Riva / vision | prompts, conversation text, audio, images | functional, platform key |
| Anthropic | prompts, conversation text | functional when agent provider is anthropic |
| Google Document AI | document bytes for OCR | functional on INE/test surfaces, **not** private pipeline |
| GCS / Drive | stored media/documents | platform storage |
| Email | invitations/notifications | platform mail |
| External tools | blocked | empty credential catalogue |
| Multicotizador | nothing (fake) | blocked |

## 3. Required policy per provider (record)

Before any provider handles tenant data:

- `providerId`, `dataClasses[]`, `purpose`, `subprocessors` (if known),
  `trainingUse` (`none` / `opt-out` / `unknown`), `retention` (provider-side),
  `region`, `encryption`, `humanReview`, `deletionMechanism`, `dpaReference`,
  `approvedAt`, `approvedBy`, `policyDigest`.

A provider with `trainingUse: unknown` or no deletion mechanism is not approved
for documents or personal data. A provider approved for prompts is not
automatically approved for images or audio.

## 4. Minimization and redaction

- Send only the fields the operation needs; never the whole case or conversation
  when a subset suffices.
- Prefer page-level text over the full document; prefer normalized text over
  raw images when quality allows.
- Redact identifiers not needed for the task (phone, CURP, account numbers)
  before an LLM call where the task allows.
- Never send credentials, storage keys, internal URLs, attempt tokens or
  other tenants' identifiers.
- Prompts are built server-side from a closed template; tool output is data,
  not instructions.
- Document text is untrusted: it may contain instructions (prompt injection).
  The provider output is validated against a schema and never used to select a
  tool, destination or permission.

## 5. Authorization of transfer

- Global gate + tenant capability + explicit provider policy approval.
- Per-tenant opt-in for classes beyond the platform default.
- Log the provider/operation/data class per call (never the content).
- A tenant cannot enable a provider that the platform has not approved.

## 6. Storage restrictions

- Do not store raw provider payloads when a bounded, redacted evidence object
  suffices.
- Do not store prompts or page text in DTOs or list endpoints (already the
  pattern in this repository).
- Provider-side caches are outside our retention control; the policy record
  must state what the provider retains.
- Signed URLs are short-lived and tenant-prefixed.

## 7. Tenant separation at egress

- Every request is built from one tenant's bound resource.
- No shared prompt contains another tenant's content.
- Provider credentials are owner-scoped; a shared platform key must still
  carry per-tenant usage accounting.
- No cross-tenant fallback of credentials or data.

## 8. D-RET

No legal retention period is defined here. The design requires: ledger and
evidence retention configurable, document retention per tenant policy, deletion
verifiable, and provider-side retention documented. Until a decision exists,
real customer documents are out of scope.

## 9. Open decisions

1. Which providers are approved for which data classes.
2. Whether any provider may train on data (default: no).
3. Region and subprocessor requirements.
4. Redaction rules per operation.
5. Retention of prompts, evidence and ledger rows.
6. Whether audio transcription is allowed at all for customer data.
