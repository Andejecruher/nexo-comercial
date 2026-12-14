# Workflow Domain Events and Recovery (Phase 2.8D.3E/F)

Status: partial. RB-WF-EVENTS is **not** fully closed: waits, triggers and
event resume remain Phase 2.8D.4.

## 1. The divergence found in 2.8D.0

During AI execution `TenantDomainAdapter` built `TicketService` without a
`RealtimeNotifier`. The HTTP path emitted ticket events (created, assigned,
updated, closed) inside its transaction, while the AI tool path mutated the
ticket and emitted nothing. The same effect therefore produced different
business evidence depending on the entry point.

## 2. What was corrected

- `TenantDomainAdapter` accepts an optional `RealtimeNotifier` and passes it to
  `TicketService`.
- `AiExecutionAuthorization` accepts the application notifier; the tenant AI
  router forwards it. The AI path can now write the same ticket events in the
  same transaction as the tool effect and its `AiToolCall` receipt.
- The workflow `domain_tool` runtime constructs a transactional notifier when
  domain events are enabled, so ticket events commit with the effect receipt.
- No event is invented when no notifier exists (tests/legacy); behavior matches
  the HTTP path instead of diverging silently.

## 3. Event inventory

| Event source | Written when | Transaction |
| --- | --- | --- |
| Ticket created/assigned/updated/closed | `TicketService` with notifier | same as the domain effect |
| Conversation updated | realtime builder in the HTTP/notifier path | same |
| `RealtimeOutboxEvent` | notifier relay writes the outbox row | same; relay publishes later |
| `Outbox` (WhatsApp send) | only when a message is sent | not applicable here; no send occurs |

Events are never published externally inside the transaction. The outbox relay
owns publication.

## 4. Direct tagging is not a shortcut around business rules

`tagCitizen` uses the tenant CRM scope and the same tag/citizen-tag tables as
the HTTP service. It does not bypass a ticket transition. Operations that
depend on ticket state go through `TicketService`, not a raw update.

## 5. Recovery

- A confirmed receipt proves the effect committed; its events committed with
  it. There is no second event to write on adoption.
- A crash after the effect but before the workflow checkpoint leaves the
  receipt and the events; the next claim adopts the receipt.
- An `uncertain` effect preserves the receipt and blocks dependents; no event
  is fabricated for an unverified outcome.

## 6. What remains blocked

- `wait_for_event`, event triggers, resume and `WorkflowWait`.
- Autonomous triggers, bots, private sends and external tools.
- A complete event taxonomy for every future effectful tool.

## 7. Evidence

- `workflow-ai-domain-effects.postgres.test.ts` (effect + receipt).
- Existing ticket/realtime suites remain the reference for the HTTP event path;
  a dedicated assertion that a `domain_tool` writes a ticket outbox event is
  still pending because the current fixture exercises a tag mutation.

<!-- phase-2.8d.3.1 -->
## Phase 2.8D.3.1 update

- The AI worker now renews its lease with a fenced PostgreSQL update at one
  third of the lease. The heartbeat never extends the deadline, never resets
  budgets and never restores revoked authority; failure aborts local work.
- Real independent Node processes verify exclusive AI claim, crash after claim,
  prolonged calls, killed workers, late writers, cancellation, revocation and
  deadline behavior.
- Independent processes also verify domain-effect recovery: no duplicate
  mutation after a crash between the confirmed receipt and the workflow
  checkpoint, and a late writer is fenced.
- Ticket domain events are written in the same transaction as the domain effect
  and the receipt through the transactional notifier; the outbox relay
  publishes after commit.
- Fairness across work classes is still **not measured**. The invalidation
  latency under full load was reproduced and classified as environment/load
  contention, not a data-integrity defect; authoritative checks still deny
  revoked operations.
- All gates remain off. No tenant, bot, workflow or external tool was enabled.
- Detail: `WORKFLOW_PHASE_2.8D.3.1_STABILITY_AND_ACCEPTANCE.md`,
  `AI_WORKER_LEASE_HEARTBEAT_AND_FENCING.md`,
  `WORKFLOW_DISTRIBUTED_EFFECT_RECOVERY_VERIFICATION.md`.
