# Quotation Readiness and Validation

## Reference schema

`vehicle-quotation` version 1 is a **synthetic reference** schema, not the
real multicotizador contract. Its id, version and digest are pinned at case
admission and revalidated by every readiness decision.

Fields: make, model, version, year, invoice value, postal code, state,
municipality, person type, driver name, driver licence, private use,
adaptations, special equipment and armor.

Document rules (type, pattern, evidence) are separate from commercial rules
(when invoice value is mandatory, when private use must be explicitly
confirmed, when catalogue ambiguity needs a human).

## Consolidation and provenance

The projection distinguishes:

- extracted value;
- validated value;
- confirmed value;
- operator-entered value;
- customer-provided value;
- ambiguous value;
- contradictory value;
- missing value.

Rules:

1. Two different extraction values for one field become `contradictory`; the
   first value is never selected.
2. Equal values from independent results are deduplicated, not double-counted.
3. An explicit extraction `ambiguous` stays ambiguous even with one value.
4. `rejected` extraction rows are ignored.
5. An operator/customer decision is a separate layer; it preserves the
   extraction provenance and its own version.
6. A document confirmation remains a document fact. It is not commercial
   authority.

## Deterministic readiness

`evaluateQuotationReadiness` receives persisted fields, the pinned schema, an
explicit `evaluationDate` and a server-derived `canQuote` fact. It returns
`ready`, bounded reason codes and a structured missing-information list.

It checks:

- case not terminal and not already quoting/quoted;
- schema id, version and digest;
- required fields present;
- required fields confirmed (validated is not enough);
- ambiguous and contradictory fields;
- typed value validity;
- evidence presence for extraction-sourced values;
- synthetic catalogue matches (more than one valid match is ambiguous);
- invoice value required by vehicle age **or** declared special
  configuration;
- explicit confirmation of private use, adaptations, special equipment and
  armor;
- commercial authority.

No model, prompt, document text or free-form output is an input to this
decision. A hostile extraction output can only produce an unconfirmed field
value.

## Evaluation date

The rules never hardcode 2026/2027. Age-dependent rules use the supplied
`evaluationDate`, which is reproducible in tests and comes from the server clock
in production.

## Missing information

Each entry contains the field, reason code, expected type, constraints,
whether human confirmation is needed and the count of existing evidence. It is
a structured question, not a message: Phase 2.8E.5 sends nothing.
