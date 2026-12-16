# OpenAI Synthetic Evaluation Runbook (Phase 2.8F.5.4.2)

**Status: NOT EXECUTED. No key was created, no operation was enabled and no
request was sent.** This is the procedure for a future, separately authorized
run with synthetic data only.

The production operation `openai.responses.structured_extract` remains BLOCKED
and all gates remain default-off until every authorization below exists.

## 1. Pinned configuration

| Item | Required value |
| --- | --- |
| Provider / endpoint | OpenAI Responses API, `POST https://api.openai.com/v1/responses` |
| Model | `gpt-5.4-mini-2026-03-17` (exact snapshot, never an alias) |
| Adapter | `openai-responses`, pinned adapter version |
| Operation | `openai.responses.structured_extract` (closed catalogue entry) |
| Output | `text.format` JSON schema, `strict: true`, one closed schema |
| Reasoning | `none` (default for this model), no tools, no streaming, no history |
| Storage | `store: false`; no `previous_response_id` |
| Max output | Bounded by the operation's `max_output_tokens`, far below 128k |
| Input | Authorized synthetic page text only; no PDF/image bytes |

Official model facts checked 2026-12-15: context window 400,000 tokens,
maximum input 272,000, maximum output 128,000, Responses endpoint supported,
`gpt-5.4-mini-2026-03-17` is the default snapshot.

## 2. Isolated API project and credential

- A dedicated OpenAI API project for this evaluation, with no other workload.
- One project-scoped API key, stored only in a synthetic test secret manager or
  an ephemeral local secret, never in the repository, logs or fixtures.
- Tenant credential reference `llm.openai.structured_extract`, kind
  `openai`/`llm`/`api_key`, owned by the test tenant, private gate on.
- Project spend limit and rate limit configured at the provider before the run.
- The key is destroyed after the run and the project usage is reviewed.

## 3. Budget and request caps

Every call goes through the existing multidimensional reservation
(`input_tokens`, `output_tokens`, `requests`), measured settlement and no
fallback. Proposed finite caps, to be approved by the owner:

| Limit | Proposed value |
| --- | --- |
| Maximum requests | 100 |
| Maximum input tokens | 1,000,000 |
| Maximum output tokens | 100,000 |
| Maximum wall-clock budget | USD 5.00 |
| Per-call timeout | 30 s |
| Job deadline | 10 min |

Estimated list cost at the 2026-12-15 rates ($0.75 input, $4.50 output,
$0.075 cached input per 1M tokens): a 90-request run at 8,000 input and 1,000
output tokens each is 720,000 input + 90,000 output ≈ **USD 0.95** before
caching and before any regional uplift. The cap of USD 5.00 leaves room for
overage and retries; it is an upper bound, not a forecast. Verify current
pricing before the run.

## 4. Data and privacy

- Only invented documents from the synthetic corpus, with synthetic markers and
  non-routable identifiers.
- No customer document, personal data, secret, storage key, tenant identifier
  or conversation history is transmitted.
- The provider request contains only pinned schema projection, authorized page
  text, limits and an opaque correlation id.
- Sensitive fields (`dateOfBirth`, `customerEmail`) are withheld by the
  allowed-field projection.
- Zero Data Retention is **not assumed**. The default API data-retention terms
  must be reviewed and accepted, or a written ZDR arrangement obtained, before
  the run. Data-transfer approval is separate from technical readiness.

## 5. Preconditions

1. F.5.4.2 acceptance conditions for the evidence/value policy are reviewed.
2. The synthetic corpus holdout is frozen and hashed; no prompt tuning after
   seeing holdout output.
3. The local transport contract and the closed request schema pass.
4. The tenant, credential, budget policy and operation activation are enabled
   only in the disposable evaluation environment.
5. All other gates (tools, workflows, messaging, multicotizador) stay off.
6. An independent reviewer is present for the run and the report.

## 6. Execution

1. Record a **Run ID**: `f542-eval-<UTC date>-<short random>`.
2. Freeze and record: corpus version and hash, schema/projection digests,
   adapter version, model snapshot, prompt/instructions hash, pricing snapshot.
3. Run each holdout fixture once, sequentially. No automatic retry of an
   uncertain call, no provider comparison and no fallback.
4. For repeatability, at most three runs per fixture must be separately
   authorized and each is accounted independently.
5. Capture per request: provider response id, reported model, status, measured
   usage, latency, semantic outcome, field states and evidence outcomes.
6. Stop immediately on: model mismatch, missing usage, overage, budget denial,
   unexpected destination, any foreign-tenant read/write, any secret in output,
   any tool/workflow/message/quotation mutation, or a schema the endpoint
   refuses.

## 7. Stop criteria and failure handling

| Event | Action |
| --- | --- |
| Uncertain invocation | Contain; never re-dispatch; record; stop the run |
| Invalid/missing usage | Treat as unknown, stop, do not count as zero |
| Budget denial or overage | Stop; do not raise the cap mid-run |
| Provider refusal/truncation | Record, count the request, continue only if the plan allows |
| Any authority or tenant anomaly | Stop immediately and preserve evidence |
| Unexpected cost trend | Stop at the cap |

## 8. Metrics and reporting

Report per field, document type and stratum: exactness, precision, recall,
evidence correctness against independent ground truth, invented values,
abstention, contradiction containment, human-control preservation, schema
compliance, usage accounting and latency percentiles. Include every failed call
in the denominator. Report confidence intervals where sample size allows and
mark cells with insufficient sample.

Never present these results as production accuracy, and never extend them to
real documents.

## 9. Cleanup

- Delete the API key and revoke it at the provider.
- Review the project usage and reconcile it with the local ledger.
- Destroy the disposable database and any local secret material.
- Delete synthetic request/response bodies; keep only hashes and bounded
  receipts.
- Archive the run report with the Run ID.

## 10. Authorizations still pending

1. Owner approval of the real-model evaluation and its exact model.
2. Privacy/data-transfer approval, including the retention decision (ZDR is not
   assumed).
3. Creation of an isolated API project, credential and budget.
4. Activation of the operation and gates in the evaluation environment only.
5. A named independent reviewer.
6. Approval of the finite request/token/spend caps above.

## 11. Phase 2.8F.5.4.2.1 consolidation (2026-12-16) — NOT EXECUTED

This section consolidates the parameters a future authorized run must use; it
does not execute anything and creates no key, project or approval.

- **Model:** `gpt-5.4-mini-2026-03-17` (exact snapshot). Any other reported
  model aborts adoption of that response.
- **Project/credential:** one isolated OpenAI API project, one project-scoped
  key held only in the ephemeral test secret store, destroyed after the run;
  tenant credential reference `llm.openai.structured_extract` from §2.
- **Caps (approve before any run):** ≤100 requests total, ≤1,000,000 input
  tokens, ≤100,000 output tokens, ≤USD 5.00 wall-clock ceiling, 30 s per-call
  timeout, 10-minute job deadline; per-call `max_output_tokens` stays at the
  operation's bounded value, far below the model maximum. No mid-run cap
  increases.
- **Corpus/metrics:** frozen synthetic holdout with independent ground truth
  (§5); report the §8 metrics per field/stratum with every failed call in the
  denominator; no prompt tuning after seeing holdout output.
- **Privacy:** synthetic documents only; `store:false`, no history/tools;
  ZDR is **not** assumed — default retention terms must be reviewed or a
  written ZDR arrangement obtained. Provider input minimization for real
  documents is not demonstrated (see the minimization verification), which is
  why this runbook is synthetic-only.
- **Stop/uncertainty:** §6–§7 criteria apply unchanged; an uncertain call is
  contained, never re-dispatched, and stops the run.
- **Evidence/cleanup:** §9–§10 apply (hashes and bounded receipts only;
  disposable database and secret material destroyed).

Still pending, explicitly: owner approval of the evaluation and model,
privacy/data-transfer approval including the retention decision, isolated
project + credential + budget creation, evaluation-environment-only gate
activation, a named independent reviewer, and approval of the caps above.
