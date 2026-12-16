# AI Extraction Schema Versioning (Phase 2.8E.4)

**Status:** implemented for a synthetic reference schema. Final business fields
and catalogs require product approval.

---

## 1. Schema identity

```
ExtractionSchemaDefinition {
  schemaId:        "vehicle-quotation"      // ^[a-z][a-z0-9-]{1,63}$
  version:         integer >= 1             // immutable once registered
  documentType:    string
  status:          draft | published | retired
  fields:          FieldDefinition[]        // <= 64, unique names
  required:        string[]                 // subset of fields
  dependentRules:  Rule[]                   // <= 32, closed kinds
  catalogs:        { id, version, digest }[]
  digest:          sha256(canonicalJson(definition))
}
```

- The digest is computed over canonical JSON (sorted keys, no `undefined`), so
  key order never changes it.
- Field names are restricted and reserved names (`__proto__`, `constructor`,
  `prototype`) are refused.
- A job pins `schemaId`, `version` and `digest` at admission. The database
  trigger refuses a result that does not pin exactly the job's values. Editing
  or retiring a version later never changes an in-flight extraction.
- Two versions of the same schema can run **sequentially** on the same source.
  Only one extraction per source result may be active at a time.

## 2. Closed rule language

Rules are data interpreted by an explicit switch:

| Kind | Meaning |
| --- | --- |
| `requires` | if `field` is present, `otherField` must be present |
| `requires_when` | if `otherField == equals`, `field` is required |
| `catalog_membership` | `field` must exist in `catalog` under `otherField` |
| `range_when` | if `otherField == equals`, `field` must be in range |
| `mutually_exclusive` | both fields cannot be present |

There is **no** expression evaluator, no `eval`, no `Function`, and no access to
filesystem, network or environment variables. A rule can never grant authority;
it can only mark a field missing, contradictory or rejected.

## 3. Catalogs

Catalogs are versioned `{ id, version, entries, digest }` values. A schema pins
each referenced catalog's version and digest. Catalogs are hierarchical where
needed (municipality → state). Membership is exact: no fuzzy auto-selection. If
several values could match, the field stays ambiguous/contradictory.

The initial catalogs are synthetic reference data (`vehicle_brands`,
`vehicle_states`, `vehicle_municipalities`, `person_types`, `vehicle_use`,
`document_classifications`). They are explicitly **not** the definitive business
catalog.

## 4. Reference versions

| Schema | Version | Difference |
| --- | --- | --- |
| `vehicle-quotation` | 1 | base synthetic quotation fields |
| `vehicle-quotation` | 2 | adds optional `vin` and sensitive `customerEmail`, lowers the year minimum to 1980 |

Version 2 exists to prove pinning: the same document extracted under v1 and v2
produces different field sets and different result hashes, and neither result is
silently reused for the other version.

## 5. Document classification

Initial reference classes: `unknown`, `vehicle_insurance_policy`,
`vehicle_invoice`, `payment_receipt`, `identification_document`,
`circulation_document`.

- A class is a label, never a permission.
- A class outside the catalog is contained as `unknown` with a warning.
- An ambiguous or unknown classification never authorizes a field, a tool or a
  workflow.

## 6. Lifecycle rules

1. A version is created as `draft`, validated, then `published`.
2. `published` versions are immutable; a change is a new version.
3. `retired` versions cannot be pinned for new jobs, but an existing job pin
   remains readable and valid while the definition is retained.
4. Catalogs follow the same rule; changing entries requires a new catalog
   version and a new schema version that references it.
5. Tenant-owned schemas are a future step: the current registry is
   platform/reference only and is never mutable by a tenant at runtime.
