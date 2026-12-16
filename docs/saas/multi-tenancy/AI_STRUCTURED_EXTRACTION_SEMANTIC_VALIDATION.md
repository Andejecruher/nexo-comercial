# AI Structured Extraction Semantic Validation (Phase 2.8F.5.4.2)

**Status:** implemented and locally verified with synthetic documents and a
simulated provider. No real model was called. The production operation remains
BLOCKED and every gate stays default-off.

This document describes what the server proves about one provider answer and
what it explicitly does not prove.

## 1. Layers

| Layer | Owner | What it establishes |
| --- | --- | --- |
| Provider envelope | OpenAI Responses codec | Closed shape, bounded text, status, usage metadata |
| Candidate parsing | `extraction-output.validator.ts` | Declared field names, scalar values, bounded evidence, provider identity |
| Evidence resolution | Server | The quote exists on an owned persisted page and the stored hashes still match |
| Value support | Server | The verified quote weakly supports the value, or the field is not promoted |
| Type/catalogue/dependency | Server | Deterministic schema rules only |
| Commercial consolidation | Quotation service | Conflicts preserved, human decisions separate |
| Readiness | Quotation service | Versioned rules; never granted by a model |

A syntactically valid JSON answer is never truth. A field can only reach
`validated` through the server-side chain above, and only a human confirmation
can produce `confirmed`.

## 2. Schema inventory

The effective reference schemas are registered in
`extraction-schema.registry.ts`. Digests are computed at registration from the
canonical definition and are pinned into every job.

| Schema | Version | Digest | Required fields | Evidence-required fields |
| --- | --- | --- | --- | --- |
| `vehicle-quotation` | 1 | `08e7947492da9039476efcd3d37ec2ab3f1369d8da49b79dc65b449c19848e84` | brand, model, year | brand, model, year |
| `vehicle-quotation` | 2 | `8ce6d82e49863500272e73d8ac102585a8be76615f419455d996fba97f12afc4` | brand, model, year | brand, model, year, vin |

Version 2 adds `vin` and `customerEmail` to version 1. Both versions are
immutable once registered; a change requires a new version, never an in-place
edit.

| Catalogue | Version | Digest |
| --- | --- | --- |
| vehicle_brands | 1 | `0493d0b4dbde0c8f35d24e142f92d0531dfb270fb82c31012e91ffbdefca8728` |
| vehicle_states | 1 | `fac0ccbead9c8a68a58596acf9302a4085e7117e22ae398dadd8cb70ad9bd25f` |
| vehicle_municipalities | 1 | `7a812fc7dcda311219d053e21653613ef84f484af96043f6ec0368fe71db4c84` |
| person_types | 1 | `565c3c1f8d533090e587dfe1f71afb8d4c5cd325fa86bb690bd6927599e5174f` |
| vehicle_use | 1 | `2ce51cf452c1d6d7db8538c3b6a092553ed573abb379ec3ae26d76ba3f559779` |
| document_classifications | 1 | `271cc16194a25ec2be724da94bb25be88630a15ba8de70b9e9f10fbc7b37e752` |

The catalogues are synthetic reference data, not commercial insurer rules.

## 3. Recognized fields (version 2)

| Field | Type | Required | Normalization | Extra validation |
| --- | --- | --- | --- | --- |
| brand | string | yes | trim; catalogue exact match | vehicle_brands |
| model | string | yes | trim | max length |
| year | integer | yes | integer only | 1980..2100 |
| version | string | no | trim | max length |
| vin | string | no | trim; uppercase | 17 chars, VIN alphabet |
| invoiceValue | money | no | integer minor units only | 0..10,000,000,000; customer confirmation |
| postalCode | string | no | trim | 5 digits |
| state | string | no | trim; catalogue | vehicle_states |
| municipality | string | no | trim; catalogue | belongs to state |
| personType | string | no | trim; catalogue | person_types |
| dateOfBirth | date | no | strict ISO `YYYY-MM-DD` | real calendar date; sensitive; customer confirmation |
| customerEmail | string | no | trim | basic shape; sensitive |
| particularUse | boolean | no | none | customer confirmation |
| adaptations | string | no | trim | customer confirmation |
| specialEquipment | string | no | trim | max length |
| armored | boolean | no | none | customer confirmation |

No coercion exists except the documented VIN uppercase normalization; the
original value is always preserved next to the normalized one.

## 4. Deterministic order

1. Closed provider output shape and bounded members.
2. Declared field names only; scalar values only.
3. Page integrity and evidence resolution (see the evidence document).
4. Provider-declared ambiguity marker, if present, becomes a review state.
5. Type normalization, bounds, format and catalogue membership.
6. Evidence/value support check.
7. Declared dependency rules.
8. Review flags for sensitive and customer-confirmed fields.

A failure in an earlier step prevents later steps from promoting the field.

## 5. Contradiction and abstention

- Two distinct values for one field become `contradictory` with a null value;
  neither is selected or averaged.
- A provider `ambiguity: ambiguous|contradictory` marker becomes `ambiguous` or
  `contradictory` with the value preserved for review.
- A real quote that does not support the value becomes `candidate` with
  `evidence_value_mismatch`; a boolean or locale-ambiguous date becomes
  `candidate` with `evidence_value_unverified`.
- A missing field stays `missing`; absence is never turned into `false` or `no`.
- A required absent field is flagged for review, never invented.

## 6. What is not proven

The validator does not prove that the vehicle exists, that an invoice is
authentic, that the customer owns it, or that a quote is semantically entailed
by the document. Substring and numeric support are weak checks against
unrelated evidence, not entailment. Real-model quality is unmeasured.

## 7. Authority

Provider output cannot declare tenant, principal, permission, tool, workflow,
case state or confirmation. The parsed shape is closed: any such member rejects
the whole output. The backend keeps all authority.
