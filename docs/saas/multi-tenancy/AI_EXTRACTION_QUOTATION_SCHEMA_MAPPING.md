# Extraction → Quotation Schema Mapping (Phase 2.8F.5.4.2.1)

**Status:** implemented as a closed, versioned code registry and verified with
unit tests (`quotation-extraction.mapping.test.ts`, 29 tests) and a real
PostgreSQL end-to-end suite. No migration was created. No real multicotizador
contract exists: the quotation schema remains the synthetic reference schema.

## 1. Contract identity

| Component | Value |
| --- | --- |
| Mapping id | `vehicle-extraction-to-quotation` |
| Mapping version | `1` |
| Contract digest (v1 source) | `9c74b92e3e183a1aa6ece7f77965564778a077a2e21831c0de2c19417e8d3d70` |
| Source schema | `vehicle-quotation` v1 and v2 (extraction schema, digest-pinned) |
| Target schema | `vehicle-quotation` v1 (quotation schema, `QUOTATION_SCHEMA_DIGEST`) |

Resolution requires source id, source version, source digest and target
identity to match a registered contract. An unknown digest or an unsupported
target version resolves to "no mapping" and the extraction cannot be linked as
mapped evidence. The registry is frozen code, not a model-configurable
transformation engine.

## 2. Entries

| Source field | Target field | Transformation | Max mapped state | Review |
| --- | --- | --- | --- | --- |
| `brand` | `make` | field rename | `validated` (source state preserved) | none added |
| `model`, `version`, `year`, `postalCode`, `state`, `municipality`, `armored` | same name | identity | source state preserved | none added |
| `invoiceValue` | `invoiceValue` | money minor units (integer, no currency invented) | `validated` | human confirmation still required by readiness ruleset v2 |
| `personType` | `personType` | enum equivalence `fisica→individual`, `moral→company` | `candidate` | `mapping_enum_interpreted` |
| `particularUse` | `privateUse` | field rename (boolean only) | `validated`, never `confirmed` | `private_use_requires_confirmation` |
| `adaptations` | `adaptations` | explicit boolean declaration | `candidate` | `mapping_declaration_interpreted` |
| `specialEquipment` | `specialEquipment` | explicit boolean declaration | `candidate` | `mapping_declaration_interpreted` |

Unmapped source fields, by contract: `dateOfBirth` (v1/v2, sensitive, no
target), `customerEmail` (v2, sensitive, no target), `vin` (v2, no target).
They are recorded as unmapped with a reason; they are never silently dropped
without a trace in the mapping outcome.

## 3. Semantics adopted (product rules of this phase)

- **brand → make:** direct rename. The original value, normalized value and
  verified evidence are preserved. No external catalogue matching is invented.
- **particularUse → privateUse:** only an actual boolean maps. Absence produces
  nothing (never `false`), and a mapped `true` still requires the readiness
  rule `PRIVATE_USE_NOT_CONFIRMED` until a human confirms it. A contradicted or
  ambiguous source declaration stays ambiguous/contradictory.
- **personType:** the closed equivalence table above reuses the existing
  quotation enum (`individual`/`company`). Unknown vocabulary stays unresolved
  (`enum_value_unknown`) as an `ambiguous` review state; it is never guessed.
  Because the vocabulary changed, the result is capped at `candidate`.
- **adaptations / specialEquipment:** the extraction fields are descriptive
  strings; the quotation fields are booleans. Only an *explicit declaration
  about that field's own subject* becomes a boolean candidate:
  `Con adaptaciones` → `true`, `Sin adaptaciones` / `No cuenta con
  adaptaciones` → `false`. Uncertain markers (`tal vez`, `desconocido`,
  `por confirmar`), a declaration about another subject (for example armor /
  blindaje), a missing polarity, or conflicting polarity never coerce. There is
  no `Boolean(value)` anywhere, and an adaptations declaration is never read as
  an armored declaration. Results are capped at `candidate`.
- **invoiceValue:** integer minor units are preserved exactly as extracted; no
  currency conversion and no invented values. Non-integer amounts stay
  unresolved. Readiness ruleset v2 still requires human confirmation.

## 4. Authority rules

- The mapping is an interpretation layer. It can only preserve or downgrade the
  server-owned extraction state (`missing`/`rejected` produce nothing,
  `ambiguous`/`contradictory` are preserved with a null value, `candidate` is
  never upgraded by mapping alone).
- A field carrying `evidence_value_mismatch` or `evidence_value_unverified`
  remains `candidate` upstream; mapping does not launder it into `validated`.
- Human decisions (`confirmed`, `operator_entered`, `customer_provided`) are
  applied after mapping in consolidation and still win; a previously confirmed
  case field is never overwritten by a new extraction.
- Provenance is never lost: every mapped field carries the source extraction
  result/field ids, evidence count and a `mapping` block (mapping id/version/
  digest, source/target fields, transformation, source state and schema
  identity). On link, the full contract identity is also persisted durably in
  the append-only `document.linked` case event.

## 5. Compatibility

`QuotationService.linkDocument` and consolidation accept two cases:

1. Legacy exact pin: extraction result pinned to the same schema id/version/
   digest as the case (previous behaviour, still used by older fixtures).
2. Registered mapping contract: source extraction schema v1/v2 → quotation
   schema v1, with the source digest verified against the published extraction
   schema. Digests are never ignored.

Anything else is rejected with `QUOTATION_SCHEMA_INCOMPATIBLE` at link time and
skipped (never trusted) during consolidation.
