# Workflow definition validation (Phase 2.8D.1C)

- **Status:** Implemented as a closed declarative validator.
- **Date:** 2026-12-13
- **Module:** `backend/src/services/workflows/workflow-graph.validator.ts`
- **Related:** [configuration ownership](WORKFLOW_CONFIGURATION_OWNERSHIP_AND_VERSIONING.md).

## 1. What is validated

A graph is `{ start, steps[] }`. Each step is `{ id, type, dependsOn?, config? }`.
Validation proves a shape; it never executes a step, resolves a handler or
evaluates an expression.

## 2. Closed step catalogue

`validate_input`, `transform_data`, `condition`, `ai_execution`, `domain_tool`,
`wait_for_event`, `finish`.

`external_tool` is recognized by the physical model and explicitly blocked. The
MVP allows at most one `ai_execution` step per workflow. Unknown types and
unknown config keys are rejected: there is no free-handler resolution.

## 3. Structural rules

- Unique step ids matching `^[a-z][a-z0-9_]{0,63}$`.
- Dependencies must exist, be unique and not be self-references.
- Condition branches must target existing steps and not themselves.
- `start` must exist, declare no dependencies and be a `validate_input` step.
- The graph must be acyclic (DFS colouring over dependency and branch edges).
- Every step must be reachable from `start`.
- Every sink must be `finish` or `wait_for_event`; at least one reachable
  `finish` is required; `finish` cannot have outgoing edges.
- Bounded: 50 steps, 20 dependencies per step, 100 edges, depth 25, 64 KiB
  serialized, 8 levels / 32 nodes per expression, 25 transform operations,
  512-character strings, 50 schema properties.

## 4. No arbitrary code

Expressions are a closed grammar (`eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `and`,
`or`, `not`, `exists`, `isEmpty`) over `{ path, literal }` operands. Transform
operations are `set`, `copy` and `default` only. There is no `eval`, `Function`,
dynamic import, shell, generated SQL or free-form expression language.

## 5. Schemas

A bounded JSON-schema subset: root `type: 'object'`, `properties`, optional
`required`, `additionalProperties: false` only. Properties are primitives with
optional `format`, `maxLength`, `enum` and `items`. Unknown schema keys are
rejected.

## 6. Prototype-safe documents

`__proto__`, `constructor` and `prototype` are rejected as schema property
names. Combined with closed key checks, a persisted JSON document cannot widen
an object prototype when a consumer merges it. A regression test parses a
hostile document and asserts no pollution occurs.

## 7. Secrets

Secret-bearing keys (`password`, `token`, `apiKey`, `authorization`, …) and
credential-looking values are rejected in step configuration. Credentials do
not belong in a workflow document.

## 8. References and digest

`ai_execution` collects `agentId`, `topicId`, `promptId`; `domain_tool` collects
`toolId`. The service validates each against tenant ownership (and, at
publication, live activity), rejecting external or unapproved tool handlers.
The digest is a canonical SHA-256 over graph, schemas and references, so key
order does not change it.

## 9. Compatibility

The declared input schema must be canonically equal to the entry
`validate_input` step schema. This is the only schema compatibility that can be
proven without executing a step; output compatibility across steps is not
proven and is deferred to the runtime.

## 10. Evidence

`workflow-graph.validator.test.ts` (33 tests): valid graph and references,
duplicate ids, missing/self/duplicate dependencies, indirect cycles, unknown
branches, invalid start, unreachable steps, missing finish, unknown and blocked
types, multiple AI steps, input compatibility, every limit, unknown operators
and code, transform operations, secrets, unsupported config keys, reserved
schema keys, prototype pollution, invalid schemas and digest determinism.
