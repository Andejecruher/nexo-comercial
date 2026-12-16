# Phase 2.8C execution security acceptance

**Verdict: partial technical acceptance. Commercial authorization remains blocked.** The current runtime admits a bounded historical principal. There is no private execution producer, tenant delegation policy, private tool, private AI send, workflow, or private bot activation.

Status: **IV** implemented and verified, **ISV** implemented without sufficient verification, **P** partial, **PD** pending, **B** blocked. Status describes the requested guarantee, not whether its blocked path is safely denied.

## Validation gate and inventory

| Item | Status | Evidence |
| --- | --- | --- |
| Git and CodeGraph | IV | `develop` at `eecaaf3`, ahead of `origin/develop` by 35. Entry → exit: 48 → 78 tracked changes, 19 → 30 untracked files (`--untracked-files=all`), 0 staged. This differs from the reported baseline of 53/17. `git diff --check` and `codegraph sync -q` exit 0. `docker_nuke.sh` SHA-256 is `72eee3c8eaf525cc90e561fa87a63fc2f6a139cb38e3047f0e63a62614650db2` and was preserved. |
| Migration inventory | IV | Entry: 73 models, 45 enums, 90 directories and 90 applied migrations. Numbering starts at `00`; `89` is the final ordinal, not the count. Exit: 73 models, 45 enums, 91 directories and 91 applied on fresh. |
| 2.8B baseline | P | Backend 2,060 passed, 3 skipped; 207 suites passed, 2 skipped; typechecks, build and lint exit 0, with three existing lint warnings. Frontend 674 passed in 111 suites; typecheck and build exit 0. Initial PostgreSQL run read changed batching source before completion; its five failures do not constitute a reproduced 2.8B baseline. Final PG regression is recorded below. |
| Scoped batching | IV | `InboxProcessorService.upsertBatchWindow` and `processBatch`, `inbox_batch_binding`, scope-matching predicates on persisted resources and claim token. `inbox-execution-parity` verifies two tenants sharing a phone, a second line in tenant A, disjoint fragments and completed claims, and direct-SQL rejection of a wrong batch key. `realtime-ingress` checks max wait, generation boundaries, replay, retry membership and stale claim checkpoint rejection. |
| AIR-02 | IV | `OutboxProcessorService.resolveLineContext` re-reads Outbox ownership and uses the conversation's persistent historical line. The `conversation-line-isolation` integration test checks a manipulated foreign JSON owner/line, the actual line selected by the resolver, and no fallback for the explicit foreign line. The tenant branch still derives identity from persisted event, message, conversation, line and actor. |
| Secrets outside the approved surfaces | P | `admin-ai-containment` tests nested topic/detail and standalone DTOs plus mutation audit. The fake model test puts a synthetic secret in `AiTool.config`, schema annotations, and agent metadata. These channels are projected or omitted. Legacy storage, headers beyond this surface, arbitrary human-authored text and secure credential/DNS infrastructure are not covered by this guarantee. |

## Execution and effects

| Criterion | Status | Evidence and limit |
| --- | --- | --- |
| Explicit principal, delegated authority and verified context | P | `AiExecutionAuthorization.start`, `AiExecutionPrincipal`, and `AiExecutionScope`; historical inbound message is authoritative. Phase 2.8C.1 additionally admits `human_initiated` behind `TENANT_PRIVATE_AI_EXECUTION_ENABLED=false`, `tenant.ai.execution` and `ai_execution`. Live membership, roles and permissions are re-read on every step. `inbound_provider`, `automation` and `platform_maintenance` remain denied. See [delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md). |
| Durable identity, ownership and replay | IV (historical) | `ai_runs_source_message_id_key`, `ai_runs_execution_coherent`, `ai_execution_binding` and `ai_source_message_identity`. Two independent clients admit one turn and return its ID on replay. Legacy runs remain unclassified. |
| Effective configuration | IV (historical) | Digest of resolved agent/model, prompt version/content, topic, policy, exact tool definitions and bindings. Revocation or incompatible drift stops later effects. A current run does not adopt new config. |
| Physical integrity | P | Keeps migration 89 ownership triggers. Migration 90 adds source, immutable execution identity, invocation coherence and fenced attachment to a valid tool binding; direct SQL checks cover immutable citizen and wrong batch key. No managed private rows by policy; not every direct-SQL mutation in the requested matrix is exercised. |
| Tenant permissions and capability | P (implemented, not enabled) | `tenant.ai.configuration.read|manage` unchanged plus catalogue-only `tenant.ai.execution`; `ai_execution` capability present but default-off behind a global gate. No role, membership or Owner grant exists. Suspended membership, inactive tenant, disabled capability and revoked permission are exercised in `ai-private-execution`. |
| Authorization/registry/schemas | IV (historical) | `ToolRunner.execute`, `AiExecutionAuthorization.invoke`, `ToolRegistry.getExecutionBindings`, and `safeToolInputSchema`. Actual resolution and validation order comes from the database; no fake scope, arbitrary handler, undeclared field or spoiled UUID reaches an adapter. |
| Resource binding / AID-01 | P | Profile can update only the bound citizen. Same-owner unrelated citizens, private data, unbound tools and authority fields are denied. Conversation/ticket writes are blocked rather than authorized by arbitrary IDs. |
| CRM | P | `updateCitizenProfile` and `validateNeighborhood` re-use historical CRM/catalog operations; transaction-bound tenant adapters now exist for `createCitizen`, `confirmCitizenRegistration` and `tagCitizen` but stay behind the default-off private gate. |
| Tickets, departments and handover | P | `closeTicket`, `closeConversation`, `assignDepartment` and `escalateToHuman` now have transaction-bound tenant adapters (FSM transition, ticket state, bot silencing) but remain unreachable while the global gate and permission stay off. Current conversation attendance and FSM still gate every run, and fake responses arriving after handover are dropped. |
| Messaging and external HTTP | B | Both remain blocked as model tools. Private bot/messaging paths remain gated. `ai-execution-authorization` verifies the ordinary `AIService` path commits one historical reply and Outbox intent bound to the persisted receiver and line, despite spoofed input; delivery and consent integration for private AI are future work. `ExternalToolRunner` has no live production tool caller in this boundary. |
| Historical containment and output trust | IV for admitted adapters | No private configuration or resources can enter `historical_compat`. Tool results are wrapped as untrusted and cannot initiate transitions or grant authority. Fake direct/indirect proposals lead to no unauthorized changes. |
| Invocation identity, idempotency and fencing | IV for admitted local effects | Unique `(run_id, invocation_ordinal)`, attempt token, request hash, authorization decision and receipt; same-ordinal replay returns same receipt, incompatible input is refused, equal values at separate ordinals can both run. Local PostgreSQL transaction commits effect and receipt together. Unknown binding denial is logged without a tool FK. Phase 2.8C.1 adds abandoned-attempt recovery with `SKIP LOCKED`, immutable identity on update and quarantine. |
| Cancellation, revocation and deadline | P | Revalidation at model and tool steps and reply commits. Cancellation, lost lease, disabled agent/tool and handover reject late fake results. Revoking a live actor's permission mid-run is now exercised: the run becomes `skipped` / `authority_changed` and writes no receipt. No external-request cancellation guarantee and no independently exercised absolute deadline. |
| Limits and recovery | P | `maxIterations`, `maxToolCalls`, duplicate guard and FSM timeout retained; DB deadline and step budget added. Replay never restarts a lost model continuation. `AiRunRecovery` now contains expired runs, preserves completed effects and budgets, fences stale attempts across connections and quarantines ambiguous evidence. No lease takeover/resumable model continuation, aggregate quota or external uncertainty lifecycle. |
| Observability / HTTP | P | Scope-bound run and invocation rows with minimized payload, reason, duration and timestamps. Unknown bindings log only bounded operational evidence. No execution HTTP route or full retention/access UI. |
| Concurrent verification | P | Independent PostgreSQL connections test simultaneous starts, simultaneous invocation replay, and connection-two revocation during a provider barrier. OS-process crash/restart, uncertainty and full distributed replay matrix remain pending. |

## Audit dispositions

Canonical exact descriptions remain in [AI_DOMAIN_AUDIT.md](AI_DOMAIN_AUDIT.md) and
[AI_SECURITY_MATRIX.md](AI_SECURITY_MATRIX.md). These dispositions supersede the 2.8A audit-time status only.

| AID | Status | Evidence or residual |
| --- | --- | --- |
| 01 | P | Bound historical profile and per-proposal gate; other resource/tenant effects blocked. |
| 02 | IV | Configuration ownership under 89 and execution binding for the historical subset. |
| 03 | IV (containment) | `/admin/ai` historical and nested DTO test; private line mutation denied. |
| 04 | P | External runner closed in the execution boundary; DNS and credentials deferred. |
| 05 | B | Private AI outbound integration absent. |
| 06 | P | Configuration permissions exist; `tenant.ai.execution` and `ai_execution` added catalogue-only and default-off, never granted. |
| 07 | P | Historical and human-initiated durable identity, delegation and fencing; no autonomous principal or resumed attempt. |
| 08 | P | Minimized new evidence; old payloads and retention untouched. |
| 09 | PD | Aggregate quotas, admission and provider usage accounting. |
| 10 | P | Data labelling and fake injection checks; broad extraction/output channels deferred. |
| 11 | IV (containment) | Historical `/ai-agents`, existing tenant configuration reads. |
| 12 | IV (runtime) | `AIService.handleMessage` selects from the persisted conversation line. |
| 13 | PD | Tenant handover HTTP authority. |
| 14 | IV | `TENANT_AWARE_INBOUND_BLOCKED` now parks under `INBOUND_PARK_AI_RUNTIME_BLOCKED`; scoped batch or per-event protection preserves owner and retry budget. |
| 15 | PD | Privileged multimodal test surface. |
| 16 | P | DTO/audit/provider log improvements; storage/credential infrastructure deferred. |

| AIR | Status | Evidence or residual |
| --- | --- | --- |
| 01 | IV | Persisted line resolution plus 2.8B owner/default regression. |
| 02 | IV | `conversation-line-isolation` manipulated payload + real resolver/fake send. |
| 03 | B | No future memory service; scoped batch keys remove the current phone collision. |
| 04 | P | AI fake proposes unrelated contact, tool and authority fields; no unauthorized write. |
| 05 | ISV | Existing realtime owner gates; two-tenant emulator acceptance not run here. |
| 06 | PD | Provider data residency/retention contract. |
| 07 | IV (historical) | Migration 89 ownership and migration 90 immutable source evidence. |
| 08 | P | Post-response revocation barrier; mid-run permission revocation exercised; in-flight external effect remains blocked. |
| 09 | PD | Aggregate cost enforcement and experiment. |
| 10 | P | Bounded external response transport and untrusted labels; real effects blocked. |
| 11 | PD | Anthropic deployment dependency audit. |
| 12 | IV | Scoped batching in `inbox-execution-parity`. |
| 13 | B | Browser sessions out of scope. |
| 14 | B | Multicotizador adapter out of scope. |
| 15 | PD | Handover realtime verification across owners. |
| 16 | P | Tenant config requires explicit permission; consent policy remains open. |

| Threats | Disposition |
| --- | --- |
| T-AI-01…05 | 01 configuration IV/private B; 02 P history/batching; 03 B no RAG; 04–05 P historical authorization. |
| T-AI-06…10 | 06–08 P fake injection and secret projections; 09–10 B absent workflow/browser engines. |
| T-AI-11…15 | 11 P prior SSRF controls plus runtime B; 12 P strict input, no dynamic execution; 13 P bounded historical run; 14 PD quota; 15 B private send. |
| T-AI-16…20 | 16 B external effects; 17 P live historical revocation; 18 B agent document flow; 19 P local receipt/external B; 20 P evidence minimization. |
| T-AI-21…25 | 21–24 IV containment, line binding, AIR-02 and batch isolation; 25 ISV realtime emulator. |
| T-AI-26…30 | 26 PD provider contract; 27 IV for admitted sources; 28 P local revalidation; 29 P bounds and external B; 30 PD dependency audit. |

## Test scenario matrix

| ID | Status | Concrete evidence or remaining dependency |
| --- | --- | --- |
| AI-T01 | IV config / B execution | `ai-configuration-ownership`: tenant reads; private execution unavailable. |
| AI-T02 | IV config | `ai-configuration-ownership`: foreign resource and owner-change denial. |
| AI-T03 | IV config | `ai-configuration-ownership`: cross-owner assignment and SQL constraints. |
| AI-T04 | IV config / B execution | Dual-user ownership test; no tenant run producer. |
| AI-T05 | IV config / B execution | Owner without AI config permissions denied. |
| AI-T06 | IV | `admin-ai-containment`: historical admin cannot mutate tenant line. |
| AI-T07 | IV | `admin-ai-containment`: nested DTO, tool DTO, and audit sentinels. |
| AI-T08 | P | Historical tool allowlist blocks ticket/conversation writes; distinct private runtime absent. |
| AI-T09 | IV (bound adapter) | `ai-execution-authorization`: same-owner foreign contact and unsupported ticket. |
| AI-T10 | IV | `ai-execution-authorization`: unrelated tool definition denied. |
| AI-T11 | IV (historical) | Fake model provides unauthorized parameters and unrelated resource IDs. |
| AI-T12 | P | Untrusted tool role and attachment label; no full malicious document round trip. |
| AI-T13 | B | No agent document path. |
| AI-T14 | P | Scoped messages/batches; no additional memory service. |
| AI-T15 | B | No RAG. |
| AI-T16 | P | No private credential resolution, secret delivery or external adapter. |
| AI-T17 | P | Runtime `human_initiated` admission and live delegation verified in `ai-private-execution`; no authenticated HTTP producer exists. |
| AI-T18 | IV | Fake provider barrier; disable agent on second PostgreSQL connection. |
| AI-T19 | P | Private gate, capability and permission denied by default and never enabled. |
| AI-T20 | PD | Tenant AI rate limits. |
| AI-T21 | P | Persistent per-run steps and invocation budget; no tenant usage accounting. |
| AI-T22 | P | Cross-client run/invocation serialization; no aggregate AI semaphore. |
| AI-T23 | IV | Source replay and atomic local receipt; incompatible invocation hashes denied. |
| AI-T24 | B | No admitted external effect or uncertainty resend. |
| AI-T25 | P | Expired lease cannot continue and replay cannot renew model budget; `AiRunRecovery` contains, fences and quarantines abandoned attempts without resuming the model. |
| AI-T26 | IV (historical) | Fake provider barrier; handover on a second connection. |
| AI-T27 | P | Sending tool blocked; private authorization integration absent. |
| AI-T28 | B | Workflow versions deferred. |
| AI-T29 | B | Workflow triggers deferred. |
| AI-T30 | B | No browser session. |
| AI-T31 | B | No quote provider. |
| AI-T32 | ISV | Emulator-dependent realtime scenario was not executed. |
| AI-T33 | B | No evidence-query route or tenant authorization. |
| AI-T34 | PD | Retention and evidence lifecycle. |
| AI-T35 | P | Fake result after cancellation and lease loss; no external cancellation claim. |
| AI-T36 | IV | Two-tenant, three-line batch and SQL scope fixture. |

### Mandatory PostgreSQL checks (request §34)

| Checks | Status and evidence |
| --- | --- |
| 1–2, 8–9 | Historical identity, owner/provenance and immutable resources: IV in `ai-execution-authorization` (`admits one source message once`; `rejects forged scope`). Private execution bindings: B. |
| 3–6 | IV for historical agent/line/foreign resource rejection in `ai-execution-authorization`; cross-owner references under 89 in `ai-configuration-ownership`. Private runtime: B. |
| 7, 10–11 | IV for tenant catalogue binding and dual-user/Owner HTTP configuration in `ai-configuration-ownership`. Corresponding live private execution checks: B. |
| 12–14 | IV in `ai-execution-authorization` (`rejects forged scope`): out-of-scope same-owner citizen, unrelated tool and invalid UUID/authority fields leave both contacts unchanged. |
| 15–16, 18 | IV for the runtime boundary in `ai-private-execution`: suspended membership, inactive tenant, missing capability and revoked permission deny admission or stop the run. No HTTP producer or production enablement exists. |
| 17, 19, 21 | IV for historical fake model response rejected after agent disable, handover or expired lease on second connection; stale batch checkpoint independently verified in `realtime-ingress`. |
| 20 | ISV: DB checks absolute deadline; late result fixture independently changes the lease, not the deadline. Recovery tests assert the deadline is never extended. |
| 22–24 | IV for admitted effects: separate clients and run/receipt locks, same invocation compatible replay, distinct ordinals, incompatible hash, source rerun suppression. |
| 25 | B: no external uncertain result admitted; no reconciliation adapter. |
| 26 | IV in `inbox-execution-parity`: two tenants plus second line, three claims and no mixed fragments. |
| 27–28 | IV for configuration and historical effects: `ai-configuration-ownership`, `ai-execution-authorization` and `conversation-line-isolation` with altered Outbox payload. |
| 29 | IV: fresh plus 89 → 90 upgrade preserving unclassified rows and migration 89 rules. |

## Blockers and Phase 2.8D dependencies

RB-AI-TENANCY, RB-AI-CONTEXT, RB-BOT, RB-AI-QUOTA, RB-AI-SECRETS, RB-IDENTITY and RB-LEGACY remain open commercially. `TENANT_AWARE_INBOUND_BLOCKED` and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` are preserved. Workflow work must define its own producer, verified trigger, authorization policy, source authority and resume contract. Domain adapter integration, effective external destinations, cancellation of in-flight operations, and independent review remain open.

## Verification commands and outcomes

Database commands and tests used a disposable PostgreSQL 16 instance; no shared database was migrated.

| Command | Exit | Evidence |
| --- | --- | --- |
| `prisma validate`, `prisma generate` with `backend/prisma/schema.prisma` | 0 / 0 | Valid schema and generated client. |
| `prisma migrate deploy`, `prisma migrate status` on fresh database | 0 / 0 | `_prisma_migrations`: 91 completed, `00` through `90`. |
| `npm --prefix backend run test:postgres -- --testPathPattern='ai-execution-authorization\|inbox-execution-parity\|realtime-ingress\|admin-ai-containment\|outbox-fencing\|conversation-line-isolation\|ai-configuration-upgrade'` | 0 | 7 suites, 61 passed, 1 skipped. Upgrade 88 → 89 → 90 retained synthetic legacy run, invocation and phone window without assigning authority. |
| `npm --prefix backend run test:postgres` final serial run | 0 | 62 suites, 752 passed, 1 skipped. The overlapping run had one existing multiprocess invalidation latency assertion fail at p95 28,668 ms against a 5,000 ms bound. Serial p95 was 1,456 ms on rerun and 1,485 ms in the final run. No assertion or invalidation implementation was changed. |
| `npm --prefix backend test` | 0 | 207 suites and 2,052 tests passed; 2 suites and 3 tests skipped. Eight legacy direct-runner assertions depended on dispatch without an execution scope; those tests were replaced with the mandatory-boundary assertions and PostgreSQL execution/invocation regressions. |
| `npm --prefix backend run typecheck`, `typecheck:test`, `lint`, `build` | 0 each | Lint: 0 errors, three pre-existing warnings in `department.repository.ts`. |
| `npm --prefix frontend test`, `typecheck -- --incremental false`, `build` | 0 each | 111 test suites and 674 tests passed; build and independent typecheck passed. |
| `git diff --check`; `codegraph sync -q <project-root>` | 0 / 0 | Index reports up to date. |

## Changed files by responsibility

- Persistence: `backend/prisma/schema.prisma`, migration `00000000000090_ai_execution_identity_and_tool_authorization/migration.sql`. New FKs and checks guard the source/ordinal contract; unique indexes enforce replay identity; the inbox index serves scoped claim lookup. `principal_kind` uses a single admitted-value SQL check so adding a future code-level principal cannot enable it by itself.
- AI runtime: `backend/src/ai/security/{ai-execution-authorization,tool-input-schema}.ts`, `ai/{core/types,runners/tool.runner,orchestrator/orchestrator,providers/base.provider,providers/openai.provider,registry/agent.registry,registry/tool.registry,services/ai.service}.ts`. The existing logger remains available for legacy audit/test callers.
- Worker and routing: `backend/src/services/events/{inbox-batch-key,inbox-processor.service,outbox-processor.service}.ts`, `services/ingress/inbound-execution-boundary.ts`, `services/orchestrator/{ai-runtime.factory,message-orchestrator.service}.ts`, `services/tasks/{background-task-reconciler.service,cloud-tasks-dispatcher.service}.ts`, `services/system.service.ts`, and `worker-app.ts`.
- DTO and audit: `backend/src/controllers/ai-configuration.controller.ts`, `backend/src/middlewares/ai-configuration-audit.middleware.ts`, `backend/src/ai/runners/external-tool.runner.ts`, and `frontend/components/ai/ToolForm.tsx`.
- Tests: PostgreSQL suites `ai-execution-authorization`, `inbox-execution-parity`, `realtime-ingress`, `conversation-line-isolation`, `outbox-fencing`, `admin-ai-containment`, `ai-configuration-upgrade`; unit/integration contracts for provider redaction, orchestrator, AI service, FSM routing, batching, Cloud Tasks, outbox and manual inbox replay.
- Docs: ADR-006, the four execution contracts linked above, this acceptance report, the AI/security/worker/testing/rollout corpus, and the ODD task and acceptance record.

## Phase 2.8C.1 delta — private delegation and recovery

The private execution boundary now admits `human_initiated` in addition to `historical_compat`,
strictly behind three default-off controls: `TENANT_PRIVATE_AI_EXECUTION_ENABLED=false`, the
catalogue-only `tenant.ai.execution` permission (never granted) and the `ai_execution` capability.
Delegation is live: membership, roles, permissions, tenant status and capability are re-read on
every step in the executing transaction, and are never persisted as delegated authority.

Transaction-bound tenant adapters exist for CRM, tickets, departments and handover. They share the
invocation transaction, open no nested transaction or second client, and commit the local effect
and its receipt atomically. `AiRunRecovery` contains abandoned runs with `FOR UPDATE SKIP LOCKED`,
preserves completed effects and budgets, quarantines ambiguous evidence, and never returns a
terminal run to `pending`.

Migration `00000000000091_ai_private_execution_delegation` adds `ai_runs.actor_user_id`, the
`human_initiated` coherence branch, tenant-aware execution binding, immutable actor/invocation
identity and the catalogue-only permission. No tenant, capability or grant was enabled.

Full evidence and the four verdicts: [AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).

---

## Phase 2.8F.4 status (2026-12-15)

Phase 2.8F.4 adds reconciliation and approval surfaces behind dedicated permissions, default-off, with tenant isolation enforced by composite FKs and triggers.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.
