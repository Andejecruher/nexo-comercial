# ADR-005: AI configuration ownership and platform catalogue boundary

**Status:** Accepted (Phase 2.8B)
**Date:** 2026-12-12
**Supersedes:** none

## Context

AI configuration (agents, topics, prompts, tools and their bindings) had no owner. Agents could serve lines of different companies, prompts and tools were global, and a global platform permission could modify every tenant line. `AiRun`/`AiToolCall` evidence could reference rows of different owners.

The AI audit (Phase 2.8A) confirmed AID-02 (no ownership), AID-03 (legacy admin reaches tenant lines) and AID-16 (secret exposure in DTOs), and registered AIR-07 (execution evidence can mix owners).

## Decision

1. Every AI configuration row is either **tenant-owned** (`owner_scope='tenant'`, `tenant_id NOT NULL`) or **platform historical** (`owner_scope='platform_historical'`, `tenant_id NULL`). Existing rows are classified historical; none is assigned to a tenant and none is promoted to a catalogue.
2. The **platform catalogue** is the closed, code-level registry of internal tool handlers. No database catalogue is populated in 2.8B. A `platform_catalog` value exists for `AiTool` only, is restricted to internal tools with no external transport or credential, and grants no execution authority.
3. Relational children (`ai_agent_topics`, `ai_topic_tools`, `ai_runs`, `ai_tool_calls`) derive ownership from their parents. PostgreSQL triggers compare a normalized owner key; MATCH SIMPLE nullability is not a guarantee.
4. Ownership columns are immutable. A tenant configuration cannot be reassigned to another tenant by PATCH, mass assignment, SQL, or parent change.
5. `CommunicationLine` can only bind an agent of its own owner. A tenant line cannot bind a historical agent and a historical line cannot bind a tenant agent.
6. Platform historical administration stays on `/api/v1/admin/ai` but is restricted to the historical partition and cannot read or mutate tenant lines. Tenant configuration lives on `/api/v1/tenant/ai` under `TenantContext` and `tenant.ai.configuration.read|manage`.
7. AI execution on private resources remains blocked. No AI capability is created; configuration permission is not execution permission.

## Consequences

- Existing global configuration keeps working for the historical runtime.
- Tenant AI configuration can be administered without enabling AI execution.
- Every new cross-owner reference is rejected by PostgreSQL, not only by TypeScript.
- A future shared definition requires an explicit catalogue row and an explicit copy/override; it is not obtained by leaving `tenant_id` empty.
- `AiRun` still lacks an execution principal and attempt identity; Phase 2.8C must add them rather than treating the ownership triggers as a runtime authorization model.
