# AI Provider and External Effects Audit (Phase 2.8F.0)

**Date:** 2026-12-14 · **Branch:** `develop` · **Status:** audit and architecture
only. No provider was enabled, no credential value was read, no external call
was made, and no code, schema, migration, permission, capability or gate was
changed.

This document records what the repository actually contains. It is not a
commercial availability statement: an implemented interface is not an approved
provider, and a fake adapter is not a real integration.

---

## 1. Repository state

- Working tree: uncommitted changes from Phase 2.8E are preserved (modified
  source, tests and documents; untracked migrations 97-101, new services and
  documents). Nothing was committed, pushed, merged or deployed.
- Inventory verified in this phase: **96 Prisma models, 64 enums, 102 migration
  directories**, last migration `00000000000101_durable_quotation_cases`.
- Regression figures from Phase 2.8E.6 are **historical** and are not re-used
  here as freshly executed evidence. This phase changed no functional code.
- CodeGraph index (`.codegraph/`) exists and was used for structural queries.
  It was not re-synced because no code changed.

---

## 2. Provider and adapter inventory

Legend for **state**: `functional` = an adapter exists and is wired;
`fake` = deterministic test double; `stub` = honest fail-closed default;
`historic` = legacy path kept for compatibility; `blocked` = no approved
provider exists.

| Component | File | Interface / entry | Consumer | Credential (class) | Config source | Ownership | Operations | Timeout | Retry | Rate limit | Idempotency | Uncertain | Observability | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| LLM provider factory | `backend/src/ai/providers/provider.factory.ts` | `ProviderFactory.create` | Orchestrator, `ai.service`, AI worker | none itself | none | platform | select provider by name | n/a | n/a | n/a | n/a | n/a | provider name in run row | functional |
| OpenAI-compatible LLM | `backend/src/ai/providers/openai.provider.ts` | `AIProvider.generate` | `NvidiaService`, health check | `NVIDIA_API_KEY` | env schema + direct env in service | platform | chat completion, tools, streaming | caller (`AI_TIMEOUT_MS`) | none in adapter | none in adapter | none | provider error surfaces as unavailable | usage normalized in memory only | functional |
| Anthropic LLM | `backend/src/ai/providers/anthropic.provider.ts` | `AIProvider.generate` | Factory when agent provider is `anthropic` | `ANTHROPIC_API_KEY` read directly from `process.env` | direct `process.env` | platform | chat completion, tools, streaming | caller | none in adapter | none in adapter | none | unavailable response on missing key | usage normalized in memory only | functional, gated by agent config |
| NVIDIA multimodal / Riva STT | `backend/src/services/ai/nvidia.service.ts`, `backend/src/services/multimodal-test/providers/riva-stt.provider.ts`, `nvidia-vision.provider.ts` | `AIProvider`, test pipelines | AI runs, internal multimodal test endpoints | `NVIDIA_API_KEY`, Riva function id | env schema | platform | vision, audio transcription | `NVIDIA_*_TIMEOUT_MS` | `NVIDIA_RIVA_MAX_RETRIES` (transient gRPC only) | none | none | not modelled | no token ledger | functional for test/internal use |
| WhatsApp Cloud API | `backend/src/services/whatsapp/whatsapp.provider.ts` | `WhatsAppProvider.send*` | Outbox processor, campaigns, FSM replies | Per line: `whatsappAccessToken`, `whatsappAppSecret`; global `WHATSAPP_*` | `CommunicationLine` row + env | tenant line (legacy historical rows allowed) | text, media, template, interactive, reaction, read receipt, media download/upload | `httpTimeoutMs` from line config | Outbox retry owns it; provider does not | PostgreSQL token bucket per line/tenant/destination | Outbox lease; no provider idempotency key | send timeout can leave an unknown delivery state | typed Meta errors, counters | functional, commercial gates default-off |
| Meta webhook | `backend/src/controllers/webhook.controller.ts`, `middlewares/metaSignature.middleware.ts` | GET verification, POST ingestion | Inbound ingestion | `WHATSAPP_VERIFY_TOKEN`; line `whatsappAppSecret` for HMAC | env + `CommunicationLine` | platform + tenant lines | verify, signature check, parse | n/a | n/a | n/a | dedupe by provider message id (inbox) | n/a | structured logs | functional |
| GCS media storage | `backend/src/services/media/gcs-media-storage.ts` | `GcsMediaStorage.put/get/delete` | Messaging, tickets, media routes | ADC / service account | `GCS_MEDIA_BUCKET` | platform bucket, tenant-prefixed objects | upload, download, delete, recover | SDK defaults | SDK defaults | none | object key is server-generated | not modelled | provider error codes | functional |
| GCS URL signer | `backend/src/services/storage/gcs-url-signer.ts` | `GcsUrlSigner.getSignedUrl` | Media URLs, exports | `GCS_SIGNER_SERVICE_ACCOUNT` + ADC (IAM `signBlob`) | direct `process.env` | platform | V4 signed GET URLs | n/a | n/a | n/a | deterministic per object+expiry | n/a | typed signer errors | functional |
| Google Drive storage | `backend/src/services/ine/google-drive-file-storage.provider.ts` | `FileStorageProvider` | INE/export paths | OAuth client id/secret + refresh token | env | platform | upload/read | SDK defaults | SDK defaults | provider quota | none | not modelled | SDK errors | functional (historic INE surface) |
| Document AI OCR | `backend/src/services/ine/google-document-ai-ocr.provider.ts` | `OcrProvider.process` | INE flow, multimodal test pipeline | ADC (cloud platform scope) | `GOOGLE_CLOUD_PROJECT_ID`, `DOCUMENT_AI_LOCATION`, `DOCUMENT_AI_PROCESSOR_ID` | platform | OCR of one document | none in adapter | none | provider quota | none | none | error status only, never the token | functional, but **not** the private document pipeline |
| Private document native PDF | `backend/src/services/documents/document-extraction.adapters.ts` | `NativePdfTextExtractor` | Document worker | none | n/a | tenant pipeline | extract page text | job budget | job retry | work class `document` | processing result identity | job status | result metadata | **stub** (`native_pdf_parser_not_authorized`) |
| Private document OCR | same file | `DocumentOcrAdapter` | Document worker | none | n/a | tenant pipeline | OCR | job budget | job retry | work class `document` | processing identity | job status | result metadata | **stub** (`ocr_adapter_not_authorized`) |
| Structured extraction | `backend/src/services/extraction/extraction-provider.port.ts` | `StructuredExtractionProvider` | Extraction worker | none | n/a | tenant pipeline | extract fields from page text | limits in input | job retry | work class (worker) | extraction result identity | job status | provider id/version in evidence | **stub** (`UnavailableStructuredExtractionProvider`) + fakes |
| Quotation adapter | `backend/src/services/quotations/quotation-adapter.port.ts` | `QuotationAdapter.quote` | Quotation worker | none in the fake | n/a | tenant case | request quotation | request deadline | max attempts 3 | no fair cursor (see §6) | idempotency key + request hash (in-memory replay map) | `uncertain` outcome | request/result rows, hashes | **fake only** (`FakeQuotationAdapter`, `simulated: true`) |
| External AI tool | `backend/src/ai/runners/external-tool.runner.ts` | `ExternalToolRunner.execute` | AI tool runner | Logical reference via empty `EXTERNAL_TOOL_CREDENTIAL_CATALOG` | `AiTool` row + env | tenant-owned `AiTool` | HTTP JSON request | capped 250 ms – 15 s | none | none | none | not modelled | tool call row | **blocked/closed** by empty catalogue and default-off gates |
| Email | `backend/src/services/email/` | mail provider | Invitations, notifications | `MAILTRAP_API_TOKEN` (declared) | `MAIL_PROVIDER` + env | platform | send transactional mail | `MAIL_SEND_TIMEOUT_MS` | not verified | provider | none | not modelled | logs | functional for platform mail |
| Inbound transport | Pub/Sub push (`/pubsub/*`) | `pubsub-push-auth.middleware.ts` | Inbound ingestion | OIDC identity | `PUBSUB_PUSH_AUDIENCE`, `PUBSUB_PUSH_SERVICE_ACCOUNT_EMAIL` | platform | push delivery | n/a | redelivery | provider | inbox dedupe | n/a | auth failures logged | functional |
| Background dispatch | Cloud Tasks or polling | `BACKGROUND_EXECUTION_BACKEND` | Workers | `TASKS_SERVICE_ACCOUNT_EMAIL` | env | platform | dispatch | n/a | queue retry | provider | durable row is the authority | n/a | task logs | functional |
| Local media tools | `ffmpeg-media.tools.ts` | ffmpeg/ffprobe | Multimodal test | none | `FFMPEG_PATH`, `FFPROBE_PATH` | platform | transcode/probe | pipeline budget | n/a | n/a | n/a | n/a | pipeline logs | functional, internal |

No multicotizador provider, insurer API, browser runner, payment provider or
subscription provider exists. The only "quotation provider" is the simulated
adapter.

---

## 3. Production defaults are fail-closed

Verified in source during this phase:

- `UnavailableNativePdfExtractor`, `UnavailableDocumentOcrAdapter` and
  `UnavailableStructuredExtractionProvider` are the defaults wired by the
  worker and routes; each returns `unavailable`, never fabricated data.
- `EXTERNAL_TOOL_CREDENTIAL_CATALOG` is frozen empty, so no external tool can
  resolve a credential.
- Quotation gates (`QUOTATION_SIMULATED_ADAPTER_ENABLED`,
  `QUOTATION_REQUEST_WORKER_ENABLED`, `TENANT_QUOTATION_CASES_ENABLED`) default
  to `false`; the DTOs expose `simulated: true` and the database CHECK forbids
  presenting a simulated result as a real insurer offer.
- Tenant capabilities are a closed catalogue and every capability defaults to
  `false`; no grant is created by this phase.

---

## 4. Secret inventory (names and locations only)

**No secret value was printed, read into a document or copied.** Only names,
classes and responsibilities are recorded.

### 4.1 Environment-level secrets

| Name | Class | Responsibility |
| --- | --- | --- |
| `DATABASE_URL` | connection secret | PostgreSQL DSN |
| `ENCRYPTION_KEY` | symmetric key (AES-256-GCM) | encrypts provider tokens at rest |
| `HMAC_INDEX_KEY` | HMAC key | searchable privacy-preserving indexes |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | signing secrets | session tokens |
| `NVIDIA_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | provider API keys | LLM / multimodal |
| `OPENAI_BASE_URL` | endpoint config (not secret) | OpenAI-compatible base URL |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_ID`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID` | provider credentials / identifiers | legacy platform WhatsApp line |
| `GCS_MEDIA_BUCKET`, `GCS_PUBLIC_BUCKET`, `GCS_PRIVATE_MEDIA_BUCKET` | resource identifiers | storage targets |
| `GCS_SIGNER_SERVICE_ACCOUNT` | service identity | V4 URL signing via IAM |
| `GOOGLE_CLOUD_PROJECT_ID`, `DOCUMENT_AI_LOCATION`, `DOCUMENT_AI_PROCESSOR_ID` | identifiers | Document AI OCR |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_DRIVE_REFRESH_TOKEN` | OAuth credentials | Google Drive storage |
| `PUBSUB_PUSH_AUDIENCE`, `PUBSUB_PUSH_SERVICE_ACCOUNT_EMAIL` | OIDC verification config | inbound push authentication |
| `TASKS_SERVICE_ACCOUNT_EMAIL` | service identity | Cloud Tasks OIDC |
| `MAILTRAP_API_TOKEN` | provider API key | transactional email |
| `POSTGRES_PASSWORD` | container secret | local/compose database |

### 4.2 Persisted provider credentials (`CommunicationLine`)

| Column | Class | Storage | Notes |
| --- | --- | --- | --- |
| `whatsapp_access_token` (`Text`) | bearer token | application-level AES-256-GCM ciphertext | decrypted in `communication-line-cache.service.ts`; legacy plaintext accepted by `decryptOrRaw` |
| `whatsapp_app_secret` (`VarChar(255)`) | HMAC secret | same | used for `X-Hub-Signature-256` and `appsecret_proof` |
| `whatsapp_phone_number_id`, `whatsapp_business_account_id`, `whatsapp_app_id` | identifiers (metadata) | plaintext | not secrets, but tenant-sensitive |

Line `metadata` may also carry a `verifyToken` for webhook verification
(written by the AI configuration controller). It is metadata JSON, not a
dedicated secret column.

### 4.3 Secret references and header configuration (`AiTool`)

| Field | Class | Behaviour |
| --- | --- | --- |
| `external_auth_env_key` | logical reference | resolved only through the closed catalogue; never `process.env[reference]` |
| `external_headers` | configuration | only `accept`, `content-type`, `user-agent` allowed; CR/LF rejected |
| `external_url`, `allowlist_domains` | configuration | HTTPS + explicit host allowlist |

### 4.4 Container and file locations

- `backend/.env.example` (names only), `backend/.env` and `.env.saas-dev` exist
  locally and are **not** read for values in this phase.
- `docker-compose*.yml` declares `DATABASE_URL`, `POSTGRES_*`,
  `PRISMA_CONNECTION_LIMIT_*`, Pub/Sub emulator settings and ports.

No secret was found in a DTO, log statement or document produced by this
phase. The code avoids logging tokens (Document AI logs only a reason; the
line cache never logs values).

---

## 5. Effect-capable aggregates (existing)

| Aggregate | Model | Identity | Fence | Receipt |
| --- | --- | --- | --- | --- |
| Outbound message | `OutboxEvent` | id + tenant | lease + status | provider response id persisted |
| Workflow external effect | `WorkflowStepEffect` | `(executionId, stepId, operation, invocationOrdinal)` | `attemptToken` + conditional update | `result`, `resultHash`, `errorCode` |
| AI tool call | `AiToolCall` | `(runId, invocationOrdinal)` | `attemptToken` + `requestHash` | `outputPayload`, `errorMessage` |
| Quotation request | `QuotationRequest` | `(tenantId, caseId, idempotencyKey)` | `attemptToken`, lease, deadline | `result`, `resultHash`, `QuotationResult` |
| AI run | `AiRun` | id | lease, deadline, `attemptToken` | `modelResponse`, status |

These are the reuse candidates for external-effect intent. None of them is a
budget ledger, and none stores provider usage or cost.

---

## 6. Confirmed findings (code-level evidence)

Each finding is an observed property of the code, not a hypothesis.

**F-01 · No budget or usage ledger.**
`AiRun` stores `provider` and `model` but no input/output tokens or cost. Usage
is normalized in memory (`AIUsage`) and discarded. There is no reservation,
settlement or consumption table. Outbound rate limits and concurrency
semaphores are technical capacity, not monetary budgets.

**F-02 · Quotation work is outside the fair cursor (E6-F04).**
`QuotationRepository.claimNext` selects `quotation_requests` globally ordered
by `created_at` with `FOR UPDATE SKIP LOCKED`, and never calls
`TenantWorkScheduler.markServed`. The closed work-class catalogue is
`outbox | bulk | workflow | ai | document`; there is no quotation class.
A tenant with a large backlog can therefore occupy a quotation worker while a
tenant with one request waits, and there is no per-tenant in-flight cap for
this consumer. (This is the effective evidence behind E6-F04; it is a fairness
gap, not a correctness or isolation defect.)

**F-03 · Provider credentials live in the line row, decrypted in process
memory.**
Tokens are encrypted with a single application key and cached decrypted in a
process-local map with a TTL. `bypassCache` is opt-in by the caller. There is no
secret manager, no per-credential version, no rotation record, no revocation
record and no audit of reads. `decryptOrRaw` accepts legacy plaintext, so a row
that was never encrypted is silently usable.

**F-04 · Credential selection can fall back to a default line.**
`WhatsAppProvider.post` resolves the line with
`allowDefault: lineContext?.allowDefault ?? true`. The default lookup is scoped
by `tenantId` only when the caller supplies one; legacy webhook paths that omit
it query any active default WhatsApp line. Whether a reachable caller exercises
that path cross-tenant was **not** proven in this phase; it is a potential
fallback gap that needs a directed test.

**F-05 · Secrets are read outside the central env schema.**
`anthropic.provider.ts` reads `process.env.ANTHROPIC_API_KEY` directly and
`gcs-url-signer.ts` reads `process.env.GCS_SIGNER_SERVICE_ACCOUNT` directly,
while both are also declared in `env.config.ts`. This bypasses schema
validation and the documented central access point.

**F-06 · SSRF protection is literal-URL validation, not connection-level.**
`http-safety.ts` documents this explicitly. It blocks private literals,
loopback, link-local, metadata hostnames and IPv4-mapped IPv6, but does not
resolve DNS or pin the resolved address, so DNS rebinding remains possible.
Redirects are refused (`redirect: 'manual'`), responses are bounded to 1 MiB
and must be JSON, headers are allowlisted. There is no egress policy, no proxy
and no connect-time address check.

**F-07 · Idempotency is internal and process-local where it exists.**
`FakeQuotationAdapter` keeps its replay map in memory, so replay equivalence is
lost on restart. `QuotationRequest` persists an idempotency key and request
hash, but no provider-side idempotency capability is declared anywhere. There
is no exactly-once claim between PostgreSQL and any external system.

**F-8 · `uncertain` has no reconciliation path.**
`QuotationRequestStatus` and workflow effect statuses include terminal
`uncertain`, and the handoff records that no administrative reconciliation is
implemented or authorized. There is no reconciler actor, permission or audit
trail, and no rule that prevents a second request from laundering the same
effect.

**F-09 · External tool execution is closed but not fully re-proven at the
network layer.**
The credential catalogue is empty, headers are allowlisted, the domain
allowlist is mandatory, HTTPS is required, redirects fail and responses are
bounded. What is missing is connection-level destination control (F-06) and a
provider-operation catalogue; the `AiTool` row can still carry an arbitrary
allowed URL configured by an administrator.

**F-10 · No per-tenant provider policy.**
`AiAgent`/`AiTool` have an `ownerScope` and `tenantId`, and `CommunicationLine`
has a `tenantId`, but there is no record of which provider operations a tenant
is allowed to use, no data-processing policy binding and no availability
policy. Selection is by configuration, not by an authorization decision.

---

## 7. Potential risks (not confirmed vulnerabilities)

- A tenant administrator with AI-configuration authority could point an
  external tool at any HTTPS host they also allowlist; the empty catalogue only
  blocks authenticated calls. Mitigated today by gates and no approved
  provider; requires a policy test.
- A caller that forgets `bypassCache` could use a rotated or deactivated
  credential until TTL expiry. The code documents the requirement; it is not
  enforced by the type system.
- The Google Document AI OCR adapter is functional but transfers document
  content to a third party. It is used by INE/test surfaces, not by the private
  tenant document pipeline; using it there would be a privacy decision, not a
  wiring change.
- In-memory replay maps and caches are per process; a second worker instance
  does not share them.

---

## 8. What is real, fake, stub, historic or blocked

| Category | Items |
| --- | --- |
| Real adapters (functional) | WhatsApp Cloud API, Meta webhook, GCS storage, GCS signer, Google Drive, Document AI OCR (INE/test), NVIDIA LLM/multimodal/Riva, email, Pub/Sub, Cloud Tasks |
| Fake | `FakeQuotationAdapter`, `FakeStructuredExtractionProvider`, `ScriptedStructuredExtractionProvider`, `HostileFakeExtractionProvider`, fixture native extractors |
| Stub / fail-closed | `UnavailableNativePdfExtractor`, `UnavailableDocumentOcrAdapter`, `UnavailableStructuredExtractionProvider` |
| Historic | INE OCR/storage services, legacy WhatsApp line columns, historical platform agent scope |
| Blocked | real multicotizador, real AI provider for tenant private documents, productive PDF parser, productive OCR for private documents, browser automation, external tools with credentials, commercial quotation |

---

## 9. Non-claims

- No commercial availability, capacity, SLA or provider contract is claimed.
- No real document, credential or customer data was used.
- No parser or OCR engine is approved.
- The audit is based on source inspection and CodeGraph queries, not on a new
  full regression run; historical test counts are not presented as new proof.

---

## Phase 2.8F.1 addendum

The credential portion of this audit is now implemented as a non-productive
boundary: 3 metadata models (migration 102), exact-owner resolver, operation
lease, version lifecycle, rotation/revocation, audit types and a `SecretStore`
port with a fake backend. The GCP adapter is unavailable; no credential was
migrated and no provider was enabled. The external-effects, budget, parser and
reconciliation findings remain open for later checkpoints.

## Phase 2.8F.2 update

F-02 (no durable usage accounting) is addressed at the boundary level:
reservation, settlement, uncertainty, overage and an append-only ledger now
exist. `AiRun` itself was not given native usage columns; adapters still
normalize usage in memory and no real provider usage has been counted. F-01
and the external-effect findings remain for 2.8F.3. Evidence is synthetic.
