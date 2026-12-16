# External Provider Security Matrix (Phase 2.8F.0)

**Status:** historical threat assessment plus dated implementation/design
updates through F.5.4.0. Original rows describe their checkpoint, not current
coverage when superseded below. No hostile request was sent to real
infrastructure. `Evidence` distinguishes a **confirmed** code property from a
**potential** weakness that was not exploited and from a **designed-only**
control. Severity is the impact if the threat materializes, not a claim that it
does.

Checkpoints refer to the proposed roadmap in
`AI_PHASE_2.8F_IMPLEMENTATION_PLAN.md`. `Commercial` marks whether the residual
blocks commercial authorization.

| # | Threat | Sev | Evidence status | Current evidence | Existing mitigation | Missing control | Proposed test | Checkpoint | Commercial |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Credential exposure in logs/DTO | Critical | Confirmed-safe today, designed | Tokens never appear in DTOs; Document AI logs a reason only; line cache never logs values | Redaction discipline | Central secret type that cannot stringify; log scanner | Inject a sentinel secret and assert it never appears in logs, DTOs, errors | 2.8F.1 | Yes |
| 2 | Cross-tenant credential fallback | Critical | **Potential** | `WhatsAppProvider.post` defaults `allowDefault=true`; default lookup scoped by tenant only when supplied (F-04) | tenant-scoped `CommunicationLine.tenantId`, cache key includes owner | Exact-owner resolution; forbid silent fallback; test every caller | Two tenants + legacy path; assert tenant B's line is never used for tenant A | 2.8F.1 | Yes |
| 3 | Secret injection into child process | Critical | Designed-only | Parser sandbox not implemented | none | Empty env, no network, no DB, no secrets in sandbox | Spawn sandbox with sentinel env; assert it is absent and network is unreachable | 2.8F.5 | Yes |
| 4 | Concurrent rotation | High | Confirmed gap | No credential version; overwrite + TTL cache (F-03) | `bypassCache` for sensitive callers | Versioned lease, epoch check, invalidation | Rotate while a send is in flight; assert new calls use the new version and no cross-version reuse | 2.8F.1 | Yes |
| 5 | Unauthorized provider | High | Confirmed gap | Selection by configuration, no tenant provider policy (F-10) | gates default-off, tenant capability | Closed provider catalogue + policy decision | Configure an unapproved provider; assert denial before any network call | 2.8F.3 | Yes |
| 6 | Budget bypass | High | Confirmed gap | No budget exists (F-01) | rate limits/semaphores (technical only) | Reservation + atomic counter | Two concurrent reservations at the limit; assert exactly one succeeds | 2.8F.2 | Yes |
| 7 | Duplicate consumption | High | Confirmed gap | No ledger; usage discarded | none | Idempotent ledger events | Same logical request retried; assert one consumption row | 2.8F.2 | Yes |
| 8 | Reservation race | High | Designed | Pattern exists in token bucket CAS but not for budgets | single-statement compare-and-set in the token bucket | Budget CAS | 50 parallel reservations against 10 units; assert sum ≤ limit | 2.8F.2 | Yes |
| 9 | Quota exceeded | High | Confirmed gap | No quotas | none | Quota enforcement | Exceed a quota; assert denial and audit, no provider call | 2.8F.2 | Yes |
| 10 | SSRF via arbitrary URL | Critical | **Confirmed partial** | Literal-host blocks only; no connect-time check (F-06) | allowlist, HTTPS, no redirects, header allowlist | DNS pinning, egress policy, address re-check | Host resolving to 127.0.0.1 / 169.254.169.254; assert refusal (no real request) | 2.8F.3 | Yes |
| 11 | DNS rebinding | Critical | **Potential** | Same literal-only validation | none | Resolve-and-pin | Resolver returns public then private; assert connection refused | 2.8F.3 | Yes |
| 12 | Unauthorized egress | High | Confirmed gap | No egress policy | application allowlist | Network-level deny-by-default | Sandbox egress test; assert no route except catalogued hosts | 2.8F.3 | Yes |
| 13 | Tool injection (model chooses destination/headers/permission) | Critical | Confirmed-safe design | `externalToolInputSchema`; headers allowlisted; credentials catalogued; no URL in input | schema + allowlist | Provider-operation catalogue; model never sees endpoint | Hostile tool input with URL/header fields; assert stripped/rejected | 2.8F.3 | Yes |
| 14 | Provider response manipulation / prompt injection | High | Confirmed-safe design | Output treated as untrusted; extraction output validated (§ `AI_DOCUMENT_PROMPT_INJECTION_VERIFICATION`) | schema validation, authority-field stripping | Full output schema at the tool boundary | Hostile provider JSON with authority fields; assert none reach state | 2.8F.3 | Yes |
| 15 | Duplicate external effect | Critical | Confirmed partial | attempt tokens, request hashes, unique identities | fencing + conditional update | Provider idempotency declaration | Retry after timeout; assert no second effect without evidence | 2.8F.4 | Yes |
| 16 | Unsafe retry | High | Confirmed partial | Quotation retries capped; provider capabilities undeclared | maxAttempts, lease | Per-operation retry policy | Irreversible op + timeout; assert no automatic retry | 2.8F.4 | Yes |
| 17 | Uncertain result unresolved | High | **Confirmed gap** | `uncertain` terminal, no reconciler (F-08) | terminal state | Reconciliation contract + permission | Force uncertain; assert no retry, no budget release, no new identity | 2.8F.4 | Yes |
| 18 | Fraudulent reconciliation | Critical | Designed-only | No reconciler exists | none | Dedicated permission, evidence kinds, audit, same-identity rule | Attempt to reconcile with model output or a new request; assert rejection | 2.8F.4 | Yes |
| 19 | Stale approval | High | Designed-only | Approval contract design only | payload hash, expiry in the design | Approval consumption under fence | Change payload after approval; assert invalidation | 2.8F.4 | Yes |
| 20 | Browser session leakage | Critical | Designed-only | No browser runner exists | none | Per-tenant session isolation, no ambient token, allowlisted domains | Two tenants; assert no cookie/session crossover | future | Yes |
| 21 | Parser escape | Critical | Designed-only | Sandbox not implemented | PDF inspection blocks encrypted | No network/DB/secrets, cgroup, kill | Malicious PDF; assert process-group kill and no host access | 2.8F.5 | Yes |
| 22 | Personal data exposure to a provider | Critical | Confirmed gap | No provider data policy (see privacy design) | tenant separation of prompts | Per-provider policy, minimization, redaction | Send a sentinel PII field to a stub provider; assert redaction/minimization | 2.8F.5 | Yes |
| 23 | Revocation ineffective | High | Confirmed gap | No revocation record; cache TTL | `bypassCache` | Version + epoch + invalidation | Revoke; assert the next call fails and in-flight is not retroactively undone | 2.8F.1 | Yes |
| 24 | Stale worker uses old credential/policy | High | Confirmed partial | leases + attempt tokens | fencing | Credential/policy version in the effect intent | Old worker after rotation; assert settlement rejected | 2.8F.2 | Yes |
| 25 | Starvation of a tenant under load | Medium | **Confirmed** | Quotation claim is global FIFO outside the fair cursor (F-02 / E6-F04) | SKIP LOCKED, tenant active filter | Quotation work class or per-tenant in-flight cap | Two tenants, one backlog; measure service share and max wait | 2.8F.2 | Yes (fairness) |
| 26 | Duplicate provider charge on retry | High | Confirmed gap | No usage ledger | none | Reserve per attempt + settle from evidence | Retry a metered call; assert reservation covers each attempt | 2.8F.2 | Yes |
| 27 | Secret in an external tool header | High | Confirmed-safe | Header allowlist rejects `authorization`/`cookie`; CRLF rejected | allowlist | Keep the rule when a real credential is added | Configure `authorization` in `externalHeaders`; assert rejection | 2.8F.3 | Yes |
| 28 | Tenant reads another tenant's usage/cost | High | Designed | No ledger yet | tenant-leading keys in existing models | Tenant-scoped ledger queries | Query B's usage as A; assert empty/denied | 2.8F.2 | Yes |

## Summary

- Confirmed gaps: 1 (partly), 3, 5, 6, 7, 9, 10 (partial), 12, 15 (partial),
  16 (partial), 17, 22, 23, 24 (partial), 25, 26.
- Potential, not proven: 2, 11.
- Designed but not implemented: 3, 8, 18, 19, 20, 21, 28.
- No row is presented as an exploited vulnerability. No real provider or hostile
  target was contacted.

## Phase 2.8F.1 credential rows

| Threat | Control | Evidence | Status |
| --- | --- | --- | --- |
| Tenant selects another tenant's credential id | Owner is a tagged union; lookup is exact owner + provider + purpose; a credential id is never authority | unit + PostgreSQL | direct |
| Private context falls back to a global/historical line | `requireTenantOwnership`; no default after an unresolved explicit line; owner-scoped cache | unit | direct |
| Model or tool selects an endpoint/credential | Closed operation catalogue derives provider/purpose; caller cannot pass them | unit | direct |
| Revoked credential still resolves | Resolver reads the active version from PostgreSQL on every call; cache is consulted after that | PostgreSQL + unit | direct |
| Secret value leaks via DTO/log/audit | Typed audit and DTO omit value/reference version; sentinel assertions | unit + PostgreSQL | direct |
| Secret material pasted into a reference | Reference grammar CHECK in PostgreSQL and port | PostgreSQL | direct |
| Productive backend silently used | GCP adapter `available=false`; productive registry has no fake | unit | direct |
| Cross-tenant line FK | Composite FK to `communication_lines(communication_line_tenant_id, id)` | PostgreSQL | direct |
| Credential grants domain authority | Authorization port is separate and default-deny | unit | direct |

Remaining: real IAM identities, productive Secret Manager, provider terms,
reconciliation and independent review.

## Phase 2.8F.2 rows

| Threat | Control | Evidence | Level |
| --- | --- | --- | --- |
| Two operations over-admit one budget | row lock + conditional `UPDATE` | real PostgreSQL two-way race | DIRECT (bounded) |
| Replay doubles a hold | stable identity + hash check | real PostgreSQL replay tests | DIRECT |
| Timeout frees spent capacity | `uncertain` keeps the hold | real PostgreSQL test | DIRECT |
| Cross-tenant reservation or settlement | tenant in every predicate + composite FK | real PostgreSQL tests | DIRECT |
| Overage hidden or truncated | full consumption + `overage_recorded` | real PostgreSQL test | DIRECT |
| Ledger rewritten | append-only trigger | direct SQL UPDATE/DELETE rejected | DIRECT |
| Projection diverges silently | read-only rebuild comparison | tamper test detects divergence | DIRECT |
| Provider enforces the reserved maximum | none claimed | provider behavior not controlled | PENDING |
| 50-way race | not run | two-way race only | PARTIAL |


## Phase 2.8F.3 rows

| Threat | Control | Evidence | Level |
| --- | --- | --- | --- |
| Model or hostile payload sets URL/headers/provider/credential | closed catalogue derives provider/destination; payload authority keys rejected; header allowlist | unit + PostgreSQL hostile payload test | DIRECT |
| Snapshot, evidence or response leaks credential | typed snapshot omits headers/secrets; output guard strips authority; sentinel asserted | unit + PostgreSQL sentinel tests | DIRECT |
| SSRF to loopback/private/metadata/reserved IPv4/IPv6 | shared address classification; all resolved addresses checked | unit tests | DIRECT |
| DNS rebinding | resolve once, all addresses validated, transport uses pinned lookup with no second resolution | resolver unit + local TLS test | DIRECT |
| Redirect/compression/large/slow/malformed provider response | redirects refused, non-identity encoding refused, JSON-only, byte and time bounds, closed schema | local TLS + gateway unit tests | DIRECT |
| Provider response injects authority fields into state | recursive strip before closed schema validation | unit tests | DIRECT |
| Revoked credential used after authorized issue | final `bypassCache` re-resolution of exact reference/version before send | unit + PostgreSQL | DIRECT |
| Cross-tenant effect/credential/budget use | ownership triggers, composite FKs, tenant predicates; unused hold released | PostgreSQL tests | DIRECT |
| Dispatch without a budget hold | gateway requires reservation; trigger requires linked reservation before `in_flight` | unit + PostgreSQL tests | DIRECT |
| Replay duplicates call or settlement | idempotency identity + hash + existing binding replay; no second transport/settle | unit + PostgreSQL tests | DIRECT |
| Stale attempt settles outcome | conditional update on attempt token/status; `fencing_rejected`; trigger terminal immutability | unit + PostgreSQL tests | DIRECT |
| Uncertain outcome retried or budget released | `uncertain` terminal, hold retained, replay returns stored uncertain, evidence `contained` | unit + PostgreSQL tests | DIRECT |
| Network-level unauthorized egress | application allowlist only; no network policy | none | PENDING (infrastructure) |
| Crash recovery / reconciliation of uncertain effect | no reconciler, no process-kill test; 2.8F.4 out of scope | none | PENDING (`D-REC`) |
| Independent security review | no independent review | none | PENDING (`D-REVIEW`) |

`external_tool` remains blocked; `external_tools` capability and
`EXTERNAL_EFFECTS_ENABLED` are default-off; the permission row has no grant.

---

## Phase 2.8F.4 status (2026-12-15)

Phase 2.8F.4 adds no provider. Evidence and details are digest/bounded-scalar only, approvals return no secret, and the four new permissions are granted to no role.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.

## Phase 2.8F.5.0 rows (2026-12-15)

| # | Threat | Evidence in this checkpoint | Level | Remaining control |
| --- | --- | --- | --- | --- |
| 3 | Secret injection into the parser child | Isolation design: empty env allowlist, no metadata proxy, no secret volume, test ISO-02/ISO-17 | **DESIGNED** | Implement and prove at Tier 1/2. |
| 6 | Budget bypass by a real adapter | Only `external-effect.gateway.ts` and reconciliation import `ResourceBudgetService`; AI, document, extraction, OCR, quotation and outbox do not | **CONFIRMED GAP** | Wire reserve/settle or keep the consumer gated off (RB-LIMITS). |
| 10/11 | SSRF / DNS rebinding | F.3 resolve-and-pin remains the only path; no new egress | DIRECT (F.3) | Network-level egress policy still pending. |
| 21 | Parser escape | Sandbox contract with namespaces/cgroups/tests; `bwrap` verified available in this dev host | **DESIGNED ONLY** | Implement F.5.1 and run ISO-01..ISO-17. |
| 23 | Revocation ineffective for provider keys | LLM adapters still read `env.ANTHROPIC_API_KEY` / `env.NVIDIA_API_KEY`; the resolver has no production consumer | **CONFIRMED GAP** | Route adapters through `CredentialResolver` in F.5.4. |
| 29 | Dependency with a known vulnerability | OSV returned no advisory for the four exact candidate versions at query time | **SNAPSHOT ONLY** | Re-query at install and on every upgrade; an empty result is not structural security. |

No row is an exploited vulnerability. No dependency was installed and no
provider was contacted. The parser, OCR and sandbox are still designs.

## Phase 2.8F.5.1 note (2026-12-15)

The native PDF stage is a **local** parser, not an external provider: no
credential, egress or provider identity is involved. Its isolation and budget
evidence is recorded in `AI_PDF_SANDBOX_SECURITY_VERIFICATION.md` and
`AI_DOCUMENT_BUDGET_ENFORCEMENT.md`. No provider row is enabled.

## Update · Phase 2.8F.5.2 (2026-12-15)

Local OCR is also a **local** stage, not a provider: the pinned Tesseract engine
and language models are contained in the document runtime, with no credential,
network, egress or remote OCR. Google Document AI is still **not approved** for
tenant documents and remains unwired. Evidence:
`AI_OCR_SANDBOX_SECURITY_VERIFICATION.md`, `AI_OCR_BUDGET_ENFORCEMENT.md`. No
provider row is added or enabled.

## Phase 2.8F.5.3 update

GCP Secret Manager is a **secret backend**, not an AI provider, so it adds no
provider row. At F.5.3 its SDK was not installed; F.5.3.1 supersedes that:
**8.1.0 is installed on Node 24.24.0**, still default-off, with a real SDK
contract tested only on local gRPC. No GCP egress occurred. Error mapping reads only
the numeric gRPC code and never returns SDK metadata. A resolved secret does not
authorize a provider call; the external-effect gateway still checks authority,
budget and approval. Evidence:
`AI_SECRET_MANAGER_ADAPTER_SECURITY_VERIFICATION.md`,
`AI_PHASE_2.8F.5.3_ACCEPTANCE.md`.

## Phase 2.8F.5.4.0 — extraction readiness (2026-12-15)

| Threat / gap | Current evidence | Required control / future acceptance | Status |
| --- | --- | --- | --- |
| Historical global key reused for private extraction | NVIDIA/Anthropic adapters do not use resolver/gateway/budget | Dedicated tenant-only extraction operation; no factory/env fallback | Confirmed gap, contained by unavailable default |
| Credential kind only declared, not enforced at resolution | Resolver does not select/check `credentialKind`; registration checks enum membership only; separate synthetic probe reproduces mismatched-kind resolution | Validate persisted `api_key` against operation policy before secret access, wrong-kind negative test (P-13) | Confirmed gap, not fixed; no wrong-kind-denial guarantee from 295 green tests |
| Model name mistaken for current availability | Official pages mark GPT-4.1 mini deprecated / GPT-5 mini shut down | Pin approved current snapshot and verify account availability separately | Documented design |
| Extraction disguised as another effect | Gateway/DB support only four effect kinds | Explicit tenant-owned extraction-job kind/attempt binding via future additive migration | Required before F.5.4 integration |
| Estimated usage falsely reported as measured | Current gateway settles `hold.quantity` | Actual validated usage by dimension; raw estimates never confirmed consumption | Confirmed gap |
| Invalid schema releases economic hold | Generic gateway has no independent semantic/usage receipt | Settle known usage even for invalid fields; unknown usage stays held | Designed, unimplemented |
| Timeout/recovery duplicates generation | Current extraction timeout is retryable; random `none` key | Stable internal-only identity, no auto retry/fallback, durable receipt adoption | Confirmed gap |
| Approval hashes omit trusted model/template changes | New provider envelope not implemented | Bind exact wire hash + schema/projection/model/template/adapter/policy versions | Designed, unimplemented |
| Provider SDK bypasses secure egress | Historical SDKs use their own transport | Operation codec inside existing gateway/controlled transport, no arbitrary client | Designed, unimplemented |
| Extra protocol fields weaken generic guard | Current depth/node/schema/header restrictions do not fit all provider envelopes | Dedicated closed codec; do not globally remove authority checks | Designed, unimplemented |
| Cancel/stale result corrupts state/accounting | Current transport lacks signal/receipt headers; confirmed replay lacks output | Socket cancel + fenced local checkpoint + separately bound late usage evidence | Designed, unimplemented |
| PII leaks despite schema-limited output | Input page text can include unrelated PII | Per-schema minimization, verified span mapping, A/B and PII sentinels; fail closed | Designed, no transfer approval |
| `store:false` assumed to mean no retention | Official API docs distinguish application storage/abuse/cache retention | Account-specific terms/data-class/region/retention/deletion approval | D-RET open |

Fresh targeted tests: **295/295**, including resolver/GCP/external boundary,
local TLS, schema/evidence and hostile extraction fakes. This is
**non-independent** application evidence, not real-provider validation,
deployed network policy or commercial approval. Local native/OCR guards remain
the only two demonstrated mandatory document budget consumers.
No new capability, permission, grant, operation or gate is enabled.
`RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET`,
`D-REC` stay open. See `AI_PHASE_2.8F.5.4.0_READINESS_ACCEPTANCE.md`.


## Phase 2.8F.5.4.1 update (2026-12-15)
New rows: persisted-kind confusion (denied before store access), wrong tenant
job binding (composite FK), manipulated schema/model/destination/header
(rejected by closed catalogue and hash checks), measured usage under-reporting
(hold retained when missing), over-reporting (real overage), duplicate
settlement (budget replay), hostile authority keys (stripped/rejected),
timeout/cancellation (uncertain, no retry). Local-only fakes and TLS; no real
provider. See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.1.1 update (2026-12-15)
New rows: crash after fence (contained, no re-send), crash during invocation
(one observed call, no second), lost response (hold retained), crash after
receipt (consumed, unrecoverable), crash during settlement (full rollback),
crash after settlement (no double ledger), stale worker (fenced write), durable
result adoption (pinned integrity). All with synthetic local TLS and real
PostgreSQL. See [F.5.4.1.1 acceptance](AI_PHASE_2.8F.5.4.1.1_ACCEPTANCE.md).

## Phase 2.8F.5.4.2 update (2026-12-15)
New rows: provider returns a withheld sensitive field (rejected by the closed
candidate mapper); provider reports another model (semantic rejection, no
adoption); provider declares its own field ambiguous/contradictory (mapped to a
review state, never a winner); verified quote does not support the value
(candidate with `evidence_value_mismatch`, never validated); boolean or
locale-ambiguous date (candidate with `evidence_value_unverified`). All are
local synthetic checks; no real provider was contacted.
