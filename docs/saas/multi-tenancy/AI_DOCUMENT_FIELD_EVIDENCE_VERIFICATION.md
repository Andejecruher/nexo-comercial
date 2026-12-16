# AI Document Field Evidence Verification (Phase 2.8F.5.4.2)

**Status:** implemented. Synthetic documents and simulated provider only. No
real customer document, model call or data transfer is involved.

## 1. What an evidence pointer is

For every accepted field the server persists one verified pointer:

```
pageId, pageNumber, startOffset, endOffset,
quoteSha256, normalizedTextSha256, normalizationVersion
```

`normalizedTextSha256` is the hash of the exact persisted page text that
contained the quote; `quoteSha256` is the hash of the exact quote. The quote
text itself is not stored in the field row and is not returned over HTTP.

## 2. Verification algorithm

1. The page number must exist in the pages read for **this** tenant and source
   result. A page from another document or tenant is not in the map and is
   rejected (`extraction_evidence_page_not_found`).
2. The page's stored `text_sha256` must still equal `sha256(text)`
   (`extraction_page_integrity_failed`, `extraction_page_duplicated`,
   `extraction_page_number_invalid`).
3. The page extraction method, when known, must be `native_pdf`, `ocr` or
   `hybrid`; `unsupported` is rejected (`extraction_page_method_unsupported`).
4. Offsets are half-open and expressed in **UTF-16 code units**, the JavaScript
   `String.prototype.slice` convention. They are never UTF-8 byte indexes. When
   the provider supplies offsets, `text.slice(start, end)` must equal the quote
   exactly (`extraction_evidence_offset_mismatch`); a model offset is checked,
   never trusted.
5. Without offsets, the quote must occur exactly once on the page. Zero
   occurrences is fabricated evidence (`extraction_evidence_fabricated`); two
   or more is ambiguous evidence (`extraction_evidence_ambiguous`) and no
   occurrence is chosen.
6. The quote is bounded (≤ 200 characters) and contains no NUL.
7. At persistence, composite foreign keys and a trigger re-prove that the page
   belongs to the job's source result and that the page hash matches.

## 3. Value support

A verified quote is necessary but not sufficient. The server compares the
normalized value with the verified quote:

| Field kind | Comparison | Result |
| --- | --- | --- |
| string / enum | NFKC, lowercase, whitespace-collapsed substring | supported / unsupported |
| integer | exact integer token, grouping separators accepted | supported / unsupported |
| money | exact integer minor units; a major-unit token is accepted when the value is an exact multiple of 100 | supported / unsupported |
| number | decimal token equality | supported / unsupported |
| date | ISO or explicit year-first form only | supported / unsupported / indeterminate for locale-ambiguous forms |
| boolean | none: true/false from prose is interpretation | always indeterminate |

`indeterminate` and `unsupported` never produce `validated`. The field stays
`candidate`, keeps its original value, normalized value and verified evidence,
and is flagged `evidence_value_unverified` or `evidence_value_mismatch` for
human review. This is deliberate: a plausible value with unverifiable support
must not be silently accepted, and a real quote must not be discarded as if it
were fabricated.

Money uses integer arithmetic only (minor units). No floating-point operation
decides an amount. Currency is not a schema member in this phase; the reference
profile is MXN and no conversion is performed.

## 4. What evidence does not prove

A substring or numeric match does not prove entailment. The quote may be
adjacent to the value, the model may have misread the document, or the document
itself may be false. Evidence proves location and integrity, not authenticity,
ownership, insurance suitability or commercial truth. These remain human and
future real-model evaluation concerns.

## 5. Boundary behavior

- A provider that invents a quote, cites a foreign page, supplies artificial
  offsets or cites a tampered page is contained as a rejected field or a blocked
  job; it never yields validated data.
- A provider can supply at most one evidence pointer per field occurrence in
  the current contract. Repeated conflicting occurrences are preserved as
  separate candidates and consolidated as a conflict.
- Evidence is not copied into the quotation case; the case stores the source
  extraction result and field references and counts the evidence.

## Phase 2.8F.5.4.2.1 update (2026-12-16)
Boundary behaviour is now pinned by `extraction-evidence-integrity.test.ts`
(15 tests): UTF-16 offsets are verified after supplementary-plane characters
and a UTF-8 byte offset is rejected; accented characters keep exact code-unit
offsets; fabricated quotes, ambiguous occurrences without offsets, unsupported
page methods and tampered page hashes are rejected. Documented limits of the
deterministic support check: it applies NFKC + case folding but is
accent-sensitive (`fisica` does not match `física`), and a misleading lexical
match (e.g. value `Honda` inside `Honda Finance`) counts as weak support —
support is location/integrity evidence, never entailment.
