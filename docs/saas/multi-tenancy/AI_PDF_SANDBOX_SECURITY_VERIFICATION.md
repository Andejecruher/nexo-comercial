# PDF Sandbox Security Verification (Phase 2.8F.5.1)

**Claim verified on this host:** a PDF parser child can read only the bytes it
is given, cannot reach the network, PostgreSQL, storage, the repository or any
credential, cannot write outside its private tmpfs, is bounded in time, CPU and
memory, and cannot outlive its deadline. **This is Tier 1 local evidence, not
production isolation approval.**

**Environment:** Linux, Node `v24.22.3`, Bubblewrap `0.11.1`, systemd user session
with delegated cgroup v2 (`memory`, `pids`, `cpu`), unprivileged user
namespaces enabled.

---

## 1. How isolation is built

`DocumentSandboxSupervisor` runs:

```
systemd-run --user --scope -p MemoryMax=512M -p MemorySwapMax=0 \
  -p TasksMax=32 -p CPUQuota=100% \
  bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL --clearenv \
    --setenv LANG=C ... \
    --ro-bind /usr /usr --ro-bind /bin /bin --ro-bind /lib /lib --ro-bind /lib64 /lib64 \
    --ro-bind <node-runtime> /runtime/node \
    --ro-bind <pdfjs-dist> /runtime/pdfjs \
    --ro-bind <parser-child> /runtime/parser.mjs \
    --tmpfs /tmp --dev /dev --proc /proc --remount-ro / --chdir /tmp \
    prlimit --nofile=64 --cpu=25 --as=3GiB -- \
    node --max-old-space-size=192 /runtime/parser.mjs
```

- `--unshare-all`: user, PID, network, mount, IPC, UTS and cgroup namespaces.
- `--clearenv` + explicit `--setenv`: no host variable reaches the child
  (`PWD` is set by the wrapper to `/tmp`).
- Only the Node runtime, PDF.js and the child script are mounted read-only.
  The home directory, repository, Docker socket, cloud config and credentials
  are not mounted.
- The private root is remounted read-only; `/tmp` is a per-process tmpfs.
- The systemd scope is used only when the host delegates cgroup v2; otherwise
  the supervisor falls back to rlimits and reports `rlimit_approximate`.
- `prlimit` adds file, CPU-time and address-space guards.

`@napi-rs/canvas` is not mounted and is never imported: text extraction does not
need it. PDF.js prints a bounded warning about the missing optional module and
continues.

## 2. Tests (real processes, no mocks)

`backend/src/__tests__/unit/documents/document-sandbox.supervisor.test.ts`
runs a real child inside the real sandbox.

| ID | Guarantee | Evidence |
| --- | --- | --- |
| ISO-01 | no network | sentinel TCP listener on `127.0.0.1`; child connection is never `connected` |
| ISO-02 | no inherited environment | child reports exactly `HOME,LANG,LC_ALL,PATH,PWD,TZ`; a sentinel `DATABASE_URL` is absent |
| ISO-03 | no host filesystem | reads of home, `.ssh`, repository and `/etc/passwd` return `ENOENT` |
| ISO-04 | memory bound | heap allocator is killed; supervisor survives and completes a later attempt |
| ISO-05 | process-group kill | grandchild marker is absent from `ps` after the attempt |
| ISO-06 | timeout | sleeping child is killed at the wall-clock deadline |
| ISO-07 | input cap | oversized/zero input rejected before spawn |
| ISO-08 | output cap | over-cap text is rejected, never truncated into a result |
| ISO-09 | page forgery | decoder rejects duplicate/out-of-range pages, bad quality, mismatched lengths |
| ISO-10 | encrypted PDF | refused, never prompted (corpus suite, Ghostscript-generated encrypted file) |
| ISO-11 | determinism | identical bytes produce identical page text twice |
| ISO-12 | no tenant identifier | input carries bytes, caps, digest only |
| ISO-13 | cleanup | no `attempt-*` directory remains |
| ISO-14 | read-only root | writes to `/` and `/usr` fail; `/tmp` succeeds |
| ISO-15 | unprivileged | child runs as a non-root uid inside a user namespace with `--cap-drop ALL` |
| ISO-16 | fenced settlement | covered by the existing PostgreSQL fencing tests and the budget suite |
| ISO-17 | no secret inheritance | sentinel value absent from child environment |

The child protocol output is also adversarial: the parent recomputes text
lengths, validates UTF-8, rejects NUL, caps total text, and rejects any
authority-like key (`tenantId`, `providerId`, `operation`, `credential`,
`budget`, `attemptToken`, `url`, `path`, `storageKey`).

## 3. Honest limitations

| Control | Tier 1 reality |
| --- | --- |
| Memory | effective via cgroup scope when delegated; otherwise approximate (`--max-old-space-size` + outer `RLIMIT_AS`). V8 reserves multiple GiB of virtual address space, so `RLIMIT_AS` alone is not a tight cap. |
| CPU | `RLIMIT_CPU` and cgroup `CPUQuota`; a busy loop is killed, but this is not a scheduler guarantee. |
| PIDs | cgroup `TasksMax` when delegated; a PID namespace otherwise bounds visibility, not count. |
| Filesystem | no host secrets are mounted; this is not a filesystem MAC policy. |
| Kernel attack surface | shared host kernel; seccomp is not applied at Tier 1. |
| Portability | `bwrap`, user namespaces and systemd delegation are host prerequisites; absence yields `unavailable`, never a plain child process. |

Tier 2 (one container per job, `--network none`, read-only root, `--cap-drop
ALL`, `no-new-privileges`, seccomp, cgroup limits, no service-account token)
remains the production requirement and was **not** deployed.

## 4. What is not claimed

- No production sandbox approval from local tests.
- No forensic erasure: tmpfs destruction is the effective cleanup.
- No defense against a kernel exploit.
- No protection guarantee for a future OCR engine (F.5.2).
