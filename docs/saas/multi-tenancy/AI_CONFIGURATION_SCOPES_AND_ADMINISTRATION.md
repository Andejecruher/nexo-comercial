# AI Configuration Scopes and Administration (Phase 2.8B)

**Repository:** `Andejecruher/nexo-comercial` · branch `develop`
**Companions:** [AI_CONFIGURATION_DATA_OWNERSHIP.md](AI_CONFIGURATION_DATA_OWNERSHIP.md) · [AI_PLATFORM_CATALOG_AND_PRIVATE_CONFIGURATION.md](AI_PLATFORM_CATALOG_AND_PRIVATE_CONFIGURATION.md) · [AI_CONFIGURATION_SECURITY_ACCEPTANCE.md](AI_CONFIGURATION_SECURITY_ACCEPTANCE.md)

---

## 1. Scope contract

`AiConfigurationRepositoryScope` (`backend/src/repositories/ai-configuration-scope.ts`) is mandatory for every configuration read and write. It is a branded union: only the factories in the module can create a valid value, so a JSON body or plain object cannot impersonate it.

| Variant | Factory | Who can obtain it | Owner filter |
| --- | --- | --- | --- |
| `tenant` | `tenantAiConfigurationScope(context, access)` | Authorized `TenantContext` (active membership and tenant) with `tenant.ai.configuration.read` (read) or `.manage` (write) | `ownerScope='tenant'`, `tenantId=context.tenantId` |
| `platform-historical` | `platformHistoricalAiConfigurationScope(operation, access)` | Legacy platform admin route / historical worker; operation is mandatory | `ownerScope='platform_historical'`, `tenantId=null` |
| `platform-catalog` | `platformCatalogAiConfigurationScope(operation, access)` | Explicit catalogue surface (none creates rows in 2.8B) | `ownerScope='platform_catalog'`, `tenantId=null` |

Rules enforced at runtime:

- No default and no fallback: `assertAiConfigurationScope` rejects `undefined`, `null` and unbranded objects (`AI_CONFIGURATION_SCOPE_REQUIRED`).
- Tenant scope revalidates `kind`, `membershipStatus`, `tenantStatus`, tenant UUID and permission on every call.
- `manage` implies `read`; `read` never implies `write`.
- The owner filter is merged **last** (`withAiConfigurationOwner`), so a caller filter can never override it.
- A scope authorizes configuration only. It cannot run an agent or a tool.

---

## 2. Permissions

| Permission | Module | Purpose | Grants |
| --- | --- | --- | --- |
| `tenant.ai.configuration.read` | tenant | Read agents, topics, prompts, tools, bindings and line AI binding | Catalogue row only. Never auto-granted. |
| `tenant.ai.configuration.manage` | tenant | Create/edit/deactivate the same resources | Catalogue row only. Never auto-granted. |

- Both are in `TENANT_ASSIGNABLE_PERMISSION_SLUGS` and are inserted by migration 89.
- **No AI capability was added.** Configuration has no operational effect; execution capability remains a 2.8C decision.
- The Owner role receives no AI permission from `ensureTenantOwnerAccess`.
- Platform `ai.view` / `ai.create` stay global permissions for the historical surface; they grant nothing inside `/tenant/ai`.

---

## 3. HTTP surfaces

### 3.1 Legacy platform administration — `/api/v1/admin/ai`

Middleware: `authMiddleware` + `requirePermissions(['ai.view','ai.create'], 'all')`.
Controller scope factory: `historicalAiConfigurationScope`.
Every query is restricted to the historical partition; tenant lines and tenant configuration return 404.

| Method | Path | Effect |
| --- | --- | --- |
| GET | `/agents`, `/agents/:id`, `/agents/:id/detail` | Historical agents only |
| POST | `/agents` | Creates `platform_historical` explicitly |
| PUT | `/agents/:id/topics` | Replaces bindings of a historical agent |
| PATCH/DELETE | `/agents/:id` | Update / soft delete |
| GET/POST | `/tools`, `/tools/:id` | Historical tools |
| PATCH/DELETE | `/tools/:id` | Update / soft delete |
| GET/POST | `/topics`, `/topics/:id` | Historical topics |
| PATCH/DELETE | `/topics/:id` | Update / soft delete |
| POST | `/topics/:id/tools` | Replace tool links |
| GET/POST | `/prompts`, `/prompts/:id` | Historical prompts |
| PATCH/DELETE | `/prompts/:id` | Update / soft delete |
| POST | `/prompts/:id/activate` | Activate version |
| GET/POST | `/lines`, `/lines/:id` | Historical lines only |
| PATCH | `/lines/:id` | Historical line only |

### 3.2 Tenant administration — `/api/v1/tenant/ai`

Flow: `JWT → active session → TenantContext (X-Tenant-ID) → tenant.ai.configuration.read|manage → scope → repository → PostgreSQL ownership`.

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/agents`, `/agents/:id`, `/agents/:id/detail` | read |
| POST | `/agents` | manage |
| PUT | `/agents/:id/topics` | manage |
| PATCH/DELETE | `/agents/:id` | manage |
| GET | `/tools`, `/tools/:id` | read |
| POST | `/tools` | manage |
| PATCH/DELETE | `/tools/:id` | manage |
| GET | `/topics`, `/topics/:id` | read |
| POST | `/topics` | manage |
| PATCH/DELETE | `/topics/:id` | manage |
| POST | `/topics/:id/tools` | manage |
| GET | `/prompts`, `/prompts/:id` | read |
| POST | `/prompts` | manage |
| PATCH/DELETE | `/prompts/:id` | manage |
| POST | `/prompts/:id/activate` | manage |
| GET | `/lines`, `/lines/:id` | read |
| PATCH | `/lines/:id` | manage (AI binding only: `aiEnabled`, `agentId`) |

Not implemented on purpose: line creation/credential management, agent execution, tool execution, bot activation, handover, workflow.

`GET /api/v1/ai-agents` (inbox filter) remains a historical read: it returns only `platform_historical` agents and historical lines. A tenant-aware inbox filter needs its own contextualized route.

---

## 4. HTTP verification matrix

Executed in `backend/src/__tests__/postgres/ai-configuration-ownership.postgres.test.ts` and `admin-ai-containment.postgres.test.ts` against a disposable PostgreSQL with the real Express middleware chain.

| Scenario | Result |
| --- | --- |
| Missing bearer token | 401 |
| Missing `X-Tenant-ID` | 400 |
| Revoked refresh session | 401 |
| Suspended membership | 403 |
| Suspended tenant | 403 |
| Owner without AI permission | 403 |
| Read permission attempts a mutation | 403 |
| Tenant A lists/reads Tenant B agent | 404 |
| Tenant A patches Tenant B agent | 404 |
| Dual user switches tenant | Isolated per request |
| Mass assignment of `tenantId`/`ownerScope` | Ignored; row stays Tenant A |
| Line DTO | No token, app secret, verify token or webhook secret |
| Tool DTO | No header or credential values; host redacted |
| Legacy admin reads tenant agent/tool/line | 404 / excluded from list |
| Legacy admin patches tenant line | 404 |
| Legacy admin creates agent | `platform_historical`, no tenant |
| Arbitrary credential reference / empty allowlist / unknown handler / secret header | 400 |
| Private line/agent/tool creation or execution on tenant surface | 404 |

---

## 5. DTO contract

| Resource | Returned | Never returned |
| --- | --- | --- |
| Line | id, tenantId, channel, externalIdentifier, phone, provider, displayName, flags, agent ids, sanitized metadata, `credentials.{accessTokenConfigured,appSecretConfigured}`, `webhook.{verifyTokenConfigured,webhookSecretConfigured}`, WABA/app/phone ids, timestamps | `whatsappAccessToken`, `whatsappAppSecret`, `verifyToken`, `webhookSecret`, any ciphertext |
| Tool | id, name, description, kind, type, internalKey, redacted host, method, `externalHeaders.{configured,names}`, `externalAuth.configured`, timeout, allowlist, schemas, flags, owner, timestamps | header values, credential reference value, full URL query/userinfo |
| Agent/Topic/Prompt | Configuration fields of the own scope | Other tenant rows |

A credential is reported as metadata (`configured: true`), never as a value or a partial value.

---

## 6. Audit

`auditAiConfiguration` records after a successful mutation:

- actor (`req.user.id`),
- tenant (from `TenantContext`, or `null` for historical),
- operation (`agent.create`, `tool.update`, `topic.tools.replace`, `prompt.activate`, `line.ai-binding.update`, …),
- resource id (route parameter),
- HTTP method and path,
- correlation id header when present.

It deliberately does **not** record request/response bodies, prompts, credential values or header values. Before/after field snapshots are not implemented.

---

## 7. Containment summary

| Surface | State |
| --- | --- |
| Legacy `/admin/ai` | Contained to the historical partition; no tenant line access; DTOs redacted |
| `/ai-agents` | Contained to historical agents and lines |
| `/tenant/ai` | Configuration only, tenant-scoped, no execution |
| AI runtime | Historical partition only; tenant inbound still blocked |
| Bot operations | Private `activate_bot`/`deactivate_bot` remain blocked |
| External tools | Closed credential catalogue (empty), mandatory allowlist, HTTPS, no redirects, bounded response |
