# AI Document Field Evidence and Validation (Phase 2.8E.4)

**Status:** implemented. Validation is syntactic and referential; it does not
prove that the vehicle exists, the invoice is authentic or the customer owns it.

---

## 1. Field states

| State | Meaning | Commercially usable? |
| --- | --- | --- |
| `missing` | Not present in the authorized text | No |
| `candidate` | Parsed but not proven (for example, evidence required and absent) | No |
| `validated` | Type, bounds, catalog and dependencies passed | Only for non-critical use, with evidence |
| `confirmed` | Explicit human confirmation | Per operation policy, never automatically |
| `ambiguous` | More than one plausible value | No |
| `contradictory` | Two values or a catalog/dependency conflict | No |
| `rejected` | Failed validation or evidence verification | No |

A provider can only produce data that becomes `candidate`, `validated`,
`ambiguous`, `contradictory` or `rejected` through server validation. It can
never produce `confirmed`, and a model confidence of `0.99` changes nothing.

## 2. Evidence

Each evidence pointer preserves:

```
pageId, pageNumber, startOffset, endOffset, quoteSha256,
normalizedTextSha256, normalizationVersion
```

Verification rules:

1. The page must exist in the **same** source result.
2. The persisted page text must still hash to its stored `text_sha256`.
3. If the provider supplied offsets, `text.slice(start, end)` must equal the
   quote exactly. A model offset is checked, never trusted.
4. Without offsets, the quote must occur **exactly once** on the page. Zero
   occurrences is fabricated evidence; two or more is ambiguous evidence.
5. The quote is bounded (≤ 200 characters) and contains no NUL.
6. At persistence, composite foreign keys and a trigger re-prove that the page
   belongs to the job's source result and that the page hash matches.

No quote text is stored in the field row or returned by HTTP; only its hash and
location. Every provider-supplied value needs verified evidence to be
`validated`; without it the field stays `candidate` with `evidence_required`.
`evidenceRequired` in a schema definition documents the intent, but the runtime
does not relax the rule for any provider field.

The `ambiguous` state is part of the closed contract and database enum, but the
current deterministic mechanisms reject a non-exact catalogue match or mark a
conflict as `contradictory`, so no reference path produces `ambiguous` yet. That
is reported as PARTIAL, not as fully exercised.

## 3. Deterministic validation order

1. **Shape:** strict closed object, declared fields only, scalar values only,
   bounds and field count.
2. **Type:** string/integer/number/boolean/date/money/enum. No coercion, except
   the documented VIN uppercase normalization (the raw value is preserved).
3. **Format:** ISO date with real calendar check, 5-digit MX postal code, VIN
   character set and length, basic email shape, currency code.
4. **Bounds:** minimum/maximum and max length.
5. **Catalog:** exact membership in the pinned version.
6. **Dependencies:** declared rules only.
7. **Duplicates/contradictions:** two different values for one field become
   `contradictory` with a null value; neither is chosen.
8. **Review flags:** sensitive fields and fields requiring customer
   confirmation are always flagged for review.

## 4. Missing, ambiguous and contradictory information

The result distinguishes every state and preserves the reason
(`required_field_absent`, `evidence_required`, `conflicting_values`,
`municipality_belongs_to_state`, ...).

- A refused provider output (unknown field, authority member, non-scalar,
  oversized, provider identity mismatch) settles the job as `blocked`; it
  creates no result row and therefore no field can be mistaken for valid.
- Missing values are never invented.
- Ambiguous catalog matches are never auto-corrected.
- Contradictory values are never averaged or merged.
- Incompatible results from multiple documents are never fused automatically.
- The shape is ready for a later `WorkflowWait`, but no wait is created here.

## 5. Confidence

Provenance records `confidence`, `confidenceSource` and `calibrated:false`.
No calibration exists on real data, so a provider score is not a probability of
correctness and never affects state.

## 6. Derived fields

A future deterministic derivation (for example, normalizing a state from a
postal code) must be a schema rule with `extractor: deterministic`, its own
provenance and the same evidence requirement. This phase implements no derived
commercial value and no external lookup.

## 7. Human confirmation vs extraction vs approval

| Step | Actor | Effect |
| --- | --- | --- |
| Extraction | Provider | Candidate data only |
| Validation | Server | Type/catalog/dependency state |
| Confirmation | Human | Sets decision columns on one field |
| Commercial operation approval | Separate workflow authority | **Not implemented and never granted by confirmation** |

A confirmation records actor, timestamp, reason and optional decision value.
The extracted value is preserved separately. Confirming a field does not start a
quotation, a workflow or a tool call.

## 8. Limitations

- Validation cannot detect a perfectly formatted lie in the document.
- Catalog membership does not prove the vehicle model exists.
- Evidence proves the quote is on the page, not that the value is semantically
  the right interpretation of it.
- Real-document quality is unmeasured; only synthetic fixtures were used.
