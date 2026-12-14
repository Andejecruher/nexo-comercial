# Tool authorization boundary — Phase 2.8C

`ToolRunner.execute` submits proposals to `AiExecutionAuthorization.invoke`. The advertised tool list supplies model context; it cannot authorize a call. The worker validates the scope and locks the live run, reconstructs its resources and policy, resolves an exact active binding, validates parameters, and dispatches a transaction-bound local adapter. Unknown, ambiguous and unsupported calls fail closed.

`ToolRegistry.getExecutionBindings` reads the historical topic and tool owners from canonical columns. The tool name is interpreted only inside the verified topic; collisions are denied. `INTERNAL_AI_TOOL_HANDLER_KEYS` remains the platform handler catalogue. The `platform_catalog` → tenant binding rules from ADR-005 remain configuration-only.

Phase 2.8C.1 adds the tenant partition. A `human_initiated` run resolves bindings with
`ownerScope='tenant'` for its tenant; the platform partitions are excluded by the query, and the
physical trigger rejects storing a platform tool on a tenant topic. Admission and every invocation
jointly evaluate the fourteen conditions in
[delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md) §3:
active tenant, tenant-owned active agent, live human delegation, valid running execution, exact
binding, valid schema, bound resources, per-operation permission, `ai_execution` capability,
domain state, live lease/attempt token, absolute deadline and the default-off global gate.

## Parameters and untrusted model data

`safeToolInputSchema` accepts a bounded JSON Schema subset: closed objects, required properties, arrays, scalar types, enums, UUIDs, and size/range constraints. Unknown keywords, unsupported types and authority-shaped fields are denied. The actual handler policy further limits fields; an administrator cannot widen it by editing a schema. Malformed provider tool JSON remains invalid. No tool-call arguments are copied to run logs or audit evidence.

Administrative prompt content stays in the system message. User/history and extracted attachment content retain their original roles and untrusted labelling. Tool output is encoded as `untrustedToolResult` in the tool role. A result cannot instruct the runner to change scope, and cannot choose FSM transitions. Profile updates return a minimal receipt rather than the CRM row.

The historical tool runtime does not pass external endpoints, headers, credential references, or the legacy `AiTool.config` bag to the model. HTTP configuration redacts nested tool DTOs and external URL paths and omits header names/values and schema annotations. Provider failure output does not log its raw body, headers or credential prefix. Arbitrary free-form administrative prompt/description text still requires safe authoring; this is not a general data-loss prevention system.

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
