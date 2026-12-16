# Quotation Workflow Integration

## Model

The commercial case is durable state. The workflow is the technical engine.
They are linked through `quotation_case_workflows`, never merged.

```
case ready -> workflow admitted -> read case -> wait for information
           -> authenticated resume -> validate -> update case -> request quotation
           -> durable quotation request -> fake adapter -> simulated result
```

## Bounded DAG

The synthetic reference graph reuses existing step types:

1. `validate_input` - bounded case and message input.
2. `transform_data` - builds the exact domain-tool input.
3. `domain_tool` - `readQuotationCase` (read).
4. `wait_for_event` - existing `WorkflowWait`.
5. `transform_data` - turns the resumed payload into a bounded update.
6. `domain_tool` - `updateQuotationCaseField` (mutation).
7. `finish`.

No `ai_execution` is required for the synthetic case. No `external_tool` is
enabled. Outputs carry references and small scalars, never binary documents or
unbounded text.

## Wait and resume

`WorkflowWait` remains the only wait mechanism. It preserves:

- the original principal (`initiated_by_user_id`);
- correlation key derived server-side, never from a phone or display name;
- exactly one consumed event per wait;
- the execution deadline and step retry budget;
- handover/conversational control;
- revocation and attempt fencing.

A manual resume and an authenticated inbound event only satisfy an existing
wait. Neither starts a workflow nor selects a tenant or principal. A phone
number or approximate text never resumes a wait.

## Human control

The effect runtime reads `attendanceMode`, `botEnabled`, `flowState`, handover
and conversation status from persisted rows inside the effect transaction. A
conversation under human attention blocks automated domain effects. Manual HTTP
case edits remain explicit human actions, but they cannot request automated
quotation while control is not `automated`.

## Long waits and the deadline

The engine's maximum deadline is not extended. If a wait outlives the
execution deadline, the execution terminates under its existing contract. The
commercial case keeps its status and confirmed data.

A later execution requires explicit admission and current authorization. The
old execution is never reopened and its deadline is never restarted.

A future authorized continuation policy could admit a **new** execution on the
same case when: the case is not terminal, authority is revalidated, the
idempotency scope is the case plus request hash, and the prior execution is
terminal. Phase 2.8E.5 does not implement an autonomous continuation scheduler.

## No autonomy

There is no trigger from a message, a document, a model output or a wait into a
new workflow or quotation. Every admission is an explicit authorized call.
