# Node.js Runtime Modernization Report (Phase 2.8F.5.3.1)

**Status:** backend, frontend and CI runtimes modernized from the end-of-life
Node.js 20 to **Node.js 24.24.0 LTS (Krypton)**, pinned with the official image
digest. Node.js 22 LTS was evaluated first and **rejected for a material
incompatibility** with the isolated OCR runtime. No deployment, publish,
commit or GCP change was made.

**Repository:** `Andejecruher/nexo-comercial`, branch `develop`.

---

## 1. Why the runtime changes

The official Node.js release page (`nodejs.org/en/about/previous-releases`,
fetched 2026-12-15) reports:

| Major | Latest | Last updated | Status |
| --- | --- | --- | --- |
| 20 (Iron) | v20.20.2 | 2026-03-24 | **EOL** |
| 22 (Jod) | v22.24.0 | 2026-12-07 | LTS |
| 24 (Krypton) | v24.24.0 | 2026-12-07 | LTS |
| 26 (Lithium) | v26.15.0 | 2026-12-07 | LTS |

Node.js 20 receives no fixes. `@google-cloud/secret-manager@8.1.0` also
declares `engines.node >= 22`, so staying on 20 was not an option for F.5.3.

## 2. Candidate evaluation

### 2.1 Node.js 22.24.0 LTS - REJECTED

Node 22 satisfies the SDK engines and passed the credential suites, the GCP
adapter PostgreSQL tests and the API/worker/frontend containers. It **failed
the isolated OCR runtime**:

```
document-ocr-sandbox.test.ts  ✕ rasterizes a scanned PDF page inside the sandbox
                             ✕ OCRs only the requested page of a mixed PDF
document-ocr-corpus.test.ts  ✕ low resolution pdf: bounded, honest ...
```

The sandbox child (768 MiB cgroup, `MemoryMax`) aborts with:

```
RangeError: WebAssembly.instantiate(): OutOfMemoryError:
  Cannot allocate Wasm memory for new instance
  at lazyllhttp (node:internal/deps/undici/undici)
```

That is a material incompatibility: the rasterization path cannot complete
within the existing security bound. Raising the memory cap to fit a runtime was
rejected as weakening a containment limit without evidence that it is safe.

### 2.2 Node.js 24.24.0 LTS - SELECTED

The same OCR suites pass under 24.24.0 (`23/23` across the two suites), the
SDK requires only `>=22`, and every backend/frontend suite passes. This is the
documented alternative required by §1 of the phase prompt, not a silent major
change: the decision, the failing evidence and the alternative are recorded
here and in the acceptance document.

**Pin:** `node:24.24.0-alpine`, multi-arch index digest
`sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4`
(amd64 manifest `sha256:f20c179292581ef2924be1cd1ccbde34a37d485fe5fa4abeca0cb703c3b20b53`,
Alpine 3.25). Local tarball `v24.24.0` verified against the official
`SHASUMS256.txt`; OpenSSL 3.5.10, ABI `modules=137`.

## 3. Runtime inventory: before / after

| Reference | Class | Before | After |
| --- | --- | --- | --- |
| `backend/Dockerfile` base | build/dev/test | `node:20-alpine` | `node:24.24.0-alpine@sha256:0b0195…` |
| `backend/Dockerfile` runner | API/worker runtime | `node:20-alpine` | `node:24.24.0-alpine@sha256:0b0195…` |
| `frontend/Dockerfile` base | build/dev/test | `node:20-alpine` | `node:24.24.0-alpine@sha256:0b0195…` |
| `frontend/Dockerfile` prod | frontend runtime | `node:20-alpine` | `node:24.24.0-alpine@sha256:0b0195…` |
| `.github/actions/setup-node-pnpm` | CI test/build | Node 20, pnpm 10 | **Node 24.24.0, pnpm 10.34.10** |
| `.nvmrc` | developer runtime | absent | **24.24.0** |
| `backend/package.json` engines | declaration | absent | `>=24.24.0` |
| `frontend/package.json` engines | declaration | absent | `>=24.24.0` |
| Docker Compose | orchestration | builds from Dockerfile | unchanged (inherits the pin) |
| Document runtime (PDF.js/Tesseract/canvas/tessdata/bwrap) | document | assembled from the backend runtime | **preserved**, no fusion, now runs on Node 24 |
| OCR runtime | document | same | **preserved** |
| Frontend tests | test | vitest on host | vitest under Node 24.24.0 |
| Host developer runtime | dev | 24.22.3 | unchanged (not repo-controlled) |

No `latest` tag is used. The digest is the multi-architecture index digest, so
the pin is reproducible on the supported platforms.

## 4. Backend compatibility

| Area | Finding |
| --- | --- |
| Prisma 5.22 / Prisma Client | validate, generate, migrate deploy on a fresh disposable database (107 migrations) and every PostgreSQL suite pass |
| OpenSSL | Node 24 ships OpenSSL 3.5.10; the Alpine image installs `openssl`; Prisma engine works |
| Express / Supertest / Jest 29 / TypeScript 5.9 | full backend and PostgreSQL suites pass |
| pnpm 10.34.10 | frozen-lockfile install succeeds in Docker and on the host |
| Native dependencies | `sharp`, `@napi-rs/canvas`, `unrs-resolver` are N-API; `@grpc/grpc-js` is pure JS; no ABI-specific rebuild was needed |
| Cryptography / JWT / WebSocket | suites pass |
| Google Cloud clients (Pub/Sub, Tasks, Storage) | import and suites pass; no cloud call was made |
| Historical AI adapters | suites pass |
| Workers / migration scripts | worker starts and stops cleanly; Prisma migrations applied |

No package was updated preventively. The only dependency changes are the
Secret Manager SDK and the two scoped transitive pins documented in
`AI_SECRET_MANAGER_SDK_COMPATIBILITY_VERIFICATION.md`.

## 5. Docker verification (local, no push)

| Check | Evidence |
| --- | --- |
| Reproducible install | `pnpm install --frozen-lockfile` inside both images |
| Prisma generate | build stages completed |
| Native deps / certificates / OpenSSL | image build and runtime checks completed |
| Non-root user | existing `USER node` preserved |
| Backend image | `nexo-comercial-api:f531-node24` (`6d081942139d`), `node --version` → v24.24.0 |
| API start | `/health` → `{"status":"ok"}` with synthetic config and a disposable PostgreSQL |
| API shutdown | SIGTERM → `[Shutdown] Servidor cerrado limpiamente.`, exit 0, not OOM |
| Worker start/shutdown | `worker.started` → `worker.stopping`/`worker.stopped`, exit 0 |
| Frontend image | `nexo-frontend:f531-node24` (`a40218e3773e`), `node --version` → v24.24.0, HTTP 200 |
| Docker Compose compatibility | compose builds from the same Dockerfiles; no compose change needed |
| Published/deployed | **no** |

Health check of the API required synthetic, non-secret environment values and a
disposable PostgreSQL 16 container; no production credential was loaded.

## 6. Document runtime preservation

The parser/OCR runtime keeps its own isolation: Bubblewrap, read-only runtime,
allowlisted environment, per-attempt tmpfs, memory/PID/CPU limits, no network,
no database, no secret. The modernization changed only the Node binary that
hosts it. Evidence: the full document unit suites (sandbox supervisor, native
PDF corpus, OCR sandbox, OCR corpus, hybrid extraction, protocol) pass under
24.24.0. Tier 2 production isolation remains **pending**.

## 7. Rollback strategy (not executed)

Revert, in this order:

1. `.nvmrc`, `engines` in both `package.json`, the CI action (`node-version`,
   pnpm version).
2. The four `FROM` lines in `backend/Dockerfile` and `frontend/Dockerfile` to
   the previous digest/tag.
3. `@google-cloud/secret-manager` from `backend/package.json` and the lockfile
   (the adapter still fails closed without it).
4. The two scoped `overrides` in `pnpm-workspace.yaml`.
5. Re-run `pnpm install` and the full regression.

Risks: Node 20 is EOL (no security fixes); the SDK cannot run on 20; the
lockfile override exists to respect the release-age policy. Rollback is a
deliberate owner decision, not a default. Node.js 20 must not be presented as a
safe long-term destination.

## 8. Commands (all under Node 24.24.0 unless noted)

```
node --version
npx prisma validate --schema=./prisma/schema.prisma
npx prisma generate --schema=./prisma/schema.prisma
npx tsc --noEmit
npx tsc --noEmit -p tsconfig.test.json
npm run lint
npm run build
npm test
npm run test:postgres
cd frontend && npm test && npx tsc --noEmit && npm run build
docker build -f backend/Dockerfile --target runner -t nexo-comercial-api:f531-node24 .
docker build -f frontend/Dockerfile --target prod -t nexo-frontend:f531-node24 .
```

Results are recorded in `AI_PHASE_2.8F.5.3.1_ACCEPTANCE.md`.
