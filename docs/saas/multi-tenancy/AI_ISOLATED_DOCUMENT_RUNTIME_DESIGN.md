# Isolated Document Runtime Design (Phase 2.8F.5.0)

**Status:** design only. No sandbox is implemented, no parser or OCR engine is
installed, and no document is processed by it. `withDocumentTimeout` bounds
waiting, not execution; this document does not claim otherwise.

**Related:** `AI_DOCUMENT_CONTENT_SECURITY.md`,
`AI_PRIVATE_DOCUMENT_PROCESSING_IMPLEMENTATION.md`,
`AI_NATIVE_EXTRACTION_AND_OCR_ADAPTERS.md`,
`AI_PDF_PARSER_DEPENDENCY_APPROVAL.md`,
`AI_LOCAL_OCR_DEPENDENCY_APPROVAL.md`,
`AI_SERVICE_IDENTITY_REQUIREMENTS.md`, `AI_DOCUMENT_PROCESSING_OWNERSHIP_AND_AUTHORIZATION.md`.

---

## 1. Security claim this design must earn

> Given one bounded document and no other input, a parser or OCR engine can
> read only that document, can write only to a per-job scratch area, cannot
> reach the network, PostgreSQL, storage, the repository or any credential,
> cannot survive its deadline, and cannot make the trusted parent accept a
> result it did not produce under the job's fence.

That claim is **not** earned by spawning `child_process`. It requires kernel
isolation (namespaces/cgroups/container) plus a validated protocol.

## 2. Assets and adversaries

Assets: tenant document bytes, tenant identity, provider credentials, database
access, the worker host, the result aggregate and its page evidence.

Adversary: a document crafted to exploit the parser or OCR engine; a compromised
or buggy engine; a child that lies about pages; a child that ignores abort.

Trusted: the `DocumentProcessingWorker` supervisor (it already holds the lease,
attempt token, deadline, authority and storage read port). Untrusted: every byte
produced by the document and every byte produced by the child.

## 3. Components

```
DocumentProcessingWorker (trusted, owns DocumentProcessingJob)
  │  - claim, lease, attemptToken, deadlineAt
  │  - revalidate authority, read owned private object, check SHA-256/size
  │  - enforce input caps and PDF structural inspection
  ▼
DocumentSandboxSupervisor (trusted, no tenant data beyond the bytes)
  │  - spawn isolated parser child with bytes on stdin
  │  - request text pages; request rasterized pages for OCR candidates
  │  - spawn isolated OCR process per candidate page (PNG on stdin)
  │  - validate every output frame, cap bytes, kill process group
  ▼
[ parser child ]  Node + pinned pdfjs-dist + local CMaps/fonts (+ canvas for render)
[ ocr child    ]  pinned tesseract binary + pinned traineddata
  - no network, no DB, no secrets, no tenant identifiers, bounded fs/cpu/mem/pids
```

The supervisor never gives the child a tenant id, attachment id, storage key,
signed URL, lease, attempt token, permission set, correlation id or prompt. It
gives **bytes, MIME, page list, caps and deadline only**.

## 4. Execution tiers (honest distinction)

| Tier | Mechanism | Available in this dev host | Use |
| --- | --- | --- | --- |
| 0 | `child_process.spawn` + `env:{}` + timeout + process-group kill | yes | Unit tests of protocol and caps. **Never called isolation.** |
| 1 | `bwrap`/`unshare` namespaces: user, PID, net, mount, IPC, UTS; read-only binds; tmpfs; `--die-with-parent`; `prlimit` for rlimits | **yes** (`/usr/bin/bwrap`, `/usr/bin/unshare`, `/usr/bin/prlimit` verified; unprivileged user namespaces enabled; cgroup v2) | Development and CI integration tests; a hardened worker if approved. |
| 2 | Container per job: `--network none`, `--read-only`, non-root, `--cap-drop ALL`, `no-new-privileges`, seccomp, `--pids-limit`, `--memory`, `--cpus`, tmpfs, no service-account token | requires deployment infrastructure | **Recommended production tier.** |
| 3 | gVisor / microVM | not present | Optional future hardening. |

Tier 0 alone is not a security boundary. Tier 1 is a real kernel boundary for
namespaces and mounts, but memory/CPU limits via `prlimit` are approximate; the
production tier uses cgroup v2 limits. Tier 2 is the target.

## 5. Control matrix

| Control | Dev/CI (Tier 1) | Production (Tier 2) | How it is proven |
| --- | --- | --- | --- |
| Separate process or container | `bwrap` child process | one container per job or per stage | `ps`/`/proc` shows a distinct PID in a new PID namespace |
| Unprivileged user | `--uid 65534 --gid 65534` (or an unprivileged uid) | `runAsNonRoot`, `runAsUser: 65534` | Child reports `uid`; parent asserts `!= 0` |
| CPU limited | `prlimit --cpu=<s>`; cgroup if delegated | `--cpus=1`, `cpu.max` | Busy loop is killed at the CPU bound |
| Memory limited | `prlimit --as=<bytes>` + Node `--max-old-space-size` | `--memory=512m`, `memory.max` | Allocator test is OOM-killed, supervisor survives |
| Bounded filesystem | read-only bind of runtime + assets; tmpfs `/tmp` | read-only root; tmpfs `/tmp` `size=32m` | Child attempts a write outside `/tmp`; denied |
| Read-only root | `--ro-bind` for every runtime path | `--read-only` | Same test |
| Isolated temp dir | per-job `tmpfs` mount | per-job tmpfs or `emptyDir` with size limit | Two jobs cannot see each other's files |
| No network | `--unshare-net` | `--network none` + egress policy | Child tries DNS/TCP to a sentinel; no connection |
| No credentials | `env -i`; no metadata proxy; no mounted secrets | no service-account token, no secret volume | Child enumerates env and tries metadata IP; both empty/denied |
| No `DATABASE_URL` | empty environment | empty environment | Child cannot find a PG URL; parent observes no new PG backend |
| No general environment | allowlist: `LANG`, `LC_ALL`, `TZ`, parser config | same | Child prints env keys; asserted equal to allowlist |
| Effective timeout | supervisor wall clock + kill | same | Stuck child is killed at the deadline |
| Process-group termination | `detached:true`, `kill(-pid, SIGKILL)` | container stop/kill | Child ignores SIGTERM; group is gone after the bound |
| Input limits | 10 MiB PDF / 20 MiB image / 30 pages / pixels | same | Oversized input is rejected before spawn |
| Output limits | per-frame and total caps (text 256 KiB; PNG per page bounded) | same | Child emits oversized frame; parent aborts |
| Cleanup | supervisor finally: close, TERM, KILL, wait, rm tmp | runtime destroys the container and tmpfs | No surviving PID, no leftover file |
| Recovery | lease expiry + new attempt token; late child fenced | same | Kill supervisor mid-parse; job retried; no late result |

## 6. Why `child_process` alone is not isolation

A child inherits the same kernel, user, filesystem and network namespace unless
the parent creates new ones. `env:{}` hides variables but not files, sockets or
the database credentials reachable through files or metadata. `AbortSignal`
only works if the child cooperates; a native parser or WASM engine may ignore
it. `withDocumentTimeout` therefore bounds the *parent's wait*, and the
process-group `SIGKILL` bounds *survival*, but neither bounds what the child can
reach while it runs. The design uses namespaces for reach and cgroups for
resources; Node timeouts are only a second layer.

## 7. Wire protocol (length-prefixed, closed)

### 7.1 Input to the parser child (stdin, once)

```
magic   "NDX1"                          4 bytes
header  uint32BE length + JSON          { version: 1, stage: "text",
                                          mimeType, maxBytes, maxPages,
                                          timeoutMs, sha256 }
payload uint64BE length + PDF bytes     length equals maxBytes-checked input
```

The child validates the magic, version, JSON schema (closed), the SHA-256 and
the payload length before parsing. Any mismatch aborts with a bounded code.

### 7.2 Parser child responses (stdout, framed)

```
magic   "NDO1"
header  uint32BE length + JSON          { version: 1, kind: "text" | "render" |
                                          "error", pageNumber?, code?,
                                          textBytes?, warnings? }
payload uint64BE length + bytes         text UTF-8 or PNG
```

- `text` frames carry one page each: `pageNumber`, normalized text, method,
  warnings, quality (closed keys).
- After the text stream, a `render` request/response sequence is used only for
  OCR candidates: supervisor sends `{kind:"render", pageNumber, dpi}`; child
  answers one PNG frame per request. One page in flight, never a burst.
- `error` frames carry a bounded code from the closed taxonomy and no stack
  trace, path or provider body.
- stderr is capped (16 KiB) and stored only as a digest plus a bounded code;
  it is never logged verbatim.

### 7.3 OCR child (one page per process)

PNG bytes on stdin, `tesseract stdin stdout -l spa+eng --psm 6` (exact parameters
pinned at approval). stdout is capped; stderr is capped. Exit code and timeout
are classified.

## 8. Output validation (parent, never the child)

The supervisor rejects the whole result if any of these fails:

- frame magic/version/length; payload length equals declared; total bytes cap;
- page numbers are integers, unique and inside `1..pageCount`;
- text is valid UTF-8, per-page and total byte caps, no NUL;
- method is `native_pdf` or `ocr`; a page is never silently reclassified;
- closed quality/warnings keys; no authority-like keys (`tenantId`,
  `providerId`, `operation`, `credential`, `budget`, `attemptToken`, `url`);
- all-empty output is `blocked`, not success;
- SHA-256 of each page text is recomputed by the parent;
- the child's declared `extractorId/version` equals the pinned values.

## 9. Failure taxonomy → job state

| Code | Meaning | Job state |
| --- | --- | --- |
| `sandbox_unavailable` | no approved runtime | `blocked` |
| `parser_not_authorized` | adapter not approved | `blocked` |
| `pdf_encrypted` | password required | `blocked` (never prompt) |
| `pdf_active_content` | inspector rejection | `blocked` |
| `pdf_page_limit_exceeded` | over cap | `blocked` |
| `input_too_large` | over byte cap | `blocked` |
| `timeout` | wall clock exceeded | `failed` (retryable bounded) |
| `oom_killed` | memory bound | `failed` (retryable bounded) |
| `sandbox_crashed` | non-zero/signal | `failed` (retryable bounded) |
| `output_invalid` | protocol/page/text violation | `blocked` (never retried as-is) |
| `no_text` | every page empty | `blocked` |
| `aborted` | cancellation/deadline | `cancelled`/`failed` per existing rule |

A local parser is not an external effect: a crash or timeout **releases** any
capacity hold; it must not become `uncertain`. `uncertain` stays reserved for
external effects whose side effect may exist.

## 10. Integration with `DocumentProcessingJob`

Preserved unchanged (owned by the worker, not the adapter):

- tenant, attachment and actor ownership rebuilt from rows;
- `sourceContentSha256` checked against the private object;
- `processingProfile`, `extractorVersion`, `requestHash`, `idempotencyKey`;
- `deadlineAt`, `attemptToken`, `leaseOwner`, `leaseExpiresAt`, `attempts`;
- page evidence, normalized text hash/bytes, result hash, immutable result;
- fenced settlement: a stale attempt writes zero rows.

The adapter replacement is only dependency injection:

```
worker.ts
  nativeExtractor: sandboxApproved ? new SandboxedNativePdfExtractor(...)
                                  : new UnavailableNativePdfExtractor()
  ocrAdapter:      sandboxApproved ? new SandboxedDocumentOcrAdapter(...)
                                  : new UnavailableDocumentOcrAdapter()
```

The sandboxed adapters implement the existing ports
(`NativePdfTextExtractor`, `DocumentOcrAdapter`) with the existing input shapes
(`bytes`, `pageCount`/`pageNumbers`, `timeoutMs`, `signal`). No new aggregate,
no `AiRun`, no copy of the document into another table.

## 11. Limits proposed for F.5.1/F.5.2

| Limit | Value | Basis |
| --- | --- | --- |
| Input PDF | 10 MiB | existing `DOCUMENT_LIMITS.maxPdfBytes` |
| Input image | 20 MiB | existing |
| Pages | 30 | existing |
| Text out | 256 KiB | existing |
| Native stage timeout | 30 s | existing |
| OCR stage timeout | 120 s | existing |
| Render DPI | 200–300, capped pixels | new, to be measured |
| Sandbox memory | 512 MiB | proposed, to be measured |
| Sandbox CPU | 1 core | proposed |
| PIDs | 32 | proposed |
| tmpfs | 32 MiB | proposed |
| Output frame | 8 MiB | proposed |

No existing limit is raised.

## 12. Cleanup and recovery

- `finally`: close stdin, `SIGTERM`, bounded wait (500 ms), `SIGKILL` to the
  process group, wait for exit, remove the per-job directory.
- If the supervisor dies, `--die-with-parent`/container lifetime kills the
  child; the job lease expires and a new attempt claims it.
- The old attempt token fences any late result. No child output is ever written
  directly to the database.
- `unlink` is not secure erasure; the container/tmpfs destruction is the
  effective cleanup, and no forensic-erasure claim is made.

## 13. Test plan (to implement in F.5.1/F.5.2)

| ID | Guarantee | Test |
| --- | --- | --- |
| ISO-01 | no network | sentinel TCP listener + DNS name; child attempts connect; assert zero connections |
| ISO-02 | no env/credentials | child returns `Object.keys(process.env)`; assert only allowlist |
| ISO-03 | no database | child cannot resolve `DATABASE_URL`; parent asserts no new PG backend |
| ISO-04 | memory bound | child allocates beyond the limit; assert killed, job failed, parent alive |
| ISO-05 | process-group kill | child spawns a grandchild and ignores SIGTERM; assert whole group gone |
| ISO-06 | timeout | infinite loop; assert kill at the deadline |
| ISO-07 | input cap | oversized bytes rejected before spawn |
| ISO-08 | output cap | oversized frame aborted and rejected |
| ISO-09 | page forgery | duplicate/out-of-range page rejected |
| ISO-10 | encrypted PDF | synthetic encrypted PDF refused, no prompt |
| ISO-11 | determinism | same bytes twice → identical page hashes |
| ISO-12 | no tenant identifier | argv/env/stdin contain only bytes, caps and SHA-256 |
| ISO-13 | cleanup | no surviving PID and no leftover temp file |
| ISO-14 | read-only root | child write to `/` and repository path denied (Tier 1/2) |
| ISO-15 | unprivileged | uid ≠ 0 and no effective capabilities (Tier 1/2) |
| ISO-16 | fenced settlement | kill worker after parse; no result; retry succeeds |
| ISO-17 | no secret inheritance | sentinel env value absent from child memory output and logs |

Tests ISO-14/15 require Tier 1 (`bwrap`, available in this dev host) or Tier 2.
Tests ISO-04/06 in Tier 0 are approximate and must be labelled as such.

## 14. Production prerequisites

1. A dedicated parser/OCR image (no API image, no repository, no Prisma).
2. Non-root user, no capabilities, seccomp profile, `no-new-privileges`.
3. `--network none` and an egress policy that denies by default.
4. No service-account token mounted; no secret volume; empty env allowlist.
5. cgroup v2 memory/CPU/PID limits and a read-only root with a bounded tmpfs.
6. The container runtime owns cleanup; the supervisor only closes the protocol.
7. An approved parser and OCR dependency with pinned versions and checksums.

## 15. Acceptance criteria for F.5.1/F.5.2

- The parser and OCR adapters are implemented behind the existing ports and
  default-off gates, with the unavailable adapters still the default.
- ISO-01..ISO-17 pass at the tier claimed, with honest labels per tier.
- No real customer document, no network, no credential, no tenant identifier.
- Quality measured only on synthetic documents; no commercial classification.
- The object-stream relaxation, if any, is approved separately.
- Document budget integration (if approved) reserves before parse and settles
  by pages processed; a local failure releases, never `uncertain`.

## 16. Non-claims

- No sandbox exists yet.
- Tier 0 is not isolation.
- `bwrap` availability in one development host is not a production guarantee.
- No parser/OCR quality, memory figure or throughput is claimed.
- No retention or forensic-erasure guarantee is made.

## Phase 2.8F.5.1 implementation status (2026-12-15)

- Tier 1 implemented and tested with real Bubblewrap processes: namespaces,
  read-only minimal mounts, private tmpfs, allowlisted environment, process-group
  kill, wall-clock timeout, rlimits and optional systemd cgroup limits.
- The child is a separate Node process running pinned PDF.js; the API process
  never imports it.
- If the sandbox cannot be established, the adapter returns `unavailable`; there
  is no plain `child_process` fallback.
- Tier 2 (container per job) is still the production requirement and was not
  deployed.
- Evidence: `AI_PDF_SANDBOX_SECURITY_VERIFICATION.md`.

## Phase 2.8F.5.2 implementation status (2026-12-15)

- The OCR stage runs in the same Bubblewrap supervisor: Node child + pinned
  PDF.js rasterization (`@napi-rs/canvas@1.2.1`) + native Tesseract `5.5.0`,
  all inside one sandbox with no network, allowlisted environment, read-only
  mounts, private tmpfs and process-group kill.
- Intermediate images never cross the boundary: the child returns bounded text
  and provenance only (`NOO1` frames).
- The OCR stage has its own memory/heap/CPU caps (768 MiB cgroup, 256 MiB heap,
  `RLIMIT_AS` 6 GiB outer guard because of the Skia addon).
- Tier 2 remains unbuilt: the dedicated document container is still required for
  production. Evidence: `AI_OCR_SANDBOX_SECURITY_VERIFICATION.md`.

