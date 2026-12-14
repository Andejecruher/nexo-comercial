# AI execution identity and principals — Phase 2.8C

The historical WhatsApp bot can open an internal execution only from a persisted inbound message on its own conversation and receiving line. Tenant AI remains commercially blocked. Migration `00000000000090_ai_execution_identity_and_tool_authorization` extends `AiRun` and `AiToolCall` in place.

## Principal and provenance

| Principal | Producer and authority | Runtime |
| --- | --- | --- |
| `historical_compat` | Historical inbound orchestration; persisted inbound message, conversation, line, agent, and the narrow `historical-inbound:v1` policy | Admitted on coherent rows only |
| `human_initiated` | Authenticated tenant actor plus tenant-owned conversation and configuration; requires `tenant.ai.execution`, `ai_execution`, active tenant and membership, and the default-off global gate at admission and every step | Admitted since Phase 2.8C.1; no production HTTP producer and no enablement |
| `inbound_provider` | Future persisted verified provider event plus explicit agent/trigger policy | Blocked; successful webhook authentication grants no tool authority |
| `automation` | Future persisted policy with an authorized trigger and resource predicates | Blocked |
| `platform_maintenance` | Future explicit maintenance operation with bounded authority | Blocked |

The configuring actor is captured by configuration audit. The historical principal is not a user. The human-initiated principal records only the initiating actor in `ai_runs.actor_user_id`; its authority is the actor's live permissions intersected with the domain operation, never the configuration permission and never a persisted grant. Its owner partition is enforced by the source, conversation and configuration predicates plus migration 91's tenant-aware binding trigger. An infrastructure worker processing the run has no additional authority. `AiExecutionScope` is process-local and minted after admission; it is revalidated against PostgreSQL. A transport may still use `DurableJobContext` for inbox identity. It cannot serialize or recreate a tool execution scope.

## Identity and effective configuration

- `AiRun.id` identifies the execution; `source_message_id` is a unique replay key, independent of provider request IDs. A replay returns the existing run ID without reissuing the model request.
- `configuration_digest` binds the resolved agent/model settings, topic, prompt ID and version/content hash, exact active tool bindings, and policy. Changes cause rejection on the next boundary; there is no configuration replacement mid-run. Arbitrary tool `config`, credentials and raw agent metadata are excluded. New run rows leave legacy prompt and input evidence fields empty.
- The absolute deadline and lease use the PostgreSQL clock. An attempt token is minted at admission. Neither principal adopts an abandoned model continuation; replay after expiry marks it failed. This avoids restarting budgets or reissuing a model response with a different sequence of proposals. Phase 2.8C.1 adds `AiRunRecovery`, which contains expired runs, preserves completed effects and budgets, fences stale attempts and quarantines ambiguous evidence.
- Migration 90 keeps legacy evidence unclassified. It does not reconstruct historic principals, mutate historical migrations, or assign tenants.

See [tool authorization](AI_TOOL_AUTHORIZATION_BOUNDARY.md) and [lifecycle](AI_TOOL_INVOCATION_LIFECYCLE.md).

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
