# AI Configuration Data Ownership (Phase 2.8B)

**Repository:** `Andejecruher/nexo-comercial` · branch `develop`
**Scope:** ownership of the AI configuration graph. No AI execution was enabled, no tenant was enabled, no real provider was called, `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

Companion documents:

- [AI_CONFIGURATION_SCOPES_AND_ADMINISTRATION.md](AI_CONFIGURATION_SCOPES_AND_ADMINISTRATION.md)
- [AI_PLATFORM_CATALOG_AND_PRIVATE_CONFIGURATION.md](AI_PLATFORM_CATALOG_AND_PRIVATE_CONFIGURATION.md)
- [AI_CONFIGURATION_SECURITY_ACCEPTANCE.md](AI_CONFIGURATION_SECURITY_ACCEPTANCE.md)
- [AI_DOMAIN_AUDIT.md](AI_DOMAIN_AUDIT.md) (Phase 2.8A findings AID-01…AID-16, AIR-01…AIR-16)

---

## 1. Decision

Three strategies were evaluated:

| Strategy | Description | Verdict |
| --- | --- | --- |
| 1. Every AI resource is tenant-owned | Add `tenantId` to every AI table, including tools and execution evidence | Rejected as-is: it would turn the pre-existing global configuration into an assigned owner and it mixes execution evidence (2.8C) with configuration |
| 2. One global shared catalogue | Keep all configuration global | Rejected: it is the current defect (AID-02) |
| 3. Read-only platform catalogue + tenant-owned instances/configuration | Separate a reusable definition from private configuration | **Chosen where a real separation exists** |

The effective code shows exactly one real separation:

- **Reusable definition:** the internal tool handlers registered in `InternalToolRunner` (`backend/src/ai/tools/internal-tool.catalog.ts`). They are TypeScript code shared by every process.
- **Private configuration:** the `ai_tools` row (name, description, schema, timeout, URL, headers, credential reference) and every agent/topic/prompt row.

Therefore:

- No new database catalogue table is created. The platform catalogue is the **code-level handler registry**, closed and explicit.
- `AiTool` still has an ownership column because a tool row can be tenant configuration or a future explicit platform definition. The `platform_catalog` scope exists in the enum, is constrained (internal tool only, no external URL/headers/credential), and is **not populated** by this phase.
- Legacy rows are classified `platform_historical`. They are **not** converted into platform catalogue.

Recorded as ADR-005: [ADR-005-ai-configuration-ownership.md](ADR-005-ai-configuration-ownership.md).

---

## 2. Classification

| Class | Effective representation | Examples |
| --- | --- | --- |
| **PLATFORM_CATALOG** | Code registry `INTERNAL_AI_TOOL_HANDLER_KEYS`; optional `AiTool.owner_scope = 'platform_catalog'` row (unpopulated in 2.8B) | `createCitizen` handler, `sendMessage` handler |
| **PLATFORM_HISTORICAL** | `owner_scope = 'platform_historical'`, `tenant_id NULL` | Every AI row created before 2.8B: seed demo agent, 12 seeded tools, historical lines |
| **TENANT_SCOPED** | `owner_scope = 'tenant'`, `tenant_id NOT NULL` | Tenant agent, topic, prompt, tool |
| **TENANT_RELATIONAL** | No owner column; derived from parents and enforced by trigger | `ai_agent_topics`, `ai_topic_tools`, `ai_runs`, `ai_tool_calls` |

Absence of `tenant_id` is **never** interpreted as a shared resource. It means the historical partition unless `owner_scope` says otherwise.

---

## 3. Model inventory

| Model | Owner columns | Uniqueness | Derived integrity |
| --- | --- | --- | --- |
| `AiAgent` | `owner_scope`, `tenant_id` | `(tenant_id, slug)` + partial historical `slug` | line binding trigger |
| `AiTopic` | `owner_scope`, `tenant_id` | `(tenant_id, slug)` + partial historical `slug` | system prompt trigger |
| `AiPrompt` | `owner_scope`, `tenant_id` | existing `(topic_id, version)` | topic parent trigger |
| `AiTool` | `owner_scope`, `tenant_id` | `(tenant_id, name)` + partial historical + partial catalogue `name` | internal/catalogue shape CHECK |
| `AiAgentTopic` | derived | existing `(agent_id, topic_id)` | agent = topic = prompt owner; prompt topic match; parents immutable |
| `AiTopicTool` | derived | existing `(topic_id, tool_id)` | topic owner = tool owner, or tenant topic + catalogue tool; parents immutable |
| `AiRun` | derived | existing indexes | conversation = citizen = line owner; agent/topic/prompt owner (AIR-07) |
| `AiToolCall` | derived | existing indexes | tool owner = run agent owner, or catalogue tool on a tenant run |
| `CommunicationLine` | existing `tenantId` (nullable historical) | existing | bound agent owner = line owner |

No `tenantId` was added to `AiRun` or `AiToolCall`: a column alone would not create a tenant-aware execution identity. That identity (principal, attempt, step, invocation, budget) belongs to Phase 2.8C.

---

## 4. Physical guarantees (migration `00000000000089_ai_configuration_ownership`)

| Guarantee | Mechanism |
| --- | --- |
| Owner coherence | `CHECK ((owner_scope = 'tenant') = (tenant_id IS NOT NULL))` on the four owned tables |
| No catalogue for agents/topics/prompts | `CHECK (owner_scope <> 'platform_catalog')` |
| Catalogue is inert | `CHECK` requires `kind='internal'`, no external URL/headers/credential/method, empty allowlist |
| Internal tool has no transport | `CHECK` (NOT VALID for legacy rows) |
| External tool requires allowlist and URL | `CHECK` (NOT VALID for legacy rows) |
| Owner immutable | `enforce_ai_config_owner_immutable()` trigger on the four tables |
| Parent-child owner agreement | `enforce_ai_prompt_owner_consistent`, `enforce_ai_topic_owner_consistent`, `enforce_ai_agent_topic_owner_consistent`, `enforce_ai_topic_tool_owner_consistent` |
| Binding parents immutable | `enforce_ai_binding_parents_immutable` |
| Line binding | `enforce_communication_line_agent_owner` |
| Execution evidence | `enforce_ai_run_owner_consistent`, `enforce_ai_tool_call_owner_consistent` |
| Contextual uniqueness | partial unique indexes per partition |
| Tenant-leading indexes | `(tenant_id, is_active)` / `(tenant_id, kind, is_active)` |

MATCH SIMPLE nullability is not used as the guarantee: the triggers compare a normalized owner key (`ai_config_owner_key`) so a `NULL` parent can never silently disable the check.

---

## 5. Historical diagnosis (read-only)

No backfill was executed. This query classifies rows without changing them:

```sql
SELECT 'ai_agents' AS table_name, id, owner_scope, tenant_id FROM ai_agents
UNION ALL SELECT 'ai_topics', id, owner_scope, tenant_id FROM ai_topics
UNION ALL SELECT 'ai_prompts', id, owner_scope, tenant_id FROM ai_prompts
UNION ALL SELECT 'ai_tools', id, owner_scope, tenant_id FROM ai_tools;
```

Classification of a result:

| Evidence | Class |
| --- | --- |
| `platform_historical`, no tenant, consumed by a historical line | Historical legitimate |
| `platform_historical` but referenced by a tenant line | Requires investigation: the line binding trigger rejects new ones; existing rows are ambiguous |
| `tenant` and referenced by a line of another tenant | Inconsistent reference (must be rejected by the trigger) |
| Same agent referenced by lines of two tenants | Shared across tenants: requires a product decision, not automatic assignment |
| Tool external with owner ambiguous | Unresolved: keep execution blocked |
| Binding with mixed owners | Cross binding: must be repaired by an operator with evidence |

An apparent single association is not proof of ownership. No owner is inferred from a phone, external identifier, name or actor.

---

## 6. What remains for 2.8C

- AI execution principal and durable execution identity on `AiRun`.
- Per-call tool authorization and binding of model arguments to the execution context (AID-01).
- Execution capability and private runtime; none is enabled here.
- Tenant-aware prompt/tool registries keyed by a verified execution context.

No tenant AI turn, tool or bot operation is enabled by this phase.
