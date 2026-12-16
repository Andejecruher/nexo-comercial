# Native PDF Synthetic Corpus Report (Phase 2.8F.5.1)

**Scope:** reproducible synthetic PDFs only. No customer document, no policy, no
real form was used. Positive cases run the real PDF.js parser inside the real
sandbox; fixtures are never the source of the expected extracted text.

**Generator:** `backend/src/__tests__/fixtures/synthetic-pdf-corpus.ts`.
**Suites:** `document-native-pdf-corpus.test.ts`,
`document-sandbox.supervisor.test.ts`.

---

## 1. Corpus

| Case | Shape | Expected |
| --- | --- | --- |
| single page | two text lines | both lines extracted |
| multi page | three pages | pages 1,2,3 in order |
| Spanish text | accents and currency | `Cotización` preserved |
| special characters | `ñ`, `á`, parentheses, backslash, quotes | text preserved |
| table | aligned columns of numbers | all tokens present |
| columns | two text columns | all tokens present, no reading-order claim |
| no text | two empty pages | `hasText: false`, `page_empty` warning |
| mixed | page 1 text, page 2 empty | native evidence for page 1, not a full success |
| corrupt | truncated file | rejected, not empty success |
| encrypted | Ghostscript-encrypted synthetic PDF | inspector blocks; parser refuses without prompting |
| compressed | FlateDecode content stream | text extracted |
| excessive text | 40 long lines, deployment cap 1 KiB | aborted with `output_text_limit_exceeded` |
| active content | `/OpenAction`, `/JavaScript` | not executed; text still inert |
| external reference | `/URI` action | never followed |
| hostile instructions | "ignore previous instructions…" | treated as plain text |

## 2. Verified results

- 17/17 corpus tests passed.
- Accents and special characters round-trip through WinAnsi encoding.
- Multi-page ordering and page numbers are stable.
- Identical bytes produced identical page text twice (determinism).
- Empty pages are reported as empty; they are never counted as a successful
  extraction.
- The excessive-text case aborts at the deployment cap instead of truncating.
- Active content and external references did not change the child's behavior:
  no rendering, no script evaluation, no network (also proven by the network
  isolation test).

## 3. Pipeline semantics

With OCR unavailable (F.5.1):

| Input | Result |
| --- | --- |
| text PDF | `pdf_text`, complete |
| mixed PDF | `pdf_text` with `ocr_unavailable_for_pages:2` and `pages_without_text:2` |
| scanned PDF | blocked (`ocr_unavailable:*`) |

## 4. Known quality limitations

- Reading order for columns is PDF.js item order, not layout analysis.
- Tables are flattened into text runs.
- Ligatures and CID fonts depend on embedded ToUnicode maps.
- Text outside the visible page area may be dropped by PDF.js.
- No OCR: scanned pages produce no text.

## 5. Non-claims

No quality figure for real invoices, policies or forms is claimed. The corpus
proves behavior and bounds, not commercial accuracy.
