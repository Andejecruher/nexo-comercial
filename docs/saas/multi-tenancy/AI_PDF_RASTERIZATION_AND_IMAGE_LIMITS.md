# PDF Rasterization and Image Limits (Phase 2.8F.5.2)

**Status:** implemented inside the isolated document sandbox. No image ever
leaves the sandbox: the child returns bounded text and provenance only.

**Related:** `AI_LOCAL_OCR_IMPLEMENTATION.md`,
`AI_OCR_SANDBOX_SECURITY_VERIFICATION.md`, `AI_DOCUMENT_CONTENT_SECURITY.md`,
`AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md`.

---

## 1. Why rasterization exists

Tesseract recognizes images, not PDF text. A scanned or image page must first be
rendered into pixels. The renderer is PDF.js (already pinned for native text) and
the authorized canvas is `@napi-rs/canvas@1.2.1` (MIT, Skia).

## 2. Where it happens

Inside the Bubblewrap sandbox, in `ocr-child.mjs`:

1. the PDF is opened with the hardened F.5.1 options (`isEvalSupported: false`,
   no streaming/fetch, no system fonts, password refused, bounded images);
2. each requested page is rendered at the candidate DPI into a private canvas;
3. the PNG is passed on stdin to the pinned Tesseract process;
4. only the recognized text and bounded quality metadata are framed back.

No rendering happens in the backend process, and no intermediate image is
written outside the sandbox tmpfs (it is not written at all: it stays in
process memory).

## 3. Limits applied *before* allocating

| Limit | Value | Basis |
| --- | --- | --- |
| Candidate DPI | 300 | measured candidate, not a universal requirement |
| Minimum DPI | 150 | below this the page is rejected, never silently degraded |
| Maximum DPI | 300 | never above the candidate |
| Page width | 5,000 px | new cap |
| Page height | 5,000 px | new cap |
| Pixels per page | 12,000,000 | A4 at 300 DPI ≈ 8.7 MP, so a full page fits |
| Pages rasterized per attempt | 30 | existing page cap |
| PNG per page | 8 MiB | bounded frame |
| Tesseract TSV per page | 16 MiB | bounded engine output |
| OCR text total | 256 KiB | existing document text cap |

Resolution reduction is explicit and recorded: when a page at 300 DPI would
exceed a cap, the child computes the largest scale that fits, floors the
effective DPI, and refuses the page when the result is below 150 DPI. The frame
carries `requestedDpi`, `effectiveDpi`, `width`, `height` and `scalePermille`,
and the parent re-validates all of them.

The memory bound is the sandbox cgroup (768 MiB for the OCR stage) plus a
256 MiB V8 heap cap. One page is in flight at a time; the canvas is released
after each page.

## 4. Images admitted by the pipeline

Only the formats already authorized by the document validator: PNG, JPEG and
WebP, with magic-byte sniffing, declared-MIME equality, SHA-256, byte cap and
pixel cap checked by `sharp` before OCR. No format was added for OCR.

The OCR child re-checks the image magic against the MIME type before invoking the
engine. A corrupt or truncated image is a controlled engine failure, never an
empty success.

## 5. What the renderer never does

- no JavaScript evaluation, no OpenAction, no embedded file execution;
- no external reference or URI fetch;
- no font download, no system font;
- no write outside the private tmpfs;
- no unbounded image decode: `maxImageSize` is 20 MP, the document image cap.

## 6. Measured behavior

- A4 page at 300 DPI rendered as 2480×3509 (8.7 MP) inside the sandbox.
- A page with a 20,000×20,000 pt MediaBox is rejected as
  `raster_page_too_large` and reported as a skipped page.
- The low-resolution synthetic page still OCRs within the caps.

## 7. Limitations

- The caps are per page; accumulation across pages is bounded by the process
  memory limit, not by a separate accounting of decoded bitmaps.
- The PDF.js renderer is not a security boundary by itself; the sandbox,
  structural inspector and protocol validation are the controls.
- Rendering is deterministic for the same bytes and pinned versions, but no
  cross-version pixel equality is claimed.
