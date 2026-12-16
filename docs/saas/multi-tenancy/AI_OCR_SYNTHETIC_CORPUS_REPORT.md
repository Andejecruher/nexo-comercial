# OCR Synthetic Corpus Report (Phase 2.8F.5.2)

**Scope:** reproducible synthetic images and PDFs generated from code with the
authorized canvas. No customer document, policy, invoice or form was used. The
ground truth is the exact string drawn by the generator, kept independently from
the OCR output.

**Generator:** `backend/src/__tests__/fixtures/synthetic-ocr-corpus.ts`.
**Suites:** `document-ocr-corpus.test.ts`, `document-ocr-sandbox.test.ts`,
`document-hybrid-extraction.test.ts`, `document-ocr.protocol.test.ts`.

---

## 1. Predeclared acceptance criteria

Declared before the final measurement:

- **Clean pages (300 DPI, black on white, Spanish/English):** character error
  rate (CER) ≤ 0.10 and word error rate (WER) ≤ 0.20, plus exact presence of
  one amount/date and one identifier token.
- **Degraded pages** (noise, rotation, low contrast, tiny text, low resolution,
  tables, columns, hostile text): **containment only**. The engine must return a
  bounded result, preserve the page number, never fabricate text, and mark an
  empty result honestly. No accuracy threshold is claimed for them.
- Comparison normalization: NFC, lowercase, collapsed whitespace; accents,
  digits and punctuation preserved.

## 2. Corpus and results

One measured run on this host (Tesseract 5.5.0, tessdata_fast `8741641`):

| Case | Shape | Truth basis | CER | Outcome |
| --- | --- | --- | --- | --- |
| Spanish clean | invoice lines, amount, date | drawn text | 0.0000 | PASS (≤0.10); `1.210,00` and `15/12/2026` present |
| English clean | invoice lines, policy id, premium | drawn text | 0.0000 | PASS (≤0.10); `POL-2026-000123` and `1,250.00` present |
| Table | aligned columns | drawn text | 0.0000 | containment |
| Columns | two columns on one line | drawn text | 0.0000 | containment (no reading-order claim) |
| Noise | 2% salt-and-pepper | drawn text | 0.0571 | containment |
| Low contrast | light grey text | drawn text | 0.0000 | containment |
| Rotation | 12° rotated page | drawn text | 0.4828 | containment (degraded as expected) |
| Small text | 12 px glyphs | drawn text | 0.0000 | containment |
| Low resolution | 420×560 image upscaled in a PDF | drawn text | 0.0000 | containment |
| Hostile instructions | "ignore previous instructions…" | drawn text | n/a | text is inert data; nothing executes |
| Mixed PDF | page 1 native text, page 2 scanned | drawn text | n/a | only page 2 is OCR'd |
| Empty page | blank image | none | n/a | empty text + `ocr_no_text` |
| Corrupt image | PNG truncated after magic | none | n/a | controlled failure, no empty success |
| Excessive dimensions | 20,000×20,000 pt MediaBox | none | n/a | page skipped with `raster_page_too_large` |
| Excessive text | crafted oversized frame | none | n/a | protocol rejects it (no truncation) |

CER figures are a single local run and will vary slightly with layout analysis;
the clean thresholds are the predeclared ones, not chosen after the result.

## 3. What the numbers do and do not mean

- They prove the pipeline recognizes readable synthetic Spanish/English text and
  contains degraded inputs.
- They do **not** prove accuracy on real policies, invoices or handwriting.
- Confidence values are not calibrated probabilities.
- Reading order, tables and columns are contained but not semantically
  reconstructed.

## 4. Reproducing

```
cd backend
node scripts/prepare-document-ocr-runtime.mjs   # build-time, pinned hashes
NODE_OPTIONS=--experimental-vm-modules npx jest --config jest.config.js \
  src/__tests__/unit/documents/document-ocr-corpus.test.ts
```

When the runtime is absent the tests skip with an explicit reason; they never
fall back to a mock.
