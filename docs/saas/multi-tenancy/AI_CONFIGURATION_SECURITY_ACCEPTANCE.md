# AI Configuration Security Acceptance (Phase 2.8B)

**Repository:** `Andejecruher/nexo-comercial` · branch `develop`
**Nature:** configuration ownership and containment only. No AI execution was enabled, no tenant was enabled, no real provider was called, no WhatsApp message was sent, `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.
**Companions:** [AI_CONFIGURATION_DATA_OWNERSHIP.md](AI_CONFIGURATION_DATA_OWNERSHIP.md) · [AI_CONFIGURATION_SCOPES_AND_ADMINISTRATION.md](AI_CONFIGURATION_SCOPES_AND_ADMINISTRATION.md) · [AI_PLATFORM_CATALOG_AND_PRIVATE_CONFIGURATION.md](AI_PLATFORM_CATALOG_AND_PRIVATE_CONFIGURATION.md) · [AI_DOMAIN_AUDIT.md](AI_DOMAIN_AUDIT.md)

Status vocabulary: **IV** implemented and verified · **IP** implemented without sufficient verification · **PA** partial · **PD** pending · **BL** blocked.

---

## 1. Defects AID-01 … AID-16

| ID | Severity | 2.8B status | What changed | What remains |
| --- | --- | --- | --- | --- |
| AID-01 | High | PD (contained) | Tenant AI remains blocked; historical scopes unchanged | Tool execution context binding and per-call authorization belong to 2.8C |
| AID-02 | High | IV (configuration) / PD (execution) | Owner columns, composite uniqueness, tenant-leading indexes, scoped repositories/registries, PostgreSQL owners | `AiRun`/`AiToolCall` execution identity is 2.8C |
| AID-03 | High | PA (contained) | Legacy admin restricted to historical lines/configuration; tenant line AI binding requires tenant permission; DTOs redacted | Credential administration remains platform-managed; full line ownership contract is later |
| AID-04 | High | PA (contained) | Closed credential catalogue (empty), mandatory allowlist, HTTPS, no redirects, 1 MiB cap, JSON content type, timeout cap, non-secret headers only | DNS rebinding and effective destination control belong to 2.8F |
| AID-05 | Med (latent High) | PD | Tenant AI is still blocked | AI outbound must use the tenant outbound chain in 2.8E |
| AID-06 | Medium | PA | `tenant.ai.configuration.read|manage` catalogue permissions only | No AI capability, no execution permission (2.8C) |
| AID-07 | Medium | PA | `AiRun` owner-consistency trigger (AIR-07) | Principal, execution id, attempt, budget, idempotency: 2.8C |
| AID-08 | Medium | PD | No change | Redaction/retention: 2.8G |
| AID-09 | Medium | PD | No change | AI budget/limits: 2.8F |
| AID-10 | Medium | PA | Media-derived content is now labelled `[DATOS ADJUNTOS NO CONFIABLES]` instead of `[CONTEXTO DEL SISTEMA]` | This is not a prompt-injection mitigation; tool authorization is 2.8C |
| AID-11 | Medium | IV (contained) | `/ai-agents` returns only historical agents and historical lines | A tenant-aware inbox filter needs its own route |
| AID-12 | Medium | PA | Agent resolution requires an explicit owner; line/default lookups are owner-filtered (AIR-01) | Citizen-phone-as-line-phone semantics remain for 2.8C |
| AID-13 | Low | PD | No change | Handover domain authorization: 2.8D |
| AID-14 | Low | PD | No change | Inbox retry semantics: 2.8C/D |
| AID-15 | Low | PD | No change | Multimodal test surface remains privileged and global |
| AID-16 | Medium | PA | Line/tool DTOs redacted; credential reference closed; no secret values in HTTP responses | `verifyToken`/`webhookSecret` plaintext storage and provider credentials remain until a secret store (2.8F) |

No Critical defect is claimed to be closed.

---

## 2. Potential risks AIR-01 … AIR-16

| ID | 2.8B status | Evidence / remaining |
| --- | --- | --- |
| AIR-01 | **IV** | `AgentRegistry` requires an owner; a tenant default line is never selected for a historical inbound (`ai-configuration-ownership` test 03) |
| AIR-02 | **PA** | `WhatsAppLineConfigResolver` and the line cache honour an owner constraint; the outbox passes the event owner. Direct outbox integration test still pending; 2.8C owns payload trust end-to-end |
| AIR-03 | PD | No memory service exists; design requirement recorded (never key memory by phone alone) |
| AIR-04 | PD | Depends on AID-01; 2.8C |
| AIR-05 | PD | Realtime stream payload ownership: 2.8C/2.8H |
| AIR-06 | PD | Provider retention/residency is external: 2.8F |
| AIR-07 | **IV** | `ai_runs_owner_consistent` trigger: conversation = citizen = line = agent = topic = prompt owner (verified by direct SQL) |
| AIR-08 | PD | Revocation during a tool call: 2.8C/2.8G |
| AIR-09 | PD | Aggregate cost: 2.8F |
| AIR-10 | PA | 1 MiB response cap and JSON-only external tools; injected content remains untrusted input |
| AIR-11 | PD | Anthropic SDK is still dynamically imported and undeclared; dependency audit 2.8F |
| AIR-12 | PD | Batch window key is still phone-only: 2.8C |
| AIR-13 | PD | No browser exists |
| AIR-14 | PD | No multicotizador adapter exists |
| AIR-15 | PD | Handover event ownership: 2.8D |
| AIR-16 | **PA** | Legacy admin can no longer modify a tenant line; tenant binding requires tenant permission and audit. Product consent policy remains open |

---

## 3. Blockers

| Blocker | 2.8B status | Reason |
| --- | --- | --- |
| RB-AI-TENANCY | PA | Configuration has an unambiguous owner; AI execution tenancy does not exist yet (2.8C) |
| RB-AI-CONTEXT | BL | No AI principal or durable execution identity |
| RB-BOT | BL | Private bot operations remain blocked; configuration ownership does not unblock them |
| RB-AI-QUOTA | BL | No AI budget, rate limit or concurrency |
| RB-AI-SECRETS | PA | DTOs and credential resolution contained; provider credentials global and line webhook secrets stored in metadata |
| RB-IDENTITY | BL | External production identities |
| RB-LEGACY | PA | Legacy AI runtime remains historical and outside tenant coordination; it is contained, not migrated |

No blocker is declared closed because an ownership column was added.

---

## 4. Executed verification

| Check | Result |
| --- | --- |
| `prisma validate` | Passed |
| `prisma generate` | Passed |
| Fresh migration on disposable PostgreSQL | All 89 migrations applied |
| Upgrade from migration 88 with legacy AI fixtures | Preserved, classified historical, no tenant, no catalogue |
| Backend typecheck | Passed |
| Backend test typecheck | Passed |
| Backend lint | 0 errors, 3 pre-existing warnings |
| Backend build | Passed |
| Backend unit/integration suite | 2060 passed, 3 skipped (207 suites passed, 2 skipped) |
| PostgreSQL suite | 736 passed, 1 skipped (61 suites) — see §7 |
| Focused AI/FSM suite | Passed as part of the unit suite |
| Frontend typecheck | Passed |
| Frontend tests | 674 passed (111 files) |
| Frontend build | Passed |
| Multiprocess 40/40 | Not re-executed in 2.8B (no coordination change) |
| Realtime ingress 13/13 | Not re-executed in 2.8B (no realtime transport change) |

Not executed is not counted as passed.

---

## 5. New tests

| File | Kind | Covers |
| --- | --- | --- |
| `unit/ai/ai-configuration-scope.test.ts` | Unit | Missing/forged/incompatible scope, permission split, owner filter last, historical/catalogue filters |
| `unit/ai/external-tool-security.test.ts` | Unit | SSRF literals, HTTPS, allowlist, credential catalogue, headers, redirect, non-JSON, size cap |
| `unit/communication-line-cache.test.ts` | Unit | Owner-keyed cache separation and alias invalidation |
| `postgres/ai-configuration-ownership.postgres.test.ts` | PostgreSQL + HTTP | Two tenants, dual user, Owner denial, revoked session, suspended tenant, cross-owner FK/trigger rejection, immutability, nullable bypass, contextual uniqueness, line binding, execution evidence, registry/defaults, DTO redaction |
| `postgres/admin-ai-containment.postgres.test.ts` | PostgreSQL + HTTP | Legacy admin historical-only, tenant line 404, DTO redaction, historical creation, unsafe tool rejection |
| `postgres/ai-configuration-upgrade.postgres.test.ts` | PostgreSQL | Fresh at 88 + legacy fixtures → upgrade to 89 preserves data and activates constraints |

---

## 6. SSRF guarantees and limits

Guaranteed in 2.8B:

- HTTPS only, no embedded URL credentials.
- Mandatory explicit host allowlist.
- Literal private/loopback/link-local/metadata hosts and IPv4-mapped forms rejected.
- No redirect following.
- JSON content type, 1 MiB response cap, 15 s timeout cap.
- Credentials only from a closed server-side catalogue; arbitrary env references impossible.
- Only non-secret transport headers are forwarded.

Not guaranteed (2.8F):

- DNS rebinding: the validated hostname can resolve to a different address at connection time.
- Effective peer address control (connect-time IP pinning).
- Per-tenant outbound egress policy.
- Full external-effect fencing/idempotency.

The implementation does **not** claim complete SSRF protection.

---

## 7. Final counts

- Backend unit/integration: **2060 passed, 3 skipped**.
- PostgreSQL: **736 passed, 1 skipped** (61 suites) after the final resolver/outbox changes.
- Frontend: **674 passed**.
- Baseline was 2029 backend, 699 PostgreSQL, 674 frontend. The increase is the new 2.8B coverage; no existing assertion was weakened.

---

## 8. Residual risks

1. `AiRun` has no execution principal, attempt token, step or tool-invocation authorization.
2. Tools still trust model-supplied resource identifiers; tenant AI is blocked, but the code would cross conversations inside the historical partition.
3. SSRF is partial: no DNS/connection target control.
4. `AiTool.config` JSON can still hold out-of-band secrets; the admin API does not accept it, but direct DB writes are not inspected.
5. `verifyToken`/`webhookSecret` remain in `communication_lines.metadata` plaintext and provider keys remain process-global.
6. Batch windows are keyed by phone.
7. Prompt-injection labelling is not a boundary.
8. No before/after audit snapshots.
9. No independent security review was performed in this phase.

---

## 9. Dependencies for Phase 2.8C

- AI execution principal and durable execution identity (`AiRun` or a new execution model).
- Per-call tool authorization bound to the execution context; remove model-controlled resource selectors.
- Tenant-aware prompt/topic/tool registry keyed by a verified execution context.
- AI capability and execution permissions, with negative tests.
- Prompt-injection trust boundaries and tool-result classification.
- Batch-window tenant keying.

## 10. Commercial authorization

Not authorized. No tenant was enabled, no AI capability was created, no AI execution was enabled, no private bot operation was unblocked, `TENANT_OUTBOUND_MESSAGING_ENABLED=false`, and Phase 2.8 is not closed.

## Phase 2.8C follow-up

The upgrade test now traverses 88 → 89 → 90 with synthetic historical execution evidence. Nested tool DTOs, URL paths, stored tool metadata and schema annotation sentinels are covered alongside AIR-02 and AIR-12. The historical execution boundary and outstanding private controls are recorded in [AI_EXECUTION_SECURITY_ACCEPTANCE.md](AI_EXECUTION_SECURITY_ACCEPTANCE.md).
