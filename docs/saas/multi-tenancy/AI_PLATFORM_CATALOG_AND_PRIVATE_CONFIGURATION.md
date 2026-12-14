# AI Platform Catalogue and Private Configuration (Phase 2.8B)

**Repository:** `Andejecruher/nexo-comercial` · branch `develop`
**Companions:** [AI_CONFIGURATION_DATA_OWNERSHIP.md](AI_CONFIGURATION_DATA_OWNERSHIP.md) · [AI_CONFIGURATION_SCOPES_AND_ADMINISTRATION.md](AI_CONFIGURATION_SCOPES_AND_ADMINISTRATION.md) · [ADR-005](ADR-005-ai-configuration-ownership.md)

---

## 1. What is actually reusable?

| Artifact | Reusable across tenants? | Where it lives | Owner |
| --- | --- | --- | --- |
| Internal tool **handler** (`createCitizen`, `sendMessage`, …) | Yes, by design | TypeScript `InternalToolRunner` + `INTERNAL_AI_TOOL_HANDLER_KEYS` | Platform code (catalogue) |
| `ai_tools` row (name, description, schema, timeout) | Not necessarily | Database | Tenant or historical |
| Agent, topic, prompt | No: private configuration | Database | Tenant or historical |
| Binding (`ai_agent_topics`, `ai_topic_tools`) | No: relational | Database | Derived |
| External HTTP tool (URL, headers, credential) | No: private and sensitive | Database | Tenant or historical |
| Provider credential (`NVIDIA_API_KEY`, …) | Process-global today | Environment | Platform (2.8F owns per-tenant credentials) |

The only real definition/configuration separation is the handler registry. There is no business need in the effective code for a database table of shared agent/topic/prompt templates, so **none was created**.

---

## 2. Platform catalogue

### 2.1 Code-level catalogue

`backend/src/ai/tools/internal-tool.catalog.ts`:

- `INTERNAL_AI_TOOL_HANDLER_KEYS` is the closed list of the 12 registered handlers.
- `isInternalAiToolHandlerKey` is used when creating/updating `AiTool.internalKey`; an arbitrary handler identifier is rejected with 400.
- `HISTORICAL_DOMAIN_TOOL_HANDLER_KEYS` marks `getMunicipalInfo`, `getWeeklyEvents` and `validateNeighborhood` as historical civic-domain semantics that are not automatically part of a commercial catalogue.

A handler being registered is **not** an execution authorization: the tool still needs an owner, a topic binding and (from 2.8C) a per-call authorization.

### 2.2 Database catalogue

`AiTool.owner_scope = 'platform_catalog'` exists and is constrained:

- only `kind='internal'`;
- no `external_url`, `external_headers`, `external_auth_env_key`, `external_method`;
- empty `allowlist_domains`;
- unique `name` per catalogue.

No row is created by migration 89, the seed or any HTTP route in 2.8B. A test can create one directly in SQL to prove the contract:

- tenant topic + catalogue tool → allowed;
- historical topic + catalogue tool → rejected (`Platform catalogue tool cannot be bound to a non-tenant topic`);
- catalogue tool with an external URL → rejected by CHECK;
- platform catalogue tool in a historical run → rejected by the tool-call trigger.

The catalogue grants no execution. It also cannot be modified through `/admin/ai` (historical scope) or `/tenant/ai` (tenant scope).

---

## 3. Private configuration

| Resource | Owner | Key | Isolation |
| --- | --- | --- | --- |
| `AiAgent` | tenant or historical | `(tenant_id, slug)` / historical `slug` | Registry owner filter + line trigger |
| `AiTopic` | tenant or historical | `(tenant_id, slug)` / historical `slug` | Agent-topic trigger |
| `AiPrompt` | tenant or historical | `(topic_id, version)` | Prompt-topic trigger |
| `AiTool` | tenant or historical (or catalogue) | `(tenant_id, name)` / historical / catalogue `name` | Topic-tool trigger |
| `AiAgentTopic` | derived | `(agent_id, topic_id)` | All three parents must share owner |
| `AiTopicTool` | derived | `(topic_id, tool_id)` | Topic owner = tool owner, or tenant topic + catalogue tool |
| `CommunicationLine` | existing tenant (nullable historical) | existing | Agent owner must equal line owner |
| `AiRun` | derived from conversation | existing | Conversation = citizen = line; agent/topic/prompt owner |
| `AiToolCall` | derived from run | existing | Tool owner = run agent owner, or catalogue tool on tenant run |

### 3.1 External tools and credentials

- `externalAuthEnvKey` is a **logical reference** resolved only through the closed `EXTERNAL_TOOL_CREDENTIAL_CATALOG` (empty by default). It is never `process.env[reference]`.
- Stored headers are limited to non-secret transport headers (`accept`, `content-type`, `user-agent`); credential-bearing headers are rejected.
- An external tool requires HTTPS, an explicit host allowlist and a JSON response.
- Redirects are not followed, the response is capped at 1 MiB and the timeout is capped at 15 s.
- A tenant can own an external tool row, but no external tool can resolve a credential until an operator registers one. Execution remains blocked in 2.8B.

### 3.2 Line binding

- Tenant line → agent of the same tenant only.
- Historical line → historical agent only.
- The reference is validated by trigger on `agent_id`, `ai_agent_id` and line owner; it is never inferred from phone, external identifier or actor.

---

## 4. Historical partition

- Existing rows are classified `platform_historical` with `tenant_id NULL`.
- They are not copied into the catalogue and not assigned to a tenant.
- The historical runtime and historical admin keep working against them.
- A future tenant onboarding must **explicitly copy/create** its own configuration; leaving `tenant_id` empty will never make a row shared.

---

## 5. What a future catalogue would require

If a real sharing need appears (for example, a curated internal tool definition), it needs:

1. an explicit catalogue administration authority (not `ai.*` alone, not `platform:admin` as a universal commercial authority);
2. an explicit tenant opt-in/binding, never an implicit fallback;
3. no private prompt, credential or conversational context in the catalogue;
4. a copy/override operation distinct from ownership transfer;
5. negative tests proving that catalogue membership grants no execution.

None of this is implemented in 2.8B because the effective code does not require it.
