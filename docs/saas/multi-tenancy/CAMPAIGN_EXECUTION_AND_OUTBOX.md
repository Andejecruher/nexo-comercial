# Campaign execution and Outbox (Phase 2.6F)

Status: **implemented and verified technically with fixtures and a fake provider.**
No tenant was enabled, no real campaign was executed, no WhatsApp message was
sent, no Meta production account was queried, no bucket or ACL changed and
`TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration.

This is not a commercial approval. Delivery, results, analytics and realtime
adaptation belong to Phase 2.6G.

Related: [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md),
[OUTBOUND_MESSAGING_ISOLATION.md](OUTBOUND_MESSAGING_ISOLATION.md),
[WORKERS_AND_EVENTS.md](WORKERS_AND_EVENTS.md),
[CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md),
[DELIVERY_STATUS_AND_RECONCILIATION.md](DELIVERY_STATUS_AND_RECONCILIATION.md),
[MEDIA_ISOLATION.md](MEDIA_ISOLATION.md).

## 1. Execution contract

Creating a campaign persists it `queued` and authorizes nothing. Execution is a
separate, explicit operation:

```
POST /api/v1/tenant/campaigns/:campaignId/execute
Idempotency-Key: <uuid>
X-Tenant-ID: <workspace request, not authorization>
```

It returns **202** with the durable execution summary. A 202 means the execution
was authorized and its recipient intents were prepared; it never means accepted
by the provider and never means delivered.

The distinctions are explicit:

| Concept | Persisted representation |
| --- | --- |
| campaign prepared | `campaigns.status = queued`, recipients `queued` |
| campaign authorized for execution | `campaign_executions` row (`authorized`/`preparing`/`prepared`) |
| per-recipient send intent | `outbox_events.campaign_recipient_id` + `messages` row |
| recipient processed | `campaign_recipients.dispatch_state` (`accepted`, `finished`, `uncertain`) |
| external result | `outbox_events.wamid`, `messages.external_message_id`, `message_statuses` |

No new campaign status was introduced.

## 2. Authorization chain

Every execution request requires all of:

1. valid JWT and a resolved `TenantContext` (`X-Tenant-ID` is only a request);
2. active tenant and active membership;
3. `campaigns` capability;
4. `tenant.campaigns.execute` (manage does not imply it);
5. `tenant.messaging.send` (execute does not replace it);
6. `messaging_outbound` capability;
7. `TENANT_OUTBOUND_MESSAGING_ENABLED`;
8. campaign owned by the same tenant;
9. own, active, configured WhatsApp line whose `phone_number_id` matches the
   campaign snapshot;
10. verifiable WABA and template compatibility;
11. owned private media when the template requires it;
12. at least one eligible recipient.

The scope is `CampaignRepositoryScope` with the dedicated `execute` access. It
cannot read or write campaigns through the ordinary read/write methods, and
read/manage scopes can never be used as execute.

## 3. Durable authorization

`campaign_executions` (migration 82) stores tenant, campaign, actor user,
communication line, template id, correlation id, idempotency key, status and
timestamps. It never stores a JWT, a provider token, a secret, a credential or a
pre-signed URL. Ownership is derived from persisted relations and is immutable
(trigger).

One execution exists per campaign (`uq_campaign_executions_tenant_campaign`).
The idempotency key is unique per tenant, so reusing a key for another campaign
is a controlled 409. A repeated request for the same campaign returns the same
durable execution; it never creates a second one and never reactivates terminal
recipients.

A past authorization is never sufficient by itself: the actor, line, template,
capabilities, gate and recipient eligibility are revalidated before every
external send.

## 4. Per-recipient intents

One recipient has at most one outbox intent
(`uq_outbox_events_campaign_recipient_id`). The intent identity is:

```
tenant:{tenantId}:campaign:{campaignId}:recipient:{recipientId}
```

The phone number is never the identity. For Citizen audiences the preparation
creates or reuses a tenant-owned `Conversation` on the campaign line and a
tenant-owned `Message`, then the `OutboxEvent` that references them plus the
recipient. No ticket is created. No historical projection is used.

CSV audiences are persisted but not executable: they have no individually
verifiable consent evidence. See the eligibility document.

Preparation is per-recipient transactional. A failure rolls back that
recipient's Message/Outbox/link only; the execution stays `preparing` and a retry
resumes the recipients that still lack an intent. Already prepared recipients
replay their existing rows.

## 5. Outbox integration

The existing `OutboxProcessorService` remains the only private send engine. No
second dispatcher was added. Campaign events are ordinary tenant outbox events
with two additional persisted links:

- `outbox_events.campaign_recipient_id` (unique when set) with a trigger proving
  the recipient's campaign tenant equals the event tenant and the event line
  equals the campaign line;
- the existing message/conversation/line/actor ownership links.

The JSON payload is a carrier, never ownership. For campaign events the worker
rebuilds the WhatsApp payload from the campaign, the revalidated template and the
recipient's stored variables. A tampered payload cannot change the destination,
template or components.

## 6. Worker revalidation and containment

Before the provider call, `CampaignExecutionGuard` re-reads from PostgreSQL:

- execution, campaign, recipient and tenant ownership;
- execution status (a revoked execution never sends);
- tenant status, line active/configured/channel;
- actor membership, user and both permissions;
- `campaigns` and `messaging_outbound` capabilities and the global gate;
- Citizen tenant, phone equality and current consent;
- tenant-scoped opt-out;
- template identity, language, approval and components against the owning WABA;
- private attachment ownership, namespace and materialized media id.

Outcomes are explicit:

| Outcome | Effect |
| --- | --- |
| `send` | proceeds to the fenced provider call |
| `park` | gate/capability/tenant/line rate temporarily unavailable; event kept, no recipient marked failed |
| `retry` | media read/upload failed before a message was sent; bounded backoff |
| `deny` | authorization/consent/template revoked; intent dead-lettered, recipient terminal, never accepted |

After the external template lookup and private media upload (the only slow
operations in the guard), it re-reads execution revocation, recipient terminal
state, line/tenant availability, actor membership/permissions and
consent/opt-out immediately before the provider call (Phase 2.6G). This narrows
the TOCTOU window; it does not eliminate it, because the provider call itself is
not transactional and a revocation cannot cancel an in-flight HTTP request.

The historical `CampaignWorkerService` remains separate and contained: it
returns `noop` for a campaign with `tenant_id`, and the poller, reconciler,
`refreshStatus`, status webhook and `CampaignMessageService.sync` keep their
historical-only filters. A private campaign cannot be executed through them even
with its UUID, a crafted task payload or a queued recipient. The global
`TENANT_OUTBOUND_MESSAGING_ENABLED` gate does **not** protect the historical
campaign path by itself; its containment is explicit code, not the gate.

## 7. Fencing and uncertain results

The existing `send_attempted_at` / `send_attempt_token` fence is reused:

- the attempt marker is written before the external call, conditionally;
- a recovered lease that finds an unresolved attempt is quarantined as
  `uncertain`, never resent;
- final writes are token-fenced, so a worker that lost its lease cannot
  overwrite the winner's result;
- a definitive rejection clears the fence and keeps bounded retries;
- an ambiguous transport error keeps the fence and is terminal-uncertain.

Provider acceptance is not delivery. `campaign_recipients.status = sent` and
`dispatch_state = accepted` record provider acceptance only; `delivered`/`read`
remain webhook timeline states for 2.6G. Exactly-once external delivery is not
claimed.

## 8. Retries

Definitive pre-send failures retry with bounded exponential backoff and jitter.
Throttling follows the existing retry classification. A timeout or incomplete
provider response is uncertain and is never retried automatically. A media
upload failure occurs before any message send, so it is retried; a possibly
created external media object is an orphan, not an accepted message.

## 9. Limits and fairness

- `CAMPAIGN_MESSAGES_PER_SECOND` (validated 1–80) caps sends per WhatsApp
  phone number through `PostgresRateLimiter`, shared with the historical worker.
- The execution contract keeps `MAX_RECIPIENTS` (2000) per campaign and
  preparation batches of 200 recipient transactions.
- Tenant outbox selection is fair at batch level: `row_number()` partitioned by
  tenant interleaves one intent per tenant per round before a tenant's second
  intent. This bounds batch monopolization; it is not a global scheduler.
- Per-line rate limiting is the technical fairness control. No commercial
  subscription limits or prices are defined.

## 10. Private media materialization

`PrivateTenantMediaStore` reads only a key inside
`tenants/{tenantId}/campaigns/{attachmentId}/...`; the attachment row must also
belong to the execution tenant, campaign line and template. The file is uploaded
with `WhatsAppProvider.uploadMedia(..., { lineId, allowDefault: false,
bypassCache: true })` and the returned numeric media id is persisted on
`campaign_attachments` with the owning line before the message send.

The external upload is not a PostgreSQL transaction. Failure before upload sends
nothing. Success without persistence leaves a documented orphan and retries.
Concurrent uploaders: one conditional update wins; the loser reuses the
persisted id and its external object is an orphan. A media id is never reused
across tenants or lines.

## 11. Migrations

`00000000000082_campaign_execution_and_outbox_intents` is additive:

- `campaign_executions` + status enum, unique tenant/campaign and
  tenant/idempotency keys, composite FKs to campaign and line, immutable owner;
- `campaign_recipients.execution_id/authorized_at/eligibility_code` with an
  execution-campaign consistency trigger and immutability;
- `outbox_events.campaign_recipient_id` unique partial index, FK, tenant/line
  consistency trigger and origin immutability;
- `campaign_exclusions` tenant-scoped unique identity;
- `campaign_attachments.provider_media_id/provider_media_line_id/provider_media_at`
  with line ownership trigger.

No migration was edited, no backfill ran, no permission/capability was granted,
and existing private campaigns remain unauthorized.

## 12. Tests

- Unit: `campaign-eligibility.test.ts` (policy), `campaign-execute-scope.test.ts`
  (execute is not read/write and neither is execute implied).
- PostgreSQL: `campaign-execution.postgres.test.ts` (16 cases) covers the
  authorization chain, capability/gate denial, foreign campaign, suspended
  membership/tenant, one intent per recipient, replay, concurrent execution,
  CSV blocking, tenant-scoped opt-out, worker acceptance, tampered payload,
  consent/opt-out after preparation, gate parking, uncertain lease recovery and
  private media materialization.
- Existing campaign/template/outbound/outbox PostgreSQL suites were re-run.

Evidence is technical, not a legal or Meta-policy compliance statement.

## 13. Blocked operations

- No real send, no tenant enabled, no rollout.
- CSV execution without individual consent evidence.
- Campaigns whose template is no longer approved or has changed.
- Execution without any of the authorization conditions above.
- Automatic reconciliation of uncertain results (manual, reference-based only).
- Full pause/resume/cancel, delivery results, metrics, realtime and analytics
  (2.6G).

## 14. Risks

- Signed media URLs already issued remain valid until expiry; materialization
  uses private reads, not signed URLs.
- Orphan provider media objects after a crash between upload and persistence.
- Provider acceptance with a crash before checkpoint remains uncertain.
- A revoked permission stops new sends; it cannot cancel an in-flight provider
  request.
- Template/provider calls are not transactional with PostgreSQL.
- No independent security review exists for this phase.

## 15. Dependencies for Phase 2.6G

- Delivery/read results scoped to the owning tenant and campaign.
- Metrics, analytics and a tenant-authorized realtime campaign room.
- Explicit recovery/reconciliation workflows for revoked and uncertain
  executions, with a new explicit authorization rather than automatic resume.
- Campaign result projection without historical scopes.


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

2.6G closes the operational cycle: verified delivery correlation, monotonic recipient states, contextualized metrics, campaign realtime and completion semantics. Processing completion is distinct from delivery completion; uncertain results are never resent.

## Phase 2.7C update

`CampaignExecutionGuard` acquires the same `outbound_message` budget used by
individual messaging (tenant + persisted line + hashed destination) after
resource preparation and before final revalidation. Exhaustion returns a park
outcome with bounded jitter; coordination failure returns a retry outcome.
The outbox deferral path preserves ownership, intent and actor, and clears the
send fence only when no external call started.

## Phase 2.7D: shared budget, concurrency and preparation backpressure

- A campaign intent and an individual message on the same line/tenant acquire
  the same token bucket (2.7C) and the same leased semaphore dimensions
  (global/tenant/line, 2.7D).
- Campaign preparation (up to 2000 recipients, batched by 200) performs atomic
  queue admission per intent. On saturation the execution stays `preparing`,
  returns `CAMPAIGN_PREPARATION_BACKPRESSURE` (503) and resumes idempotently:
  no recipient is lost, no Message/Conversation/OutboxEvent is duplicated and
  the audience is never silently modified.
- After a slot is acquired, `CampaignExecutionGuard.revalidateAfterAdmission`
  re-reads execution, recipient, line, tenant, actor permissions, capability,
  gate, consent and opt-out before the provider call.
- A denied budget/slot defers without incrementing `retryCount` and without
  marking the recipient uncertain.
- Uncertain provider results keep the concurrency lease until expiry and stay
  quarantined; no automatic resend.

End-to-end evidence: `campaign-execution.postgres.test.ts` (2.7D shared budget
test) and `tenant-outbound-messaging.postgres.test.ts` (5 concurrency tests).
