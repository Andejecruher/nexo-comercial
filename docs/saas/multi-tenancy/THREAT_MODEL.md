# Threat model — Phase 2.4H (messaging, media, storage, realtime)

Status: working document for the 2.4H hardening checkpoint. It describes the
threats the isolation boundary must resist and how each one is currently
handled. It does not claim independent approval.

## Trust principles

- A tenant column is not authorization.
- A permission is not module availability.
- A payload, room name, storage key or JWT claim is never an ownership source.
- Default deny: a missing owner is never "historical by accident".
- Platform administration is not tenant operation.

## Actors

| Actor | Intent assumed |
| --- | --- |
| Unauthenticated user | Obtain data or capabilities without identity |
| Authenticated user without membership | Reach tenant data through a global session |
| Owner with `tenant.workspace.read` only | Receive operational events through a broad subscription |
| Reader (`tenant.messaging.read`) | Read; must not gain write/send |
| Writer (`tenant.conversations.manage`) | Manage conversations; must not cross tenants |
| Sender (`tenant.messaging.send`) | Send only inside its tenant and only when enabled |
| User with multiple memberships | Reuse an attachment/credential/event from the other tenant |
| Suspended user / suspended membership | Keep capabilities after suspension |
| User with a revoked session | Keep an open WebSocket after logout |
| Global platform administrator | Reach tenant content through `platform:admin` |
| Historical user authorized on legacy data | Reach tenant-owned rows through legacy routes |
| Worker (outbox, media, realtime relay) | Mix contexts or resend an ambiguous attempt |
| Webhook (Meta) | Reassign ownership or impersonate a line |
| Internal service / Pub/Sub | Deliver an event to the wrong subscriber |
| Storage / provider | Serve a file by key without an ownership check |

## Assets

Contacts and phones, conversations, messages and bodies, attachments and bytes,
delivery/read states, communication lines, WhatsApp credentials and tokens,
inbox state, outbox events, realtime outbox events, signed URLs, sessions,
permissions and memberships.

## Trust boundaries

HTTP (Express) · PostgreSQL (constraints, triggers) · Prisma · Meta webhooks ·
Object storage (GCS / Drive) · Workers and Cloud Tasks · Pub/Sub · Socket.IO /
WebSocket · credential cache · external WhatsApp provider.

## Threats and current treatment

| ID | Threat | Boundary | Severity | Status |
| --- | --- | --- | --- | --- |
| TM-01 | Global admin receives tenant message/contact/attachment events via `platform:admin` | Realtime | High | Mitigated (2.4H) |
| TM-02 | Member without `tenant.messaging.read` receives messaging events through the tenant room | Realtime | High | Mitigated (2.4H) |
| TM-03 | Logout/revoked session keeps an open socket indefinitely | Session/WebSocket | High | Mitigated with 60 s residual window |
| TM-04 | Unbound Attachment (template upload receipt) reused by another tenant of the same user | Storage/DB | High | Mitigated (migration 70 + bind checks) |
| TM-05 | Legacy attachment route serves tenant files to a global panel permission | HTTP/Storage | Medium | Mitigated (tenant files return 404) |
| TM-06 | Legacy event bridge broadcasts conversation events to the whole namespace | Realtime | Medium | Mitigated |
| TM-07 | Worker that lost its lease overwrites the result of the current owner | Outbox | Medium | Mitigated (attempt-token condition) |
| TM-08 | Recovered lease resends a message the provider may have accepted | Outbox | High | Mitigated (durable fence + quarantine); exactly-once not claimed |
| TM-09 | Receipt from line A mutates a message of line B | Webhook/DB | High | Mitigated (line resolution + ownership check) |
| TM-10 | Media worker processes another tenant's file | Worker/Storage | High | Mitigated (message/conversation/line/attachment consistency) |
| TM-11 | Signed URL stays valid after revocation | Storage | Medium | Accepted + documented (15 min expiry, no revocation) |
| TM-12 | Realtime event reassigned to another tenant | DB/Realtime | High | Mitigated (trigger + relay validation) |
| TM-13 | Deactivated line keeps using cached credentials | Cache/Provider | High | Mitigated (bypass + alias-wide invalidation) |
| TM-13b | Path traversal / SSRF through storage key or URL | Storage | High | Mitigated (`assertObjectPath`, server-generated keys) |
| TM-14 | Distributed fan-out delivers an event to the wrong replica/subscriber | Pub/Sub | High | **Blocked** (emulator unavailable) |
| TM-15 | Frontend keeps cached events after tenant switch | Frontend | High | **Blocked** (no safe switch UI; operation disabled) |
| TM-16 | Per-tenant module enablement is bypassed by a client flag | Config | Medium | Pending (strategy only, ADR-002) |
| TM-17 | Attachment owner is cleared or reassigned | DB | High | Mitigated (immutability trigger) |
| TM-18 | Ambiguous historical attachment is assigned to a tenant | Backfill | High | Prevented: conflicting/ambiguous rows stay NULL |
| TM-19 | Independent verification is claimed without a reviewer | Process | High | **Blocked** (see INDEPENDENT_SECURITY_REVIEW.md) |

## Out of scope for 2.4H

CRM/ticket/campaign module isolation, general RLS, subscriptions, billing,
inventory, AI agents, full frontend multi-workspace, and real-data backfill.

## Residual windows (explicit)

- Realtime authorization and session state are revalidated every **60 s**; a
  revoked session or permission can keep delivering until the next heartbeat.
- Signed GET URLs remain valid until their **15 min** expiry even after the
  permission that produced them is revoked.
- A refresh-token rotation deletes the previous session row; a socket holding an
  access token bound to that old `sid` is disconnected at the next heartbeat and
  must reconnect with the new token. This is intentional and documented.

## Phase 2.4I re-verification

- New threat family: per-tenant capability enablement (self-enablement,
  implicit enablement, global-gate bypass, capability-as-permission,
  cross-tenant leakage, unaudited change, disabled-module operation). Controls
  and evidence are tracked in `SECURITY_MATRIX.md` (rows 4I-1 … 4I-11).
- Residual outbox fencing (lost lease releasing the fence before the state
  write) was confirmed and fixed; see `SECURITY_FINDINGS.md` F-1.
- No threat is downgraded to "mitigated" without an executed test. Distributed
  realtime and the exhaustive legacy route audit remain unverified and are
  listed as blocked/pending in `MESSAGING_READINESS_PHASE_2.4I.md`.

## Parked inbound events (Phase 2.4 residual)

Threat: a tenant keeps `messaging_inbound` disabled while webhooks keep
arriving, exhausting storage or hiding an unbounded backlog.

Mitigation: parked events (pending, tenant-owned, never ingested, unlocked) are
counted per tenant; an alert fires at the configured percentage; expired or
over-quota rows are dead-lettered with an explicit reason, never silently
deleted, and keep their owner for controlled recovery. Terminal history is
purged in bounded batches. Defaults are configurable and not contractual.
Residual risk: the parking footprint is inferred from durable fields (there is
no dedicated `parked_at` column), so a very old ordinary pending row could be
included; the action preserves the row and requires an operator to accept the
retention policy.

## Phase 2.5G update

Technical acceptance evidence is consolidated in
[TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md](TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md).
The ticket-media bypass (P3) is now part of the threat history and is mitigated.


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

2.6G threats considered: forged/foreign delivery receipt (contained by HMAC + line + tenant + wamid), cross-tenant metrics read (scope + opaque 404), campaign event leakage to platform admins (dedicated room, fail-closed), out-of-order/duplicate receipts (monotonic matrix + idempotency), uncertain resend (quarantine), and revoked-execution reactivation (not implemented; remains blocked).


## Phase 2.6H update

Campaign threats CM-01…CM-25 are re-evaluated in
[CAMPAIGN_FINAL_ACCEPTANCE_PHASE_2.6H.md](CAMPAIGN_FINAL_ACCEPTANCE_PHASE_2.6H.md).
Cross-tenant access and unauthorized send paths are corrected or contained; the
remaining threats are the non-transactional provider window (TOCTOU narrowed,
not eliminated), eventual revocation, missing distributed fairness/limits and
missing operational opt-out tooling. No tenant is enabled and the outbound gate
stays false.

## Phase 2.7C update

Threats mitigated: cross-process overuse of one line, cross-tenant coupling via
a shared destination counter, clock-skew token creation, partial consumption on
denied multidimensional acquisition, and rate-limit rejection being recorded as
an uncertain external result. Residual: provider aggregate limits unknown,
historical consumers outside the shared budget, no global fairness.

## Phase 2.7D threats and mitigations

| Threat | Mitigation | Residual |
| --- | --- | --- |
| Fairness starvation by a high-volume tenant | Persisted least-recently-served cursor, per-tenant try-lock, in-flight caps | A continuously rate-limited tenant can still wait for its backoff |
| Slot theft / release by an obsolete holder | Token + holder checks on renew/release; send fence re-check | A race between the final check and the provider call remains (TOCTOU) |
| Over-admission after lease expiry | Conservative TTL above provider timeout; uncertain results hold the lease; no auto-resend | A slow provider request can outlive its lease |
| Queue depth exhaustion / memory growth | Atomic per-tenant admission; bounded deferral; no accepted intent deleted | Historical/bulk producers remain outside |
| Parked event monopolizes Inbox | Bounded backoff with no retry consumption | Batch-window path unchanged |
| Coordination database unavailable | Fail closed, defer, no local unlimited fallback | Availability depends on PostgreSQL |

No new trust boundary or external service was introduced.

## Phase 2.7E threats

| Threat | Control | Residual |
| --- | --- | --- |
| Stolen/revoked access token keeps working | Per-request session policy on the shared HTTP boundary | 15-minute token model is unchanged; DB outage → 503 |
| Client selects another user's session | sid bound to token subject, code check, single query | None known |
| Historical token without session | Rejected, forced re-login | Rollout window of one token lifetime |
| Invalidation payload used to grant access | Closed catalog, strict schema, no effective permissions; consumers re-read | None known |
| Forged Pub/Sub push | Existing OIDC audience + service-account verification | Deployment configuration is external |
| Duplicate/replayed invalidation | Bounded dedupe + idempotent re-read | Dedupe is per process, harmless |
| Delayed/out-of-order invalidation restores access | No snapshot application, no host-clock ordering | Convergence may be delayed |
| Lost invalidation leaves stale authorization | HTTP authoritative; WS heartbeat; cache TTL; bypass | Bounded, not instant |
| Stale process raises shared rate capacity | Persisted capacity/refill with `LEAST` | Legitimate increase deferred |
| Invalidation event leaks secrets | Contract forbids tokens/credentials; narrow fields | Operational logs must stay bounded |
| Parked-event stampede | Bounded batch, persisted revalidation, jitter | Batch size is a tuning choice |
| Platform admin receives tenant content | Separate rooms, platform room only for historical | Presence is per process |

No retroactive cancellation of external effects is claimed.

## Phase 2.7G additions

| Threat | Control | Residual |
| --- | --- | --- |
| Late bulk writer claims success after lease reassignment | Random per-attempt token fence | None within the tenant consumer; the historical consumer keeps its legacy path |
| Retry closes a replacement ticket | Target ticket persisted before the effect; recovery never resolves the active ticket | An item without intent stays uncertain |
| Uncertain result is re-sent | Uncertain is terminal; no automatic replay; guard requires evidence | Manual reconciliation is blocked until a policy exists |
| Export file generated for a revoked actor | Current authorization re-read before generation and before credentials | A job already uploaded remains an object; the download path revalidates |
| Signed URL outlives the session | Short configurable TTL; new URLs denied after revocation | Already-issued URLs remain valid for their window |
| Mass send bypasses an opt-out | Tenant-scoped exclusion check before the bulk effect | Consent evidence is not modeled transversally |
| Retention deletes the only evidence | State-specific policies; protected rows; predicate re-applied at delete | Defaults need approval |
| Orphan deletion removes a referenced or replaced object | Reference re-read immediately before delete; generation precondition; namespace allow-list | A provider without preconditions relies on the recheck |
| Metrics leak PII or explode cardinality | Closed label set, truncation | Callers must not put ids in `operation` |

## Phase 2.7H (final)

Phase 2.7 infrastructure acceptance is recorded in
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`; stability evidence in
`INFRASTRUCTURE_STABILITY_REPORT.md`; bounded load evidence in
`INFRASTRUCTURE_LOAD_TEST_REPORT.md`; rollout blockers in
`COMMERCIAL_ROLLOUT_BLOCKERS.md`. No tenant is enabled, no commercial
authorization is granted, and Phase 2.8 has not started.

## Phase 2.8A update — AI domain

Phase 2.8A audited the AI domain (design only, no code change, no tenant
enabled). The AI agent is treated as a principal with a persisted owner, never a
privileged user. Current containment: tenant-owned inbound is blocked before the
AI engine and every AI repository uses an explicit historical scope. That is a
block plus historical partition, not tenant AI isolation.

| Threat family | Current treatment | Status |
| --- | --- | --- |
| Cross-tenant agent access / configuration sharing | Tenant execution blocked; AI configuration is global | Contained for execution; open for configuration |
| Cross-tenant memory | History scoped by conversation tenant; no memory service | Partial / not applicable |
| Cross-tenant knowledge retrieval | No knowledge base, embeddings, vector store or RAG | Not applicable |
| Tool authorization bypass / confused deputy | Tool name allowlist only; model-supplied resource IDs; no per-call authorization | Open |
| Direct / indirect prompt injection | Guardrail prompt only; media-derived text labelled as system context; tool output verbatim | Partial / open |
| Credential leakage | Encrypted line tokens; global env provider keys; plaintext metadata and tool headers; credential DTOs | Open |
| Workflow manipulation | No workflow engine | Not applicable |
| Browser session leakage | No browser automation | Not applicable |
| SSRF | Literal private host check, optional allowlist, redirects followed | Partial |
| Unsafe output handling | Code-like output guardrail; typed tools | Partial |
| Unbounded execution / cost exhaustion | Per-run iteration and tool caps; no aggregate budget | Partial / open |
| Unauthorized messaging | Tenant AI blocked; AI outbound bypasses the tenant chain | Contained now; open design |
| Duplicate external effects | WhatsApp outbox fenced; HTTP tools unfenced | Open for HTTP tools |
| Stale authorization during a run | No re-check between iterations | Open |
| Malicious documents | Internal test surface only; not integrated in the agent turn | Not reachable in agent flow |
| Recovery of uncertain effects | Outbox quarantine; no AI tool recovery | Open for AI tools |
| Sensitive logging | Full prompts and tool payloads persisted without retention | Open |

The complete AI threat model (T-AI-01…T-AI-30), the authorization matrix and the
two-tenant verification matrix are in `AI_SECURITY_MATRIX.md`. Confirmed defects
are AID-01…AID-16 in `AI_DOMAIN_AUDIT.md` §31. No Critical defect is confirmed,
and no tenant AI execution is authorized.

---

## Phase 2.8B AI configuration containment

| Threat family | 2.8B treatment |
| --- | --- |
| Cross-tenant AI configuration access | Owner scopes + PostgreSQL triggers + tenant/historical HTTP split |
| Confused deputy through global AI admin | Legacy admin restricted to historical lines/configuration |
| Credential leakage in AI DTOs | Line/tool DTO redaction |
| Server secret exfiltration by external tool | Closed credential catalogue; arbitrary env reference impossible |
| SSRF through redirect | Redirects disabled; allowlist mandatory; full DNS control remains 2.8F |
| Cross-owner execution evidence | `ai_runs`/`ai_tool_calls` owner-consistency triggers |
| Tool authorization bypass | Still open: AID-01 belongs to 2.8C |
| Prompt injection | Not mitigated; only the media label was corrected |

The threat model is not closed by configuration ownership.

## Phase 2.8C threats and controls

Model instructions and tool output can propose an effect but cannot mint an execution scope, select an unauthorized binding, or change the bound contact. Database fencing and transaction rollback protect the admitted local adapter. Residuals include private-principal policy, no resumable model continuation, raw historical evidence retained from previous phases, provider retention, DNS/credential controls, and 2.8G evidence retention. See [AI execution acceptance](AI_EXECUTION_SECURITY_ACCEPTANCE.md).

## Phase 2.8C.1 threats and controls

The human-initiated path adds live delegation (a revoked permission or disabled capability stops
the next step), tenant-aware physical binding (message, conversation, line, agent, topic and prompt
must share the tenant), immutable actor and invocation identity, and abandoned-run
recovery/quarantine. The model cannot supply `tenantId`, `actorId`, permissions or scope, and AI
configuration permission is not execution authority. Residual risks are an absent authenticated
producer, no external-effect exactly-once guarantee, no operator quarantine review UI, and
irreversible effects already committed under the run lock. See
[delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).

## Phase 2.8D.2 threats

| Threat | Control |
| --- | --- |
| Cross-tenant execution by UUID | Scope merges `tenant_id` last; composite FKs; foreign = 404 |
| Version swap after admission | Version id + digest pinned and immutable; trigger verifies published ownership |
| Idempotency replay escalates authority | Replay returns the same execution after live scope; different request hash = 409 |
| Worker forges a step type | Step rows are created from the pinned graph; type is immutable; runner cross-checks |
| Duplicate execution by two workers | `FOR UPDATE SKIP LOCKED` + partial unique running attempt |
| Late writer overwrites a checkpoint | Token + lease + status rechecked under `FOR UPDATE` |
| Success without checkpoint | Deferred constraint triggers both directions |
| Prototype pollution / code injection in step config | Closed grammar, safe paths, no `eval`/`Function`, bounded documents |
| Revoked actor keeps executing | Authority rebuilt from persisted rows before each step and at checkpoint |
| Unbounded work / noisy tenant | Open-execution and running-step limits, deadline, attempt budget, fairness cursor |
| SSRF / external call | No network, filesystem or provider call exists in the runtime |

Residual risks: the original combined-load invalidation failure was not
reproduced; unrelated unit suites fail in this container; no independent review
sign-off yet; `uncertain` outcomes are not modeled for effectful tools.

<!-- phase-2.8d.3 -->
## Phase 2.8D.3 update

- AI admission is durable: an `AiRun` may exist as `pending` before a worker
  claims it. No `running` row represents unclaimed work.
- `ai_execution` and `domain_tool` steps are integrated behind an injected
  effect runtime. Every operational gate remains off by default.
- Workflow steps can be `waiting` (child/effect in progress, no concurrency
  slot) or `uncertain` (terminal, never retried automatically).
- Domain effects keep a durable receipt in `workflow_step_effects`. A confirmed
  effect is adopted, never repeated; incompatible arguments are rejected.
- The AI worker and dispatcher are not deployed, and no tenant, bot or
  commercial capability was enabled.
- Details: `WORKFLOW_PHASE_2.8D.3_ACCEPTANCE.md`, `AI_DURABLE_EXECUTION_DISPATCH_AND_WORKER.md`,
  `WORKFLOW_AI_STEP_INTEGRATION.md`, `WORKFLOW_DOMAIN_TOOL_AUTHORIZATION.md`,
  `WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN.md`, `WORKFLOW_DOMAIN_EVENTS_AND_RECOVERY.md`.

<!-- phase-2.8d.3.1 -->
## Phase 2.8D.3.1 update

- The AI worker now renews its lease with a fenced PostgreSQL update at one
  third of the lease. The heartbeat never extends the deadline, never resets
  budgets and never restores revoked authority; failure aborts local work.
- Real independent Node processes verify exclusive AI claim, crash after claim,
  prolonged calls, killed workers, late writers, cancellation, revocation and
  deadline behavior.
- Independent processes also verify domain-effect recovery: no duplicate
  mutation after a crash between the confirmed receipt and the workflow
  checkpoint, and a late writer is fenced.
- Ticket domain events are written in the same transaction as the domain effect
  and the receipt through the transactional notifier; the outbox relay
  publishes after commit.
- Fairness across work classes is still **not measured**. The invalidation
  latency under full load was reproduced and classified as environment/load
  contention, not a data-integrity defect; authoritative checks still deny
  revoked operations.
- All gates remain off. No tenant, bot, workflow or external tool was enabled.
- Detail: `WORKFLOW_PHASE_2.8D.3.1_STABILITY_AND_ACCEPTANCE.md`,
  `AI_WORKER_LEASE_HEARTBEAT_AND_FENCING.md`,
  `WORKFLOW_DISTRIBUTED_EFFECT_RECOVERY_VERIFICATION.md`.

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 threats

| Threat | Mitigation | Residual |
| --- | --- | --- |
| Forged event payload | Validated against the wait schema; closed catalogue; no external ingress enabled | An actor with database access is outside the model |
| Cross-tenant event | Tenant + bound conversation check at insert, match and consumption | None known |
| Event replay | One event per wait; external-id hash; immutable consumed rows | None known |
| Wait as trigger escalation | Wait never starts an execution; principal revalidated | Autonomous policy still unimplemented by design |
| Resource exhaustion by waits | Execution and step limits bound waits; no lease while waiting | Per-tenant wait count is not separately measured |
| Late event after expiry/cancel | Authoritative clock/state check; no reactivation | None known |
