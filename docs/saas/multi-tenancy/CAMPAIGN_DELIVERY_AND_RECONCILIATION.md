# Campaign delivery and reconciliation (Phase 2.6G)

Status: **technically implemented and verified with fixtures and a fake
provider.** No tenant was enabled, no real campaign was sent, no WhatsApp
message was delivered, no Meta production account was queried and
`TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not
a commercial approval.

Related: [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md),
[CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md),
[DELIVERY_STATUS_AND_RECONCILIATION.md](DELIVERY_STATUS_AND_RECONCILIATION.md),
[OUTBOUND_MESSAGING_ISOLATION.md](OUTBOUND_MESSAGING_ISOLATION.md),
[REALTIME_ISOLATION.md](REALTIME_ISOLATION.md).

## 1. Invariant: correlation is persisted identity only

A campaign delivery update is applied only when every hop below matches:

```
authenticated webhook (HMAC + raw body)
  -> metadata.phone_number_id
  -> communication_lines row (owner tenant derived from the row)
  -> messages.external_message_id = wamid (inside that tenant scope)
  -> outbox_events (tenant_id, communication_line_id, wamid)
  -> outbox_events.campaign_recipient_id
  -> campaign_recipients (campaign_id, execution_id)
  -> campaigns.tenant_id AND campaign_executions.tenant_id + communication_line_id
```

`campaign_recipients.message_id` stores a **provider wamid**, not an internal
`messages.id` UUID. No foreign key to `messages.id` is created and no code
compares it to one. `Message.externalMessageId` is the internal correlation
column.

A phone number, a template name, a recipient name or an approximate timestamp is
never used to guess a campaign. A webhook whose wamid is unknown locally is not
associated arbitrarily.

## 2. Webhook authentication and routing

The receipt path is the Phase 2.4 messaging path, unchanged:

- HMAC is verified for every line in the batch against the raw body; a
  signature failure produces no write.
- The line is resolved from the persisted `whatsapp_phone_number_id`. Unknown or
  inactive lines have no effect; there is no default line and no historical
  fallback for private lines.
- The tenant is derived from the line row, never from the payload.
- A message is located by wamid **inside** that tenant partition, and its
  conversation must belong to the same line that received the receipt.
- `biz_opaque_callback_data` is never ownership evidence.

A mixed batch is processed entry by entry: an entry for an unknown line is left
unprocessed (durable retry) while other entries are applied.

## 3. Early or uncorrelated events

If the webhook arrives before the outbox intent/message wamid is persisted:

- the receipt is already durably stored in `webhook_event_logs` before the 200;
- `MessageRepository.upsertStatusInTransaction` returns no outcome;
- the log stays `processedOk=false` and `DeliveryStatusService.reconcile`
  retries it with bounded attempts;
- no campaign projection happens prematurely.

After 10 unsuccessful attempts the log is marked
`DELIVERY_RECONCILIATION_EXHAUSTED` and kept for inspection. It is never
silently dropped, and it is never assigned to a campaign by heuristics.
Retention follows the existing webhook log retention policy.

## 4. Transition matrix

The real enums are `CampaignMessageStatus` (`pending`, `sent`, `delivered`,
`read`, `failed`) and `CampaignDispatchState` (`queued`, `sending`, `accepted`,
`finished`, `uncertain`). No new state was added.

| Incoming | Allowed previous | Effect on `status` | Effect on `dispatchState` |
| --- | --- | --- | --- |
| `sent` | `pending`, `sent` | `sent` | `accepted` |
| `delivered` | `pending`, `sent`, `failed`, `delivered` | `delivered` | `accepted` |
| `read` | `pending`, `sent`, `delivered`, `failed`, `read` | `read` | `accepted` |
| `failed` | `pending`, `sent`, `failed` | `failed` | `finished` |

Rules:

- A duplicate or lower evidence is not applied.
- `read` is terminal-positive: a late `delivered`, `sent` or `failed` never
  degrades it.
- A late `failed` after `delivered` is ignored because `delivered` is not an
  allowed previous state for `failed`.
- `delivered` may repair an earlier `failed`, matching the historical campaign
  webhook semantics.
- Milestones (`sentAt`, `deliveredAt`, `readAt`, `failedAt`) are append-only:
  each write is conditional on the column still being `NULL`, so the first
  evidence always wins.
- `uncertain` is never resolved automatically. Evidence is recorded but
  `dispatchState` stays `uncertain` until an explicit reconciliation.

Provider acceptance is not delivery: `dispatchState=accepted` plus
`status=sent` only means the provider returned a wamid. `delivered` and `read`
are separate timeline evidence.

## 5. Idempotency

The stable identity of an update is `(wamid, provider status, provider
timestamp)` as evaluated by the existing message status timeline:

1. `message_statuses` is the monotonic source of truth (`STATUS_RANK`), guarded
   by a per-wamid advisory lock.
2. Campaign projection runs only inside the same transaction and only uses the
   already-decided outcome. It additionally serializes per recipient with
   `pg_advisory_xact_lock` and uses an optimistic `(id, status, dispatchState)`
   fence.
3. Duplicate webhooks create no new status row, change no milestone and emit no
   campaign realtime event.
4. Counters are never incremented; metrics are derived from persisted rows.

## 6. Transactional persistence

The message status, campaign recipient aggregate and the campaign realtime
outbox row are written in one PostgreSQL transaction:

- a failure rolls back all of them;
- no realtime event is published when the mutation fails (the realtime outbox
  row is part of the same transaction and publication happens post-commit);
- ownership (`tenantId`, campaign, execution, line) is never changed by a
  delivery update;
- a late webhook can never clear another attempt's `sendAttemptedAt` /
  `sendAttemptToken` fence nor trigger a resend.

## 7. Uncertain results

An uncertain result means there is not enough evidence to know whether the
provider accepted the send.

- No automatic resend, ever.
- No silent conversion to `pending`.
- The send-attempt fence is kept.
- The recipient stays `dispatchState=uncertain` and appears in
  `needs_review`.
- A later authenticated webhook for the **same persisted wamid** is recorded as
  evidence, but does not clear the uncertainty by itself.
- A webhook is never matched to an uncertain attempt by phone, text, template or
  timestamp proximity.
- The adapter exposes no "recover any uncertain request" API; no such
  capability is assumed.

Explicit administrative reconciliation is **not enabled** in 2.6G. The
documented procedure is: an operator with audited access inspects the persisted
intent, evidence and provider reference, then records a manual resolution. Until
that workflow exists with actor, reason, evidence and before/after state, the
record stays quarantined.

## 8. Recovery of revoked executions

A campaign has at most one execution. 2.6G did **not** implement automatic
reactivation. A restored capability or permission does not reopen a revoked
execution; the guard rejects a revoked execution. A future explicit recovery
would have to keep the original execution, record a new audited authorization,
preserve original intents and only recover recipients with no external attempt.
Full pause/resume is out of scope.

Temporary technical suspension (gate/capability off) is different from
commercial revocation: a parked intent resumes after revalidation; a revoked
execution does not.

## 9. Processing completion vs delivery

`CampaignAnalyticsService` exposes both explicitly:

- `processing.complete`: no outbox intent is `pending`/`sending`/`failed` and no
  recipient is `queued`/`sending`.
- `processing.deliveryComplete`: processing is complete, at least one recipient
  was accepted and every accepted recipient reached at least `delivered`.
- `processing.state`: `preparing`, `dispatching`, `awaiting_results`,
  `completed`, `needs_review` (uncertain present), `blocked` (execution
  revoked).

A campaign can finish dispatching while messages are still undelivered; the two
are never conflated. Blocked and excluded recipients remain counted in the
audience totals.

## 10. Migrations

No migration was added in 2.6G. Migration 82 already provides the durable
correlation (`outbox_events.campaign_recipient_id`, execution links, tenant and
line consistency triggers) and `message_statuses` provides the provider
timeline. No backfill ran and no pre-existing campaign was authorized.

## 11. Tests

- `backend/src/__tests__/postgres/campaign-delivery.postgres.test.ts` (20
  cases): monotonic projection, duplicates, late events, read consistency,
  cross-tenant and cross-line containment, early wamid recovery, no heuristic
  association, rollback, two concurrent workers, uncertain quarantine,
  acceptance-vs-delivery, analytics buckets/evidence/denominators/isolation,
  `DeliveryStatusService` integration (verified receipt, duplicate, foreign
  wamid, inactive line) and the transition matrix.
- `backend/src/__tests__/postgres/tenant-campaigns-http.postgres.test.ts`
  includes the HTTP execution matrix and results endpoint.

## 12. Risks

- Provider acceptance with a crash before checkpoint remains uncertain.
- A receipt whose wamid never becomes correlatable is exhausted and kept, not
  delivered to a campaign.
- Signed media URLs already issued remain valid until expiry.
- No independent security review exists for 2.6G.
- No administrative reconciliation workflow exists yet.

## 13. Dependencies

- Phase 2.6H/2.7: distributed rate limiting and complete invalidation are not
  provided here.
- A tested private template SSE remains blocked (see
  [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md)).
