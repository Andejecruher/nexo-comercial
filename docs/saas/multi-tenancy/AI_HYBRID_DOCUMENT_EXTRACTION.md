# Hybrid Document Extraction (Phase 2.8F.5.2)

**Status:** implemented in the existing `runDocumentExtraction` pipeline. Native
text first; local OCR only for pages the deterministic policy requires.

**Related:** `AI_LOCAL_OCR_IMPLEMENTATION.md`,
`AI_PDF_RASTERIZATION_AND_IMAGE_LIMITS.md`, `AI_OCR_SYNTHETIC_CORPUS_REPORT.md`,
`AI_NATIVE_PDF_EXTRACTION_IMPLEMENTATION.md`.

---

## 1. Page classes

Every page of a PDF is classified before any OCR:

| Class | Rule | OCR? |
| --- | --- | --- |
| `empty` | normalized text length 0 | yes |
| `insufficient` | length < 16 **or** fewer than 8 letters/digits | yes |
| `sufficient` | length ≥ 16 **and** ≥ 8 letters/digits | never |

The classification is deterministic, server-owned and does not use an AI model.
It is a heuristic, not a semantic understanding of the page:

- it cannot detect garbled glyph mappings (`mojibake`) that still contain many
  letters;
- it cannot see that a short label ("Total: 0") is the only content of a page;
- it does not judge reading order or table structure;
- a page of repeated punctuation is correctly refused, but a page of valid
  non-Latin text depends on the OCR language models available (only `spa`/`eng`
  are catalogued).

## 2. Merge rules

`mergeHybridPages` fills each page number exactly once:

- a page with sufficient native text is **never** replaced by OCR;
- a page with empty/insufficient native text takes the OCR text only when OCR
  produced text, and the replacement is recorded as
  `native_text_insufficient_replaced:<page>`;
- an OCR page that is still empty keeps the native text;
- every page keeps one method (`native_pdf` or `ocr`); text is never
  concatenated from two methods.

The result reports `method` (`native_pdf`, `ocr` or `hybrid`) and
`documentClass` (`pdf_text`, `pdf_scanned`, `pdf_mixed`, `image`).

## 3. One OCR call per attempt

The candidate list is built from a set over the page range, so each page is
requested once per attempt. The OCR adapter receives the unique page list, the
document page count, the MIME type, the timeout and the abort signal.

## 4. Completeness is explicit

`quality.complete` is true only when every page is present and has text.
`quality.partial` is its negation, and the warnings keep the specific reasons
(`ocr_unavailable_for_pages:*`, `pages_without_text:*`,
`pages_with_insufficient_native_text:*`). A partial document is never presented
as complete, and an all-empty document is `blocked`, not a success.

## 5. Structured extraction boundary

Structured field extraction consumes persisted page evidence. It is not enabled
for any tenant, and no OCR-derived result can reach it while every gate is off.
Whether a partial document may feed structured extraction is a contract
question that is **not changed here**; it is recorded as an open condition in
the acceptance instead of being silently altered in another domain.

## 6. Failure behavior

| Situation | Result |
| --- | --- |
| OCR needed, adapter unavailable | blocked (all native pages empty) or partial with warnings (native evidence exists) |
| OCR needed, budget denied | same rule: blocked without native evidence, otherwise partial with `ocr_unavailable_for_pages:*` and the budget reason in warnings |
| OCR engine fails after start | retryable/rejected per the adapter; the OCR hold is settled conservatively |
| OCR timeout | retryable `ocr_timeout`; the hold is never released on timeout |
| OCR page out of range or duplicated | blocked `document_page_number_out_of_range` |
| Page cannot be rasterized within bounds | empty OCR page with `ocr_page_skipped:raster_page_too_large`; counted as a page without text |

## 7. Tests

- `document-hybrid-extraction.test.ts` (13 tests): classification, no
  replacement of sufficient native text, explicit replacement, one call per
  page, OCR budget reserve/settle/interrupt/timeout, partial completeness,
  all-empty blocked, duplicate page rejected, image path.
- `document-ocr-sandbox.test.ts`: real hybrid inputs through the real engine.
- `document-processing.postgres.test.ts`: durable end-to-end with holds.
