# AI Provider Selection and Model Evaluation — F.5.4.0

**Date:** 2026-12-15. **Recommendation, not authorization:** OpenAI commercial
API, pinned `gpt-5.4-mini-2026-03-17`, text-only, non-streaming Chat
Completions over the existing controlled HTTPS boundary. Secondary:
Anthropic commercial API, `claude-sonnet-5-5`. Neither is approved, integrated,
called or available for tenant documents by this evaluation.

Read next: [provider contract](AI_STRUCTURED_EXTRACTION_PROVIDER_CONTRACT.md),
[integration plan](AI_PROVIDER_BUDGET_AND_CREDENTIAL_INTEGRATION_PLAN.md),
[acceptance and decisions A–L](AI_PHASE_2.8F.5.4.0_READINESS_ACCEPTANCE.md).

## 1. Selection basis

Choose a verifiable protocol and bounded integration before optimizing model
quality. Required: explicit model identity, schema-constrained text output,
reported usage, controlled destination/authentication, commercial data terms,
and no tools. Quality and account access are **not measured** here.

The official pages retrieved on 2026-12-15 changed the candidate shortlist:
`gpt-4.1-mini-2025-04-14` is **deprecated** and
`gpt-5-mini-2025-08-07` is **shut down**. Claude Sonnet 4.5 is listed as retired
on the direct Claude API. Existing model names in source are not evidence of
current hosted availability. Do not use a legacy alias as a new integration.

| Alternative | Exact candidate | Documented availability; not account verification | API / authentication | Schema support | Context / output limit |
| --- | --- | --- | --- | --- | --- |
| **Recommended: OpenAI** | `gpt-5.4-mini-2026-03-17` | Listed without deprecation on its official model page; account entitlement unverified | `POST https://api.openai.com/v1/chat/completions`, bearer API key | `response_format.type=json_schema`, `strict=true`; supported subset; refusal/truncation remain possible | 400,000 context; max input 272,000; max output 128,000. These are vendor limits, not our admission limits |
| **Secondary: Anthropic** | `claude-sonnet-5-5` | Active/latest; retirement not sooner than 2027-09-28 on Anthropic-operated platforms. Official docs describe dateless IDs from generation 4.6 onward as pinned snapshots | `POST https://api.anthropic.com/v1/messages`, `x-api-key` and fixed `anthropic-version` (current example: `2026-10-21`) | `output_config.format={type:json_schema,schema:…}`; supported subset; exceptions for refusal/output limit | 1M context; synchronous output 128K. Adaptive thinking is on by default; do not assume `thinking:disabled` is accepted |
| NVIDIA hosted NIM | `meta/llama-3.3-70b-instruct` | Public API reference exists; entitlement, lifecycle and service tier unverified | `POST https://integrate.api.nvidia.com/v1/chat/completions`, bearer API key | Retrieved **model-specific** closed request schema does not declare `response_format` or `guided_json`. General NIM features are not proof for this hosted endpoint | Meta model card: 128K context; hosted reference caps `max_tokens` at **4096**. Hosted input/context entitlement not independently specified |
| Self-hosted OpenAI-compatible | `meta-llama/Llama-3.3-70B-Instruct`, candidate serving engine vLLM | Weights require license/access; no deployment, GPU capacity, image/revision pin or endpoint exists here | Deployment-specific `/v1/chat/completions`; auth and TLS must be added/verified | Current vLLM docs expose JSON-schema structured outputs; engine/model/version combination must be pinned and tested | Model card: 128K shared context; output constrained by chosen serving configuration and remaining context, not an invented standalone limit |

## 2. Accounting, recovery and commercial terms

All prices below are **public list-price observations on 2026-12-15**, USD per
million tokens, not a quote, approved budget, invoice or forecast. No cached,
batch, promotional or enterprise discount is assumed for admission.

| Alternative | Reported usage | Price evidence | Idempotency / status | Timeout policy | Privacy / terms / dependencies |
| --- | --- | --- | --- | --- | --- |
| OpenAI | `usage.prompt_tokens`, `completion_tokens`, `total_tokens`, optional details including cached/reasoning tokens. Do not add detail counters to inclusive totals | Input **$0.75**, cached input **$0.075**, output **$4.50**. Model page states 10% uplift for regional processing; region is not selected | No contractual charge-deduplication guarantee established for this call. Stored-completion retrieval is not recovery for the proposed `store:false` path. No usable status lookup without stored result/receipt is established | Possible dispatch → execution/usage unknown; retain holds, no auto retry | API data not used to train by default absent opt-in; abuse monitoring ordinarily up to 30 days with exceptions. `store:false` does not mean ZDR. Services Agreement/DPA/account settings require review. **Zero new dependencies** for specialized transport |
| Anthropic | `usage.input_tokens`, `output_tokens`, cache creation/read counters. Total input includes all three input categories; output includes thinking | Input **$2**, output **$10**; cache/batch pricing is separate and not used in proposed admission | No Messages charge-deduplication or lost-response status guarantee established. Batch APIs are different operations and out of scope | Same conservative containment; no retry, even if SDK would retry | Commercial retention policy: deletion within 30 days, exceptions including flagged content/legal requirements; ZDR requires an actual arrangement and feature/model eligibility. Structured schemas may be cached up to 24 h since last use. Direct HTTP can add no package, but header policy changes are necessary |
| NVIDIA hosted | Reference returns prompt/completion/total tokens | **No verified production per-token tariff for this exact hosted model/tier** in the retrieved material. Trial access is not a production price or zero-cost guarantee; enterprise software/GPU costs are different products | Reference declares **202 + `NVCF-REQID`** for pending work. That is potential polling evidence, not proof of a usable endpoint, authentication, retention, deduplication or sufficient consumption evidence. Current transport does not expose those headers | Possible dispatch → uncertain; do not silently poll/retry; a separately catalogued status operation would need approval | Developer TOU linked by build.nvidia.com restricts User Content, including personal/confidential data, and distinguishes trials/pre-release from production. Actual product agreement unresolved. Existing OpenAI-compatible adapter is not a tenant contract |
| Self-hosted | OpenAI-compatible counts possible; reconcile with pinned tokenizer/template and server meter | No vendor per-token price: hardware, hosting, energy, license/support and operations need a capacity/TCO decision; **not free inference** | None unless designed and evidenced at the serving boundary | Cancellation of a socket does not prove generation or compute stopped | Data locality is a deployment property, not an automatic model guarantee. Meta custom Community License/AUP, logging, backups, telemetry and host subprocessors need review. Serving engine/image/weights/tokenizer are unpinned, so dependency approval is insufficient |

`max_completion_tokens` is documented to include visible and reasoning output
for OpenAI. This does **not** bound input, retries, other requests or additional
chargeable features. The proposed profile uses one choice, text only, no tools,
no predicted output, `reasoning_effort:none`, and no SDK retry. Effective
compatibility and complete usage behavior require a future synthetic-only
contract test. Anthropic's server tools can produce usage beyond a per-model
generation cap; server tools are excluded, not budgeted by assumption.

## 3. Why this order

1. **OpenAI first:** explicit dated snapshot, documented strict schema API,
   usage totals and public price; bearer authentication already fits the
   transport header boundary. The recommendation concerns integration risk,
   **not demonstrated extraction superiority**.
2. **Anthropic second:** documented structured schema support, pinned identity
   and public price. Requires fixed version-header support, model-specific
   thinking/accounting tests and a distinct privacy decision. It is not fallback.
3. **NVIDIA hosted not selected:** code reuse does not overcome missing
   model-specific schema evidence, production tariff/terms and unresolved
   pending-request semantics. A public 202 contract must not be reduced to “no
   status support,” nor inflated into proven reconciliation.
4. **Self-hosted deferred:** best potential control over locality, at the cost
   of a new serving/security/capacity program. Private/self-hosted IPs are
   deliberately rejected by today's destination resolver; do not add an
   allow-private switch to fit this checkpoint.

Automatic provider/model substitution is forbidden: different cost, data
processor, schema behavior or snapshot requires new approval and request identity.

## 4. Effective repository adapter inventory

Paths below are relative to `backend/src/`. Versions are installed-package
observations, not proposed upgrades. **B/C/G** means resource-budget /
CredentialResolver / external-effect-gateway integration on that adapter path.
`No/No/No` is not repaired by an environment variable or a tenant-owned AiRun.

| Adapter / file | Effective contract / dependency | Model / endpoint / credential source | Timeout / retry | Streaming / structured output / usage / tools | B/C/G and operational state |
| --- | --- | --- | --- | --- | --- |
| `ai/providers/provider.factory.ts` | `ProviderFactory.create → AIProvider` | `anthropic` → Anthropic; every other accepted provider → `NvidiaService`; no direct OpenAI API adapter selected here | delegates | delegates | No/No/No; historical selector, not provider authorization |
| `ai/providers/openai.provider.ts` | `AIProvider.generate`; installed `openai@6.35.0` (manifest `^6.35.0`) | `input.model`; **only** `https://integrate.api.nvidia.com/v1`; global `env.NVIDIA_API_KEY`. Configured alternative base URL explicitly rejected | Caller AbortSignal; no adapter SDK timeout/retry override. SDK 6.35.0 documents 10 min / 2 retries by default | Yes / **no `response_format`** / normalized usage in memory (stream uses last chunk) / tools mapped and `tool_choice:auto` | No/No/No; implemented historical NVIDIA protocol adapter, not a real private extraction provider |
| `ai/providers/anthropic.provider.ts` | `AIProvider.generate`; dynamic `@anthropic-ai/sdk`, **not installed or declared** | `input.model`; SDK endpoint not overridden; global `env.ANTHROPIC_API_KEY` | Caller signal; no local timeout/retry override; unavailable if SDK missing. Do not claim behavior of an uninstalled version | Yes / no `output_config` / normalized in memory / `tools` payload | No/No/No; historical adapter, unavailable on this installed tree |
| `ai/services/nvidia.service.ts` chat | `AIProvider`, wraps `OpenAIProvider`; installed OpenAI SDK | `nvidia/nemotron-3.5-lightning-30b-a3b` when using `NVIDIA_MODELS.chat`, otherwise delegated model; NVIDIA endpoint/global env key | delegates | Yes / no structured schema / delegate usage / delegate tools | No/No/No; no new private authorization |
| Same service, vision | `analyzeImage → Promise<string>`; OpenAI SDK | `meta/llama-3.2-90b-vision-instruct`; NVIDIA endpoint/global env key; sends image data | `NVIDIA_MULTIMODAL_TIMEOUT_MS`, default 30 s; **maxRetries:0** | No / prose only / discarded / none | No/No/No; historical/internal image analysis, excluded from first adapter |
| `ai/services/nvidia-riva.service.ts` | `transcribeAudio → Promise<string>`; `@grpc/grpc-js@1.14.4`, `@grpc/proto-loader@0.8.1`, local transcoder | `grpc.nvcf.nvidia.com:443`; runtime function id from `NVIDIA_RIVA_FUNCTION_ID`, global NVIDIA key. `NVIDIA_MODELS.audio` labels parakeet, but the function id drives actual routing | Default 20 s total; `NVIDIA_RIVA_MAX_RETRIES` default 1, bounded 0–2, transient gRPC codes under shared deadline | gRPC streaming / transcript, not extraction schema / input-size-duration metadata, no token ledger / no tools | No/No/No; historical/internal STT, excluded |
| `ai/services/multimodal.service.ts` | Orchestration `prepare`; NVIDIA service + private media store | No independent model/endpoint/key; delegates image/audio | Default 30 s enclosing bound; fallback response on satellite failure, not provider failover | No public extraction stream/schema/usage/tools | No/No/No; not the authorized private-document consumer |
| `services/multimodal-test/providers/nvidia-vision.provider.ts` | `ImageAnalysisProvider.analyze`, delegates NVIDIA service | Same vision model/endpoint/key | delegates | No / prose parsed for labels, not strict extraction / duration / none | No/No/No; internal test wrapper |
| `services/multimodal-test/providers/riva-stt.provider.ts` | `SttProvider.transcribe`, delegates Riva; `managesOwnRetries=true` | Same function/endpoint/key | delegates caller bound and Riva retry | gRPC internally / no extraction schema / input bytes, duration / none | No/No/No; internal test wrapper |
| `services/multimodal-test/providers/document-ai-ocr.provider.ts` + `services/ine/google-document-ai-ocr.provider.ts` | Test `OcrProvider` → shared `OcrProvider.process`; Google auth + `fetch` | Processor configured server-side; `https://<location>-documentai.googleapis.com/v1/projects/…/processors/…:process`; ADC, not CredentialResolver | No timeout/retry in shared adapter; enclosing pipeline bound is not proven socket cancellation | No / OCR layout, not semantic fields / confidence/pages, not tokens / none | No/No/No; existing legacy/test OCR, **not approved for private documents**; inspected only, no electoral functionality added |
| `services/multimodal-test/providers/native-document-text.stub.ts` | `DocumentTextExtractor.extractNativeText` | None | none | No / returns `null` / none / none | n/a; honest internal stub, separate from real private PDF runtime |
| `services/extraction/extraction-provider.fake.ts` | `StructuredExtractionProvider`; Fake, Scripted and Hostile variants; no dependency | `fake-extraction` / `fake-1`; no endpoint/key/model | immediate Promise; worker timeout wrapper | No / closed candidate shape; scripted output untrusted / **no usage metadata** / none | No/n/a/No; injected test doubles only |
| `services/extraction/extraction-provider.adapters.ts` | `UnavailableStructuredExtractionProvider` | `unavailable-extraction` / `none`; no endpoint/key | immediate unavailable | No / no result / none / none | No/n/a/No; **production default**, blocks honestly |
| `services/documents/sandbox/sandboxed-native-pdf.extractor.ts` | `NativePdfTextExtractor`; PDF.js 6.5.438 | Local isolated PDF runtime; no model/endpoint/key | Job/sandbox bounds; local recovery, not HTTP retry | No / page text and hashes / page accounting / none | **Yes/n/a/n/a** through mandatory native guard; default-off, not LLM |
| `services/documents/sandbox/sandboxed-document-ocr.adapter.ts` | `DocumentOcrAdapter`; PDF.js 6.5.438, canvas 1.2.1, contained Tesseract 5.5.0 | Local isolated OCR runtime; no remote model/endpoint/key | Job/sandbox bounds; local recovery, not HTTP retry | No / page text and hashes / OCR page accounting / none | **Yes/n/a/n/a** through separate OCR guard; default-off, not LLM |
| `services/documents/document-extraction.adapters.ts` | `UnavailableNativePdfExtractor`, `UnavailableDocumentOcrAdapter`, `FakeDocumentOcrAdapter` | Unavailable ids `unavailable/none`, fake `fake-ocr/fake-1`; no model/endpoint/key | Immediate outcome; fake respects pre-aborted signal | No / unavailable or invented fixture page text / no measured remote usage / none | n/a; unavailable production defaults and explicitly injected fake OCR only |
| `services/quotations/quotation-adapter.fake.ts` | `QuotationAdapter`; `FakeQuotationAdapter` only, no unavailable quotation class found | Synthetic local quote; no real insurer endpoint/key | Request deadline / bounded job attempts; uncertain terminal | No / simulated quotation contract / no resource ledger / none | No/n/a/No; not a semantic extraction provider or real offer |
| `ai/providers/openai.provider.health.ts` | `smokeCheckNvidiaProvider`, delegates OpenAI-compatible adapter | Hard-coded smoke model `openai/gpt-oss-20b`, same NVIDIA endpoint/global key | Delegates legacy SDK defaults | No / ping text only / unused / no tools | No/No/No; manual real-call helper, **not run** in this checkpoint |
| `services/multimodal-test/providers/image-header-metadata.provider.ts` | `MediaMetadataProvider`, local header parser | No model/endpoint/credential/dependency | Synchronous bounded header parsing in Promise; no retry | No / dimensions/header metadata, not semantic extraction / no tokens / none | n/a; local utility, not AI provider |
| `services/multimodal-test/providers/ffmpeg-media.tools.ts` | `FfprobeMetadataProvider`, `FfmpegVideoAudioExtractor`, `FfmpegVideoFrameExtractor`; OS ffprobe/ffmpeg | Local executable config; no model/endpoint/credential | 30 s tool bound, cancellation and termination grace; no retry | No / media metadata/audio/frames only / bytes-duration, not tokens / no model tools | No/n/a/n/a; local internal media utilities, not remote extraction providers |

Readiness helpers and test-local fakes do not add authorized providers.
There is no installed official Anthropic SDK, no configured self-hosted
semantic adapter and no direct OpenAI private-extraction consumer.

## 5. Official evidence register

Retrieved 2026-12-15, unauthenticated documentation only. No inference, Models
API, account console or cloud project was contacted. Recheck lifecycle, pricing
and terms before approval or a future real synthetic test.

| ID | Official source | Evidence / limitation |
| --- | --- | --- |
| O1 | <https://developers.openai.com/api/docs/models/gpt-5.4-mini> | Snapshot, context, output, endpoints, reasoning settings and public prices |
| O2 | <https://developers.openai.com/api/docs/guides/structured-outputs> | Schema subset, strict output, refusals and incomplete responses |
| O3 | <https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create> | Request, `max_completion_tokens`, `store`, usage and inclusive reasoning counters |
| O4 | <https://developers.openai.com/api/docs/guides/your-data> | API training/retention, account-specific ZDR, storage and cache exceptions |
| O5 | <https://openai.com/policies/business-terms/>; <https://openai.com/policies/data-processing-addendum/> | Services Agreement/DPA (effective 2026-01-01 on fetched pages); not proof of execution of a contract |
| O6 | <https://raw.githubusercontent.com/openai/openai-node/v6.35.0/README.md> | Exact installed SDK: retries, timeout and custom fetch; no transport equivalence established |
| O7 | <https://developers.openai.com/api/docs/models/gpt-4.1-mini>; <https://developers.openai.com/api/docs/models/gpt-5-mini> | Deprecated / shut-down shortlist exclusions |
| A1 | <https://platform.claude.com/docs/en/models/overview>; <https://platform.claude.com/docs/en/models/sonnet-5-5/overview> | Exact ID, snapshot semantics, lifecycle, limits and $2/$10 prices |
| A2 | <https://platform.claude.com/docs/en/build-with-claude/structured-outputs>; <https://platform.claude.com/docs/en/api/messages/create> | Schema API, fixed version-header example, usage and output-cap limitations |
| A3 | <https://platform.claude.com/docs/en/manage-claude/api-and-data-retention>; <https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data> | API/product separation, qualified ZDR/schema cache, standard retention and legal/safety exceptions |
| N1 | <https://docs.api.nvidia.com/nim/reference/meta-llama-3_3-70b-instruct-infer> | Model-specific request/response OpenAPI, 4096 output cap, usage, 202 headers |
| N2 | <https://build.nvidia.com/meta/llama-3_3-70b-instruct>; <https://developer.nvidia.com/legal/terms> | Build footer links developer TOU; personal/confidential data restrictions; product agreement takes precedence where applicable |
| N3 | <https://www.nvidia.com/en-us/data-center/products/ai-enterprise/> | Enterprise product is not a verified hosted-model token tariff |
| S1 | <https://raw.githubusercontent.com/meta-llama/llama-models/main/models/llama3_3/MODEL_CARD.md> | Exact model family, 128K context, custom license/AUP; not serving-output or hosting guarantee |
| S2 | <https://docs.vllm.ai/en/latest/features/structured_outputs/> | Current structured output protocol; removed `guided_json` is not a safe assumption for an unpinned server |

Context7 was consulted for OpenAI, Anthropic and NVIDIA API/SDK documentation.
Direct official sources control model-specific conclusions where generic
search results concerned a different model. NVIDIA trial-terms URL guesses
returned 404; the actual developer TOU linked by Build was retrieved instead.
The gated Hugging Face config returned 401; no credentials were supplied and
the official public Meta model card was used. Unknowns remain unknown.
