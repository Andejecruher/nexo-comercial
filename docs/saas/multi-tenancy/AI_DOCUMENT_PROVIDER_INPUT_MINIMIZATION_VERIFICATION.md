# Provider Input Minimization Verification (Phase 2.8F.5.4.2.1)

**Status:** verified only for synthetic sentinels against a local TLS server.
**No personal-data transfer to a real provider is approved.** The production
operation `openai.responses.structured_extract` remains BLOCKED.

## A. Requested-field projection (what the provider is asked for)

The OpenAI Responses adapter sends a digest-pinned allowed-field projection of
the pinned extraction schema. Sensitive fields of `vehicle-quotation` v2
(`dateOfBirth`, `customerEmail`) are withheld from the remote JSON schema and
rejected if the provider returns them anyway (F.5.4.2 behaviour, re-verified by
the codec and provider suites). This is *output-field* minimization: it limits
what the model may return, not what it reads.

## B. Document text included in the request (what the provider reads)

`renderDocumentInput` inserts the **full persisted page text** of every
authorized source page, verbatim, between the untrusted-data header and the
page tags. There is no redaction step.

Demonstrated in the end-to-end suite with synthetic sentinels: a native PDF
containing `Correo de contacto: centinela@example.test` and
`Fecha de nacimiento: 1990-01-01` produced a local TLS request body containing
both sentinel strings, even though neither field is offered to the model.
**Excluding a field from the JSON schema does not remove it from the input.**
Any personal data present in an authorized document reaches the provider.

## C. Metadata sent

The request body contains only: the pinned model id, fixed instructions, the
document input, the strict JSON-schema format built from the projection,
`max_output_tokens`, and `store: false`. No tenant id, user id, storage key,
credential, conversation content or tool definition is sent. The correlation
id is opaque. Authorization (`Authorization` header) is injected by the
external-effect gateway from the resolved synthetic credential and never
appears in the request body or logs.

## D. Accepted response

Only the projected fields are accepted. The envelope's reported model must
equal the pinned model or the text is not adopted. Sensitive or unknown fields
in a response are rejected/classified, never persisted as authority. Currency
is not a schema member and is never invented.

## Assessment

Deterministic, profile-specific minimization (for example, dropping whole
pages or known non-quotation sections) could reduce exposure, but a generic
redactor that promised to detect all personal data was deliberately **not**
introduced: it could not guarantee completeness and could corrupt evidence
offsets. Minimization sufficient for real customer documents is therefore
**not demonstrated**.

Verdict for this area: **BLOCKED BY INSUFFICIENT EVIDENCE** for any real-data
transfer. Synthetic-only evaluation remains possible under the runbook
(`AI_OPENAI_SYNTHETIC_EVALUATION_RUNBOOK.md`) once its separate authorizations
exist. Zero Data Retention is not assumed.
