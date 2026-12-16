# Phase 2.8F.5.4.0 Readiness Acceptance

**Date:** 2026-12-15. **Outcome:** evaluation/design checkpoint delivered;
**no real provider is available or authorized**. Recommend OpenAI
`gpt-5.4-mini-2026-03-17`; secondary Anthropic `claude-sonnet-5-5`.
Both require explicit project-owner approval. **F.5.4.1 NOT STARTED.**

Repository: `Andejecruher/nexo-comercial`, `develop`. Existing dirty tree
preserved; no commit/push/merge/reset/rebase/deploy, dependency install, schema
edit, migration creation/application, backfill, real secret/document use,
provider/GCP invocation, IAM provisioning, tenant enablement or grant.
Documentation fetches were public/unauthenticated, not inference calls.

## 1. Review path and deliverables

| Read | Purpose |
| --- | --- |
| [Provider selection](AI_PROVIDER_SELECTION_AND_MODEL_EVALUATION.md) | Effective adapter inventory, exact model alternatives, dated official sources/prices and non-claims |
| [Provider contract](AI_STRUCTURED_EXTRACTION_PROVIDER_CONTRACT.md) | Minimized input, closed candidate output, evidence, schema/semantic/injection boundaries |
| [Credential/budget/effect integration](AI_PROVIDER_BUDGET_AND_CREDENTIAL_INTEGRATION_PLAN.md) | P-01..P-13 gaps, transaction plan, metering, secure transport and uncertainty |
| [Privacy approval](AI_PROVIDER_PRIVACY_AND_DATA_TRANSFER_APPROVAL.md) | Data inventory, terms versus legal decisions, independent approval ladder |
| [Corpus plan](AI_STRUCTURED_EXTRACTION_EVALUATION_CORPUS_PLAN.md) | 60 proposed invented fixtures and predeclared metrics; no results claimed |
| [F.5.4 implementation plan](AI_PHASE_2.8F.5.4_IMPLEMENTATION_PLAN.md) | F.5.4.1–.4 dependencies, files, future migrations, gates and acceptance |

Updated ADR-009, adapter roadmap, budget coverage, approval/security matrices,
rollout/dependency registers, `TESTING.md`, task and acceptance records.

## 2. Context recovery and effective baseline

Read the supplied global AGENTS instructions; no repository `AGENTS.md` was
found. Inspected Gentle AI shared skill registry and the existing SDD-style
`odd/tasks/multi-tenancy-phase-2.md` specifications/tasks and
`odd/acceptance-report.md`. No standalone Gentle AI SDD skill/document was
available in this session; no SDD tool run or independent review is claimed.
Used requirements → evidence → decisions → next-checkpoint acceptance.

Engram resolved this exact workspace as `nexo-comercial`; recovered recent
F.5.3.1/E.4/F.4 context and checked lifecycle review (no stale reviews listed).
CodeGraph supplied current source/contracts/callers. No index synchronization
was run: this checkpoint changes documentation only.

Reviewed Git status, diff statistics and relevant runtime/package source
changes without discarding existing work. The source tree already contains the
uncommitted 2.8E/F implementation and migrations 97–106. Do not confuse these
pre-existing changes with F.5.4.0 edits.

| Baseline item | Fresh observation in F.5.4.0 |
| --- | --- |
| Branch | `develop` |
| Prisma inventory | **111 models, 82 enums** |
| Migration directories | **107**, last `00000000000106_document_ocr_budget_operation` |
| Approved Node binary under test | **v24.24.0**, `/tmp/opencode/node24-dl/node-v24.24.0-linux-x64/bin/node` |
| Runtime pins | `.nvmrc` and CI `24.24.0`; both package engines `>=24.24.0`; both Dockerfiles pin `node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4` |
| Installed dependencies | Secret Manager **8.1.0**, OpenAI **6.35.0**, grpc-js **1.14.4**, proto-loader **0.8.1**; Anthropic SDK absent |
| Overrides | `google-gax@6.18.1 → 6.18.0`, `google-auth-library@11.4.1 → 11.4.0`, unchanged |
| Document runtime | Independent sandbox retained; 768 MiB baseline unchanged, no Node 22 retry or limit relaxation |
| Dependency age policy | No install/config change or age-policy exception; approved baseline preserved, no claim to have reconfigured the user's package manager |
| Gates / grants | Source defaults off and catalogue blocked; **no new grants or enablement**. Deployed runtime values/shared DB grants were not inspected |

One version-query command failed on OpenAI's unexported `package.json` subpath;
reading the installed package manifest directly confirmed 6.35.0. This was a
read-only inspection error, not a dependency/runtime regression.

The requested `AI_EXTERNAL_EFFECT_RECONCILIATION_IMPLEMENTATION.md` does not
exist. Effective evidence is
`AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md`,
`AI_EXTERNAL_EFFECT_UNCERTAIN_RESOLUTION.md`,
`AI_EXTERNAL_EFFECT_RECONCILIATION_ADVERSARIAL_MATRIX.md` and F.4 acceptance.
Do not invent an implementation file. Other requested baseline/architecture/
privacy/credential/budget/catalogue/rollout/testing records were reviewed;
their chronological sections are historical unless explicitly updated.

## 3. Validation gate: fresh versus historical

**Fresh local tests:** 15 suites, **295 passed, 0 skipped, 0 failed**, exit 0,
Jest reported 3.713 s. No test or application code changed.

| # | Required guarantee | Evidence used | Scope / result |
| --- | --- | --- | --- |
| 1 | Node 24.24.0 baseline | Fresh binary/version, manifests, CI and image pins | Confirmed locally; Docker not rebuilt |
| 2 | Secret Manager installed | Fresh installed manifest + real SDK local-gRPC contract **5/5** | Confirmed; no GCP connectivity claimed |
| 3 | No cloud calls while off | Fresh GCP store gate/lazy-client tests + gateway off/catalogue tests; SDK only local server | Direct for tested paths, not a host-wide packet capture or deployed-egress audit |
| 4 | CredentialResolver integrity | Fresh resolver **12**, ownership **4**, fake store **4**, GCP store **56** | Exact owner, version, no fallback, bounded lease, audit redaction |
| 5 | Concurrent revocation | Fresh blocking-store resolver unit race; F.5.3.1 PG includes credential **9** and GCP-resolution **6** | Fresh unit + **historical real-PG** evidence; membership after store await still consumer responsibility |
| 6 | External-effect gateway | Fresh boundary **83**, approval/reconciliation **17**, local HTTPS **8** | No real provider. New extraction binding/meter path remains unimplemented |
| 7 | Native/OCR budgets | Fresh hybrid **13** and pipeline **6**; F.5.3.1 document PG/sandbox regression | Guard integration confirmed; **historical real-process/PG** evidence, no production policy/capacity approval |
| 8 | Structured fake | Fresh extraction validation **34**, schema **11** | Deterministic/hostile fake; unavailable remains production default |
| 9 | Fields/evidence | Same fresh **45** extraction tests + historical structured-extraction PG/HTTP | Closed parse, type/catalogue/hash/page/span validation; no truth/accuracy guarantee |
| 10 | Prompt injection | Fresh hostile extraction modes and external boundary tests; E.4 scenario #18 and F.4 adversarial matrix recovered | Application containment, not real-model obedience or independent review |
| 11 | Closed external catalogue | Fresh boundary assertions; source 11 blocked rows; F.5.3.1 PG migration/integrity tests | No endpoint/output schema enabled; declared `provider_key` is not vendor proof |
| 12 | No grants / gates enabled | Default-false source; no runtime/grant/seed edits here; historical PG zero-grant/catalogue evidence | **No enablement by this checkpoint**. No assertion about unseen deployed overrides or shared databases |

Additional fresh document checks: content validator **7**, text normalizer
**7**, OCR protocol **28**. Totals: credentials **81**, external **108**,
extraction **45**, document **61** = **295**.

**Additional directed diagnostic (not included in 295):** temporary
`/tmp/opencode/f540-credential-kind-probe.cjs`, same clean environment/Node/
no-secret-files preload, injected persistence and fake store, no DB/network.
The valid `api_key` control resolves; a `session_cookie` under `llm.generate`
also resolves and accesses the synthetic store once because kind is neither
queried nor checked. Gate-off control refuses with zero store accesses.
This **reproduces P-13**, not a passing wrong-kind-denial guarantee.
No secret value is printed or used. The ambient-file-refusal message emitted
by the preload is expected diagnostic protection, not a runtime regression.

### Reproduction and secret protection

The local run used a clean environment (`env -i`), a synthetic HOME without
ADC, explicit Node 24.24.0, VM modules, and a temporary preload outside the
repository refusing `.env`/`.env.*` reads. This matters because `env.config.ts`
calls `dotenv.config()`; a clean process environment alone does not prevent
loading a workspace credential file. The selected tests use injected doubles
or local TLS/gRPC only. No real provider credentials were supplied.

```text
cwd: backend
node: /tmp/opencode/node24-dl/node-v24.24.0-linux-x64/bin/node
NODE_ENV=test
NODE_OPTIONS=--require=/tmp/opencode/f540-no-secret-files.cjs --experimental-vm-modules --max-old-space-size=6144
node node_modules/jest/bin/jest.js --runInBand
  --testPathPattern=unit/(credentials/|external/|extraction/|documents/document-(hybrid-extraction|extraction.pipeline|content.validator|text.normalizer|ocr.protocol)|resource-budget)
  --json --outputFile=/tmp/opencode/f540-unit-results.json
```

The preload refuses a matching file **before reading**; no secret values enter
test setup. Temporary result/preload paths are local execution artifacts, not
repository dependencies or committed test files. Preserve the same isolation
if reproducing; do not run against ambient `.env` files.

### Historical regression deliberately not repeated

Source: `AI_PHASE_2.8F.5.3.1_ACCEPTANCE.md` (same date, earlier checkpoint).

| Check | Historical result, NOT a fresh F.5.4.0 run |
| --- | --- |
| Backend | 2568 passed, 3 skipped; 242 suites passed, 2 skipped |
| PostgreSQL | 97/97 suites; 1153 passed, 1 skipped |
| Frontend | 674 passed |
| SDK contract | 5/5 historical, **also 5/5 fresh** above |
| Prisma validate/generate/fresh | Passed historically; no schema/migration change here |
| Typechecks/lint/builds | Passed historically (3 existing lint warnings); no functional change here |
| Docker/API/workers | Local images/health/shutdown passed historically; no new build/start/deploy here |

No full regression, database setup/migration, frontend build or Docker rebuild
was warranted for a documentation-only checkpoint. No unexecuted check is
presented as fresh.

## 4. Effective budget coverage

| Consumer | Current path | Evidence classification |
| --- | --- | --- |
| Native PDF | `DocumentBudgetGuard`, `document.process` / `document_pages` | Mandatory code guard; enforced with synthetic policies in tests |
| Local OCR | Same guard, separate `document.ocr` / `document_pages` hold | Mandatory code guard; enforced with synthetic policies in tests |
| External gateway | Catalogued reserve/settle/binding; all 11 production operations blocked | Wired; **no productive enforcement** or real token meter |
| AI execution | Historical `ProviderFactory` adapters | Not resource-budget covered |
| Structured extraction | Fake/unavailable provider port | Not resource-budget covered; design only here |
| Quotations | Fake adapter / fairness | Not resource-budget covered |
| Outbox | Technical rate/concurrency controls | Not resource-budget ledger coverage |

Thus **3/7 wired, 2/7 guarded and demonstrated in tests, 0 productive
consumers/policies approved by this checkpoint**. Do not count the same AI
call twice when extraction later reuses the gateway. `RB-LIMITS` remains open.

## 5. Decisions A–L for project-owner approval

**All rows: PENDING EXPLICIT APPROVAL.** Recommendations are concrete design
choices, not grants or inferred consent.

| ID / decision | Alternatives | Evidence | Recommendation | Risk / consequence |
| --- | --- | --- | --- | --- |
| A Provider | OpenAI direct; Anthropic direct; NVIDIA hosted; self-hosted | Evaluation §§1–3/O1–S2 | OpenAI direct first; Anthropic secondary, not fallback | External processing and account/terms remain unapproved; switching requires new policy |
| B Exact model | `gpt-5.4-mini-2026-03-17`; `claude-sonnet-5-5`; hosted/self-hosted Llama 3.3 | Official lifecycle, limits, schema and price pages | Pin OpenAI dated snapshot; secondary exact Claude pinned ID | No quality result; aliases/model drift and lifecycle require reapproval/retest |
| C SDK/transport | Existing SDK + tested custom-fetch bridge; specialized codec on controlled transport | O6 exact SDK + controlled transport source | Specialized codec using existing gateway/transport | More owned envelope validation, but no network-stack bypass/ambient retry |
| D Dependencies | Zero new packages; later exact tokenizer; new official SDK | Installed manifest and fixed worst-case reservation design | **Zero new dependencies**; preserve installed versions/runtime/age policy | Less admission efficiency; no silent tokenizer/SDK install |
| E Credential scope | Exact tenant; explicit shared platform policy; line scope | Resolver/catalogue/source and F.5.3 evidence | Tenant-only `openai/llm/api_key`, new `llm.openai.structured_extract`, private gate, exact versions and cache bypass | Requires future catalogue/migration/authorization integration; no fallback |
| F Budget policy | Full model-limit input hold; approved exact tokenizer estimate; unbounded/estimated-only execution | Budget service + O1/O3 and P-04 | Finite exact-provider daily three-dimensional policy; full 272,000 input / 8,192 output / 1 request per attempt; policy absent → deny | Conservative capacity use; numeric tenant daily allowance still needs Product/SRE decision; not a currency cap |
| G Units | Existing tokens+requests; money; new provider-specific units | Existing closed unit catalogue + inclusive usage contracts | `input_tokens`, `output_tokens`, `requests` under `extraction.structured`; actual validated totals, no nested-counter double count | No billing introduced; unknown dimensions retain hold; overage fully recorded |
| H Output | Existing closed candidates/evidence; arbitrary JSON; provider-decided workflow | E.4 source/tests + proposed strict schema projection | Reuse `RawProviderOutput/Field`; adapter-owned identity, server types/states, quotes/spans, deterministic validation and human confirmation | Schema is not truth; unsupported subset/projection denies rather than relaxes |
| I Uncertain | Quarantine/evidence; SDK auto-retry; new request identity; release on parse failure | F.4 + gateway/worker source, P-05/P-09/P-10 | Stable internal identity, no automatic retry, split execution/usage/semantic certainty, retain unknown token holds, local receipt adoption | Lost-response usage can remain unresolved indefinitely; `D-REC` open |
| J Privacy / transfer | API standard retention; separately approved ZDR/region; self-hosted locality | O4/O5/A3/N2 + privacy approval document | Synthetic-only design now; **no real-data transfer** until per-data-class contractual/legal/tenant approval | `store:false` is not ZDR; subprocessors/region/deletion/retention unresolved; `D-RET` open |
| K Future real synthetic test | Offline fixtures only; narrowly approved real experiment; uncontrolled pilot | Corpus plan and approval ladder | Offline implementation first; future separate written synthetic-only call/spend cap and stop conditions | No real call authorized now; results cannot authorize customer data or commerce |
| L First consumer | Manual owned StructuredExtractionJob; general AI/ReAct; autonomous workflow/quote | Existing extraction/quotation contracts and P-01 | StructuredExtractionJob → authorized semantic call → deterministic evidence → existing authorized QuotationCase link | Generic AI execution deferred to bounded F.5.4.3; no tools, DB/RAG/browser, real quotes or sends |

Future additive changes to effect kinds, catalogue/policies and durable
receipts require a separate explicit database-scope approval. No capability,
permission, policy or grant is created as a substitute for any decision above.

## 6. Separate verdicts A–K

“APPROVED AS DESIGN” is this **non-independent technical review's** assessment,
not the project owner's approval, permission to implement, or commercial access.

| Axis | Verdict | Boundary / explicit conditions |
| --- | --- | --- |
| A Validation gate / baseline | **APPROVED WITH EXPLICIT CONDITIONS** | Fresh 295/295 and static baseline; historical full regression labeled; no deployed gates/grants/cloud assertion |
| B Technical provider selection | **APPROVED AS DESIGN** | OpenAI recommendation/Anthropic secondary supported by dated docs; owner/account approvals pending |
| C Model / extraction contract | **APPROVED AS DESIGN** | Exact snapshot, text-only closed candidates and deterministic evidence; quality/schema-compilation untested on real provider |
| D Credentials / authorization | **CHANGES REQUIRED** | Tenant-only operation, persisted credential-kind enforcement (P-13), live consumer authorization, binding/version integration and future additive catalogue work |
| E Budget / accounting | **CHANGES REQUIRED** | Three-dimensional holds, real usage meter, uncertainty separation and atomic settlement absent on extraction path |
| F Transport / external effects | **CHANGES REQUIRED** | Reuse existing boundary but add extraction effect kind, operation codec, stable replay, receipts, cancellation and transaction composition |
| G Validation / prompt injection | **APPROVED WITH EXPLICIT CONDITIONS** | Fresh application-boundary tests; real-model semantic behavior, minimization and exact provider envelope remain future work |
| H Privacy / transfer | **BLOCKED BY INSUFFICIENT EVIDENCE** | No signed/account-specific data policy, approved region/subprocessors/retention/deletion or real-data authorization |
| I Recovery / reconciliation | **CHANGES REQUIRED** | Current F.4 boundary reused; real token sufficiency, lost-response receipt/adoption and crash windows need implementation; provider evidence may stay insufficient (`D-REC`) |
| J Preparation for F.5.4.1 | **APPROVED WITH EXPLICIT CONDITIONS** | Concrete implementation plan ready for owner review; decisions A–L and future migration scope must be approved first; **not implementation authorization** |
| K Commercial authorization | **BLOCKED BY INSUFFICIENT EVIDENCE** | No real provider available, tenant/grant/traffic enabled or commercial authority established |

`RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET`
and `D-REC` remain **OPEN**. Commercial WhatsApp campaigns and existing
compatibility paths are preserved, not redesigned or enabled. No electoral
functionality is added.

## 7. Integrity and next action

Only the seven new design/acceptance documents and the ten requested existing
documentation records belong to this checkpoint. Preserve all prior source,
schema, migrations, manifests, lockfile, Dockerfiles, runtime assets,
`docker_nuke.sh` and skill-registry changes.

Initial `git diff --check` already reported EOF blank lines in
`backend/src/config/tenant-openapi.ts` and five pre-existing edited document
tails. These are historical whitespace findings, not test failures; do not
“fix” unrelated source to make this documentation phase look clean.

Final integrity comparison: **10 existing Markdown files changed, 7 new
Markdown files, zero non-document changes or removals** relative to the
checkpoint-start hashes. `schema.prisma`, all captured migration sources,
manifests, lockfile, pnpm overrides and `docker_nuke.sh` retain their starting
hashes. New documents pass local-link/code-fence/trailing-whitespace checks.
Four pre-existing relative-link failures remain in older sections of the two
`odd/` records (campaign-template links); none is introduced by this checkpoint.
The five edited document tails were normalized while adding their new sections;
final `git diff --check` reports only the pre-existing unrelated
`backend/src/config/tenant-openapi.ts:3818` EOF blank line (exit 2).

Additional source review found P-13: credential kind is declared in operation
policy but not checked by the current resolver. Exact-owner/version/revocation
evidence remains valid; it does not prove kind compatibility. This gap is
documented for the separately authorized future integration, not silently fixed
or represented as covered by the 295 tests; the separate synthetic diagnostic
above reproduces it directly.

**Next action: project owner reviews decisions A–L and future database scope.**
No decision is automatically approved. Stop at F.5.4.0; do not start
F.5.4.1, contact a provider, install dependencies, commit or deploy.
