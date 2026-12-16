# OCR Sandbox Security Verification (Phase 2.8F.5.2)

**Claim verified on this host:** the local OCR stage runs inside the same
Bubblewrap boundary as the F.5.1 PDF parser. It can read only the document bytes
it is given plus its read-only runtime, cannot reach the network, PostgreSQL,
storage, the repository or any credential, cannot write outside its private
tmpfs, is bounded in time, CPU and memory, and cannot outlive its deadline.
**This is Tier 1 local evidence, not production isolation approval.**

**Environment:** Linux, Node `v24.22.3`, Bubblewrap `0.11.1`, systemd user
session with delegated cgroup v2, unprivileged user namespaces enabled.

---

## 1. Boundary for the OCR stage

```
systemd-run --user --scope -p MemoryMax=768M -p MemorySwapMax=0 \
  -p TasksMax=48 -p CPUQuota=100% \
  bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL --clearenv \
    --setenv LANG=C ... \
    --ro-bind /usr /usr ... --ro-bind <node-runtime> /runtime/node \
    --ro-bind <pdfjs-dist> /runtime/pdfjs \
    --ro-bind <canvas> /runtime/canvas \
    --ro-bind <canvas> /runtime/node_modules/@napi-rs/canvas \
    --ro-bind <ocr-runtime> /runtime/ocr \
    --ro-bind <ocr-child.mjs> /runtime/ocr.mjs \
    --tmpfs /tmp --dev /dev --proc /proc --remount-ro / --chdir /tmp \
    prlimit --nofile=64 --cpu=110 --as=6GiB -- \
    node --max-old-space-size=256 /runtime/ocr.mjs
```

The Tesseract process is spawned **by the child inside the same sandbox**
(shared mount, PID, network and user namespaces). It is not started by the
backend, and there is no code path that runs OCR outside Bubblewrap: if the
sandbox cannot be established the adapter returns `unavailable`.

`RLIMIT_AS` is 6 GiB because the Skia native addon reserves more virtual address
space than the text-only child; it is an outer guard, while the cgroup memory
limit and the V8 heap cap are the effective limits.

## 2. Tests (real processes, no mocks)

`backend/src/__tests__/unit/documents/document-ocr-sandbox.test.ts` runs the real
engine and the real sandbox.

| ID | Guarantee | Evidence |
| --- | --- | --- |
| OCR-01 | real engine works | Spanish synthetic image recognized (`FACTURA`, `María`, `1.210,00`) |
| OCR-02 | real rasterization | scanned PDF page rendered inside the sandbox with bounded DPI and pixels, text recognized |
| OCR-03 | selective OCR | mixed PDF: only the requested page is OCR'd |
| OCR-04 | excessive dimensions | oversized MediaBox → page skipped with `raster_page_too_large`, no invented text |
| OCR-05 | corrupt image | controlled engine failure, never empty success |
| OCR-06 | empty page | empty text with `hasText: false` and `ocr_no_text` |
| ISO-01 | no network | sentinel TCP listener receives zero connections |
| ISO-02 | no inherited environment | exactly `HOME,LANG,LC_ALL,PATH,PWD,TZ`; sentinel secret and `DATABASE_URL` absent |
| ISO-03/14 | no host filesystem, read-only runtime | home, `.ssh`, repository and `/etc/passwd` are `ENOENT`; writing into `/runtime/ocr` is `EROFS`; language model readable |
| ISO-05 | process-group kill | grandchild marker absent from `ps` after the deadline |
| ISO-06 | timeout | a sleeping child is killed at the wall-clock deadline (`timeout`, retryable) |
| ISO-04 | memory bound | the allocator dies, the supervisor survives and completes a later call |
| ISO-13 | cleanup | no `attempt-*` directory remains |
| fail-closed | no sandbox | `bwrap` absent → `unavailable`, never a plain child process |

## 3. Honest limitations (Tier 1)

| Control | Tier 1 reality |
| --- | --- |
| Memory | effective via cgroup scope when delegated; otherwise approximate |
| CPU | `RLIMIT_CPU` and `CPUQuota`; the OCR suite exercises the deadline, not a dedicated CPU busy loop |
| PIDs | cgroup `TasksMax` when delegated; the PID namespace bounds visibility otherwise |
| Filesystem | minimal read-only mounts, not a filesystem MAC policy |
| Seccomp | not applied at Tier 1 |
| Kernel | shared host kernel; no defense against a kernel exploit |
| Portability | `bwrap`, user namespaces and systemd delegation are host prerequisites |

Tier 2 (one container per job, `--network none`, read-only root,
`--cap-drop ALL`, `no-new-privileges`, seccomp, cgroup limits, no
service-account token) remains the production requirement. The dedicated
document container was **not** built or deployed, so Tier 2 is **not approved**.

## 4. What is not claimed

- No production sandbox approval from local Tier 1 tests.
- No forensic erasure: tmpfs destruction is the effective cleanup.
- No OCR engine vulnerability-free claim: Tesseract parses hostile images, and
  the boundary limits what a compromise can reach.
- No language-model integrity beyond the pinned SHA-256 verified at build time.
