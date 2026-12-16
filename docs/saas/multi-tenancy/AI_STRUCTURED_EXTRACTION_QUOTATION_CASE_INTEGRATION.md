# AI Structured Extraction → QuotationCase Integration (Phase 2.8F.5.4.2)

**Status:** verified with synthetic data and disposable PostgreSQL. No real
quotation was requested, no multicotizador was contacted and no automatic case
was created.

## 1. Path

`StructuredExtractionResult` (tenant-owned, schema-pinned, evidence-backed) →
authorized `QuotationCase` document link → `readExtractionSnapshot` →
`consolidateQuotationFields` → `evaluateQuotationReadiness` → optional
simulated adapter only.

The quotation service never reads provider text directly and never copies page
text. It reads the persisted extraction result for the same tenant and keeps
field references.

## 2. Ownership and schema

The existing quotation repository/service verifies:

- the case belongs to the tenant (and, in the AI adapter path, to the
  execution's conversation/citizen);
- the document attachment and extraction result belong to that tenant;
- the extraction result's schema id/version/digest are compatible with the
  case's pinned schema;
- a successful extraction job is required before linking;
- a foreign extraction result, a mismatched schema or an unlinked result is
  rejected by PostgreSQL and by the service.

## 3. Field identity

The extraction reference schema and the quotation reference schema were
designed separately. Their names overlap exactly for
`model`, `version`, `year`, `invoiceValue`, `postalCode`, `state`,
`municipality` and `armored`.

They do **not** overlap exactly for:

| Extraction field | Quotation field | Problem |
| --- | --- | --- |
| brand | make | Same concept, different name |
| particularUse | privateUse | Same concept, different name |
| personType (`fisica`/`moral`) | personType (`individual`/`company`) | Different value vocabularies |
| adaptations (string) | adaptations (boolean) | Different type and meaning |
| specialEquipment (string) | specialEquipment (boolean) | Different type and meaning |
| vin, dateOfBirth, customerEmail | none | No quotation field |

No automatic mapping was invented. A rename or type change is a product
decision that must be approved before it is encoded, and a wrong guess could
turn a document description into a boolean declaration. The integration is
therefore exact-name only, and this is an explicit condition of acceptance.

## 4. Consolidation behavior

- A human decision (`confirmed`, `operator_entered`, `customer_provided`) wins
  over extraction and keeps extraction provenance.
- Two distinct extraction values produce `contradictory` with a null value.
- An extraction `ambiguous` state stays `ambiguous`.
- An extraction `contradictory` state stays `contradictory` even when a single
  value is present (corrected in F.5.4.2); it can no longer be consolidated as
  an ordinary extracted value.
- `rejected` and `missing` extraction rows are not usable.
- Alternatives are retained in the consolidation provenance as candidate
  references (result id, field id, state, evidence count).
- A new extraction never overwrites a confirmed field.

## 5. Readiness and confirmation

Readiness is a pure function of persisted facts, a pinned ruleset, an explicit
evaluation date and server-derived commercial authority. A model answer cannot
declare a case ready.

Ruleset version 2 adds `customerConfirmationFields: ['invoiceValue']`: an
extracted invoice value must be confirmed by a human before a quote request,
matching the extraction schema's `requiresCustomerConfirmation`. Private use
and the equipment/armor declarations already had separate readiness rules.

A document confirmation is not commercial approval. It does not create a
quotation request, send a message, enable a tenant or grant a permission. The
`FakeQuotationAdapter` remains the only adapter; readiness never authorizes a
real quote.

A terminal case (`completed`, `cancelled`) is never reactivated by an
extraction or consolidation.

## 6. Explicit conditions

1. Cross-schema field mapping (brand→make, particularUse→privateUse, person-type
   vocabulary, adaptations/specialEquipment type) is unresolved and needs
   product approval.
2. Currency is not a schema member; no conversion exists.
3. Evidence is counted, not copied into the case; the case relies on the
   extraction result's own evidence rows.
4. Real multicotizador requirements are unknown; the quotation schema is a
   reference.

## 7. Phase 2.8F.5.4.2.1 update — mapping implemented (2026-12-16)

Section 3's "exact-name only" condition is superseded. A closed, versioned
mapping contract (`vehicle-extraction-to-quotation` v1) now connects the
extraction schemas (v1/v2, digest-verified) to the quotation schema:
brand→make, particularUse→privateUse (boolean only, never auto-confirmed),
personType equivalence `fisica→individual` / `moral→company` (unknown values
stay unresolved), adaptations/specialEquipment only from explicit declarations
about their own subject (capped at `candidate`), and invoiceValue preserved as
integer minor units with ruleset-v2 human confirmation. Linkage accepts the
legacy exact pin or a registered mapping contract; anything else is rejected.
Full contract: [AI_EXTRACTION_QUOTATION_SCHEMA_MAPPING.md](AI_EXTRACTION_QUOTATION_SCHEMA_MAPPING.md).
Section 6 conditions 2–4 remain (no currency semantics, evidence counted not
copied, reference schema only).
