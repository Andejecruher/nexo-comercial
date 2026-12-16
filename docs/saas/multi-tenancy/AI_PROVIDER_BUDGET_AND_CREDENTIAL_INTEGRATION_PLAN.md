# AI Provider Budget and Credential Integration Plan — F.5.4.0

**Design only.** Reuse `CredentialResolver`, GCP Secret Manager, resource
reservations/ledger, human approval, `ExternalEffectGateway` and
`ControlledHttpsTransport`. **Do not enable the current gateway definition or
inject a real provider into the current extraction worker unchanged.**

## 1. Confirmed integration gaps

| ID | Current evidence | Required future work |
| --- | --- | --- |
| P-01 | `ExternalEffectKind` / migration 104 ownership trigger accepts only workflow step effect, AI tool call, quotation request and outbox event | Add an explicit `structured_extraction_job` binding to the **existing** gateway with tenant/source/attempt ownership. Never fabricate a tool call, quotation or workflow just to satisfy a FK |
| P-02 | Closed credential operations `llm.generate` / Anthropic / NVIDIA permit platform and tenant owners and use the platform-resolution gate | Add a dedicated tenant-only, security-sensitive extraction operation; do not reuse broad historical scope |
| P-03 | Closed production operation catalogue has 11 blocked entries; physical mirror immutable; LLM rows declare `provider_key` without provider evidence | New extraction operation and policies need a future additive migration; internal replay identity only, no invented provider dedupe |
| P-04 | Gateway budget plan uses static quantities (LLM rows reserve 1 input/1 output); success settles `hold.quantity` with `provider_reported` label | Real multidimensional upper reservation and validated actual-usage settlement; never relabel the reserved estimate as measured usage |
| P-05 | Gateway currently releases a non-408/non-429 4xx as `not_invoked`; malformed 2xx is uncertain before usage extraction | Provider-specific execution/usage/semantic classification; a 4xx alone is not a blanket non-consumption proof; schema failure never implies zero cost |
| P-06 | `ExternalOutputSchema` has no null/union/enum support; request walker depth 8 / 500 nodes; response guard strips authority fields | Dedicated closed provider-envelope/data codec **inside** gateway. Real Chat Completion envelope and generated schema do not fit generic assumptions unchanged |
| P-07 | `ExternalTransportResponse` exposes status/contentType/body/bytes only; no header receipt; transport has no AbortSignal | Allowlist necessary receipt headers; propagate deadline/cancellation to socket; never expose arbitrary response headers or follow redirects |
| P-08 | Reserve, openDispatch, binding completion and each-unit settlement are separate transactions; replay of confirmed binding returns no output | Transaction-aware operations + durable sanitized result/usage checkpoint + repair without provider resend |
| P-09 | Extraction port has no usage/certainty/cancellation; timeout exception becomes retryable; recovery was designed for fake/local provider | Preserve remote uncertainty across lease recovery, no retry after possible dispatch, fence stale results and allow usage-only late evidence |
| P-10 | `none` idempotency key is random attempt-token-derived; `internal_only` is physically reserved but rejected by catalogue guard and not dispatched by gateway | Implement stable **internal-only** identity on existing engine. A compatible re-drive must locate prior binding before new reservation/send |
| P-11 | Request/approval hashes are computed by distinct existing functions; job hash does not currently pin new provider policy/model/projection | Canonical shared identity contract including schema/projection/template/adapter/model/policy/limits; preserve distinction between domain identity digest and exact wire hash |
| P-12 | SDKs bypass pinned transport; historical model factory uses global env keys | New operation cannot import/call factory or legacy adapters as fallback |
| P-13 | `CredentialOperationPolicy.credentialKinds` is declared, but `CredentialResolver.resolve` does not select/check persisted `credentialKind`; lifecycle registration validates enum membership, not operation compatibility. Separate fresh synthetic diagnostic resolves a `session_cookie` under `llm.generate`; gate-off control refuses before store access | Before the first real adapter, enforce catalogued kind (`api_key`) against the owned persisted credential before secret access, with a wrong-kind negative test. This is not fixed or claimed covered by the 295 existing tests |

These are readiness findings, not fixes implemented here. Original migrations
remain immutable. F.5.4.1 needs explicit approval of the additive database
scope; “no migrations expected” would be an incorrect handoff.

## 2. Proposed credential contract

| Dimension | Candidate decision (pending) |
| --- | --- |
| Operation | `llm.openai.structured_extract` in credential/external/approval/reconciliation catalogues |
| Provider / purpose / kind | `openai` / `llm` / `api_key` |
| Exact owner | `{scope:'tenant', tenantId:<persisted job tenant>}` only; no line/platform fallback |
| Gate | Existing `provider_credentials.private_resolution`, plus explicit new adapter gate default-false, extraction/gateway/approval gates |
| Authorization | Existing live `CredentialAuthorizationPort`; resource ownership comes from job/source chain; permission possession alone is insufficient |
| Version | Active `ProviderCredentialVersion`, exact reference id + internal version bound in intent; exact numeric external Secret Manager version, never `latest` |
| Kind enforcement prerequisite | P-13: `api_key` must be checked against persisted metadata; declaring it in the catalogue is not current runtime enforcement |
| Store | Existing `GcpSecretManagerSecretStore` through `SecretStoreRegistry`; server-built reference with exact tenant namespace/provider/purpose |
| Lease | Resolve through existing resolver with `bypassCache:true`; final exact-version comparison; header injection only inside `lease.use`, dispose in `finally` |
| Revocation | Re-read active version/owner after store await and re-read principal/policy at invocation fence; no retrospective undo of already dispatched request |

The resolver currently revalidates version and owner after the store await,
but not principal membership at that point. The authorized consumer must
rebuild live principal authorization before invocation. A last database read
cannot provide instantaneous atomic revocation across PostgreSQL and a provider;
`RB-INV` stays open. A lease is checked at use entry, not continuously throughout
HTTP execution.

No real reference, secret, project, IAM policy, role, grant or tenant policy
is created. Retain Secret Manager 8.1.0, Node 24.24.0, exact transitive
overrides and the independent 768 MiB document runtime.

## 3. Proposed budget policy and admission

Reuse `ResourceBudgetPolicy`, `UsageReservation`, `UsageLedgerEvent`, existing
units and budget operation **`extraction.structured`**. The extraction adapter
must not reserve once and then let the gateway reserve again.

| Unit | Per-attempt admission recommendation | Settlement |
| --- | --- | --- |
| `requests` | Exactly 1; counts one external generation attempt, including a possibly invoked attempt | 1 when invocation/response is evidenced; never count it as provider-billed tokens. Before proven send: release; unknown dispatch: retain until evidence |
| `input_tokens` | First profile: reserve **272,000** (model's full documented input limit), regardless of smaller local estimate | Validated inclusive `prompt_tokens`, including cached input; cache details not added again |
| `output_tokens` | Reserve **8,192**; require `max_completion_tokens:8192`, one choice, no tools/prediction/audio | Validated inclusive `completion_tokens`, including reasoning; details not added again |

This deliberately conservative fixed input hold needs **no tokenizer package**.
It wastes admission capacity and may block useful work; that is preferable to
inventing a token/character guarantee. A daily provider-specific policy must
have enough available allowance for all three holds or execution is denied.
No numeric tenant daily allowance is approved here. Product/SRE must sign
finite daily limits for every dimension and choose operational concurrency;
proposed tenant concurrency remains 1. Never create an “unlimited” policy.

Local UTF-8-byte-based estimates can support preflight rejection/observability
only and must be labeled `estimated`, not a proven tokenizer bound. Context
includes template, schema and protocol overhead, not just document text.
If exact accounting needs a tokenizer later, obtain separate exact-version,
model-template and release-age approval first. Remote token counting is another
external data transfer/operation, not a free pre-admission shortcut.

For the first profile, the fixed input hold covers a successfully admitted call
within the documented model limit; over-context errors are handled without
silently reducing text. An authorized synthetic test must verify rejection and
usage behavior. This design is **not proof of a total currency billing cap**:
provider behavior, model drift, input, retries and optional billable features
all matter. Prices are not ledger units or billing functionality.

Policy resolution today prefers exact provider then global policy. The proposed
provider approval should require an **exact-provider** effective policy for
each dimension, or separately approve finite global policy fallback. Missing,
disabled, expired, insufficient or incompatible policy fails before dispatch.
All dimensions reserve atomically in the existing budget service.

### Usage settlement rules

1. Parse bounded protocol metadata independently from candidate JSON.
2. Require safe nonnegative integer usage with internally coherent totals and
   the expected pinned model/profile. Do not infer usage from response length.
3. A valid refusal, truncated output or schema-invalid candidate can still
   have confirmed token consumption: settle evidenced dimensions even when the
   semantic result is rejected.
4. Settle reported totals once; record source, receipt digest, adapter version
   and meter version without body/prompt/headers in the ledger.
5. Above-reserve reported usage is fully recorded as overage, not truncated.
   Contain the operation and block further admission pending policy review.
6. Missing/invalid usage retains the affected token holds as uncertain; known
   execution does not magically establish consumption.
7. For generic HTTP errors lacking sufficient zero-consumption evidence, retain
   uncertain holds. A proven pre-send denial can release with `not_invoked`.

## 4. Stable intent and transaction design

One engine, one existing extraction job, one binding per tenant/logical
operation/attempt. Proposed `internal_only` identity derives deterministically
from job id + operation + attempt ordinal, stored locally and never presented as
a provider's deduplication promise. Replaying a known uncertain/in-flight/terminal
identity must not call again. A fresh random attempt token is a writer fence,
not a new commercial identity or permission to retry.

Pin locally: tenant/principal/source chain; source/page hashes; domain schema
version/digest; minimization projection and template digests; exact model;
adapter version; provider-policy version/digest; wire request hash; credential
reference/version; reservation ids; job and gateway attempt tokens; attempt
ordinal; approval binding; absolute deadline. Never send this authority bundle
to the model.

| Boundary | Proposed atomic work | Current state / failure handling |
| --- | --- | --- |
| Admission transaction | Existing authorized job + immutable pins/request identity | Extend current job identity; do not reserve long before worker claim |
| Dispatch transaction | Lock/revalidate owned job attempt; reserve all dimensions; binding + budget links + consumed exact approval + invocation fence | Requires transaction-aware existing services. Current separate reserve/openDispatch does not provide this combined atomicity |
| Secret/network outside transaction | Use resolver, final live authorization/version/deadline check, then short invocation fence if authority changed while resolving; send only after fence commits | Never hold PG locks through Secret Manager, DNS or AI call. A committed invocation intent followed by crash is conservatively possibly invoked |
| Response checkpoint transaction | Fenced binding transport outcome + independently validated usage/uncertainty + all dimensional settlements + sanitized candidate checkpoint | Add transaction-aware settlement/receipt support to existing repository; no sequential partial dimensional settlement accepted as complete |
| Semantic completion transaction | Deterministic validated fields/evidence/result + extraction job checkpoint, adopting stored provider receipt | Can coincide with response checkpoint if validation has completed locally; otherwise durable bounded checkpoint permits local-only resume without re-generation |
| Quotation link transaction | Existing case/source/result ownership and readiness validation | Separate authorized domain action; never part of remote model authority |

Canonical body hashing must cover exactly the trusted serialized wire request.
Approval identity must also pin the server envelope and policy—not merely a
user data object that could later be wrapped in different instructions.
Gateway's current `now + 60s` hold deadline must not replace the job's deadline;
use the minimum of job lifetime, policy bound and actual remaining provider time.

If implementing atomic composition proves unsafe in scope, **stop and retain
gates off**; do not claim separate transactions are atomic. Orphan holds and a
terminal binding with unrecorded settlement/result require deterministic
local repair from a durable receipt. A recovery scanner may reuse the existing
extraction consumer/reconciliation domain; it must not become a second effects
engine, queue or resend loop.

## 5. Controlled transport versus SDK

Recommend an operation-specific HTTP codec on **`ControlledHttpsTransport`**,
not another HTTP client. It uses the approved Node runtime and no new package.

| Control | Existing boundary | Candidate integration |
| --- | --- | --- |
| Destination | Closed server URL, HTTPS port 443; every resolved IP checked; connect pinned once | Exactly `api.openai.com` + `/v1/chat/completions`; no user/model base URL; regional endpoint requires new approval |
| TLS | System trust, hostname verification, SNI with original hostname | Preserve; no insecure flag/custom production CA |
| Headers | content-type/accept/authorization/x-api-key only; control characters refused | OpenAI bearer fits. Fixed receipt-header allowlist is needed; opaque correlation remains data unless separately approved header |
| Redirect / proxy | Refused; no ambient proxy env | Preserve; no CDN redirect following |
| Compression / byte cap | Only identity encoding accepted, JSON required, streaming byte bound | Proposed request 512 KiB / response 1 MiB; validate endpoint accepts identity responses in later synthetic test, no silent decompression |
| Time / cancel | Total timer aborts socket; no signal in current port | Propagate AbortSignal; actual timeout ≤ 30 s and remaining job deadline. Local abort is not remote cancellation proof |
| Egress network policy | Not implemented by application code | Required deployment deny-by-default/allowlist evidence remains open |

OpenAI SDK **6.35.0** exposes a custom `fetch`, so preserving the boundary is
possible **only through a fully tested bridge** that controls headers, dispatch,
pinning, bounds, retries and cancellation. Default SDK use does not preserve it;
the existing SDK adapters use their own network stack. A bridge adds complexity
without a benefit for one non-streaming operation; therefore no SDK on the new
path is recommended. Do not remove/update the installed historical SDK.

Anthropic secondary needs a narrowly catalogued `anthropic-version` header;
today's allowlist rejects it. NVIDIA 202 recovery needs allowlisted
`NVCF-REQID`/status handling and a separately verified status contract. Neither
justifies arbitrary headers, URLs, retries or managed SDK bypass.

## 6. Uncertain, invalid, cancelled and late results

Track **execution certainty**, **consumption certainty** and **semantic
validity** independently. The existing terminal `uncertain` binding remains a
historical fact; reconciliation appends a decision, never reopens it.

| Event | Execution / consumption / semantic consequence | Action |
| --- | --- | --- |
| Denial before send with proven no invocation | Not invoked / zero / no result | Release holds with explicit evidence, no network |
| Crash after invocation fence but before observed send | Possibly invoked / unknown / absent | Retain holds; local “about to send” is not non-execution proof |
| Timeout, lost response, network loss after possible write | Unknown / unknown / absent | Uncertain; no auto retry/new identity; no fallback provider |
| Response with valid usage, invalid fields or fabricated quote | Responded / known / invalid or partial | Settle measured usage; reject/review semantic output; no refund assumption |
| Refusal or output limit | Responded / reported if present / unavailable or truncated | Account usage; do not continue generation automatically |
| Missing/malformed usage, even with valid fields | Responded / unknown / candidate valid only | Retain affected holds, withhold successful completion until accounting condition is met |
| Local cancellation or revocation before send | No invocation if evidenced / zero | Deny, release only if proof exists |
| Cancellation/revocation after send | Cannot undo provider / known or unknown | Stop local adoption, abort socket best-effort; settle evidenced use or contain uncertainty |
| Late response with obsolete worker token | Execution may be known / usage may be known / stale result | No job/result/case mutation by stale worker. Separate append-only, same-binding evidence can support authorized reconciliation; no stale settlement |
| Provider reports usage above hold | Responded / known overage / any semantic validity | Record full usage/overage, freeze further admission, review profile/policy |
| Crash after response checkpoint | Response durable / measured or uncertain / resumable locally | Adopt checkpoint; never regenerate or double-settle |
| No sufficiently bound receipt/status evidence | Unknown remains unknown | `insufficient_evidence`, hold retained; `D-REC` remains open |

F.4 already permits settling only reservations with known quantities while
leaving unknown dimensions uncertain; reuse that behavior, not another
reconciler. For real extraction, a receipt proving execution but not quantities
must not authorize guessed token settlement. Add provider-specific metering
and receipt-sufficiency checks to the existing closed evidence policy;
operator attestation or a model's own claim never suffices. No exactly-once
delivery, zero consumption on rejection, instant revocation or guaranteed
provider-side deletion is promised.

## Phase 2.8F.5.4.1 update (2026-12-15)
P-13 is fixed: the persisted credential kind is checked before SecretStore
access and rechecked after the await. The new operation
`llm.openai.structured_extract` is tenant-only `openai/llm/api_key`. Budget
admission uses a server-side planner for `input_tokens`, `output_tokens` and
`requests`; measured settlement uses `settleBatch`. Still open: response
adoption after a crash, multiprocess crash evidence, productive policies and
real-provider privacy. See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).
