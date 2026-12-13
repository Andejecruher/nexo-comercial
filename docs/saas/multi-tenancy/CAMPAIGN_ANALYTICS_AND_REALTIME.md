# Campaign analytics and realtime (Phase 2.6G)

Status: **analytics and campaign realtime implemented and unit/PostgreSQL
tested; private template SSE remains blocked.** No tenant was enabled and no
commercial approval is implied.

Related: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md),
[REALTIME_ISOLATION.md](REALTIME_ISOLATION.md),
[CAMPAIGN_SECURITY_MATRIX.md](CAMPAIGN_SECURITY_MATRIX.md).

## 1. Metric families

`CampaignAnalyticsService.results(campaignId)` is read-only and scoped by
`CampaignRepositoryScope` (`tenantCampaignScope(context, 'read')` on HTTP). It
never returns phones, message bodies, variables, attachments or signed URLs.

### Mutually exclusive buckets (`buckets`)

Each recipient is classified exactly once, in this order. The sum equals
`audience.total`.

| Bucket | Condition |
| --- | --- |
| `notAuthorized` | no `execution_id` (never prepared) |
| `uncertain` | `dispatch_state = uncertain` (classified first) |
| `read` | `status = read` |
| `delivered` | `status = delivered` |
| `failed` | `status = failed` |
| `accepted` | `dispatch_state = accepted` and `status = sent` |
| `finished` | `dispatch_state = finished` without failed evidence |
| `sending` | `dispatch_state = sending` |
| `queued` | everything else with an execution |

### Cumulative evidence (`evidence`)

These overlap deliberately: `delivered` includes `read`.

- `accepted`: `acceptedAt` is set (provider returned a wamid).
- `delivered`: `deliveredAt` is set (includes read).
- `read`: `readAt` is set.
- `failed`: `failedAt` is set.

**Never** sum `delivered + read` as independent categories.

## 2. Denominators

Every rate ships with its denominator; a zero denominator yields `null`, never
`0%`.

| Rate | Numerator | Denominator |
| --- | --- | --- |
| `audienceCoverage` | authorized recipients | audience total |
| `acceptance` | accepted | unique attempted (accepted + failed without acceptance + uncertain without acceptance) |
| `delivery` | delivered | accepted |
| `read` | read | accepted |
| `failure` | failed | unique attempted |
| `exclusion` | blocked recipients | audience total |

Excluded recipients are never counted as sent. Uncertain results are never
counted as delivered.

## 3. Isolation

- Campaign, recipients, eligibility codes and outbox statuses are read through
  `CampaignRepositoryScope`-backed repositories.
- A campaign UUID of another tenant is an opaque 404.
- Aggregations run per campaign (bounded by `MAX_RECIPIENTS = 2000`), not on
  global counters.
- There is no cache in this path; if one is added it must be partitioned by
  tenant and authorized filters.
- Historical campaigns are not mixed into private results; the legacy surface
  stays separate.

## 4. HTTP

`GET /api/v1/tenant/campaigns/:campaignId/results`

- JWT, `TenantContext`, `campaigns` capability, `tenant.campaigns.read` (or
  manage), tenant read scope.
- `Cache-Control: private, no-store`.
- Opaque 404 for a foreign or missing UUID.
- The existing list/detail endpoints are unchanged; results are a distinct
  aggregate read, not a duplicate campaign resource.

## 5. Realtime campaign room

Room: `tenant:{tenantId}:campaigns`.

Authorization is resolved independently from messaging and tickets:

- active tenant and active membership, active user;
- `tenant.campaigns.read` or `tenant.campaigns.manage`;
- `campaigns` capability enabled.

A campaign-only member joins only the campaign room. A messaging member without
campaign permission does not. The room is never joined from a client-supplied
room name, and `platform:admin` never receives campaign events.

### Event contract

`campaign.progress` is a durable event in the existing realtime outbox. Its
payload is minimal:

```
campaignId, executionId?, recipientId?,
status?, dispatchState?, occurredStatus?
```

It contains no phone, message body, media key, signed URL, credential or token.
Tenant ownership is derived by `RealtimeNotifier` from the persisted campaign
row (the event's `campaignId`), never from the caller. The relay re-checks the
persisted row owner before publishing.

Events are emitted per **effective** recipient transition only (duplicates and
late events emit nothing), which bounds volume per recipient.

Realtime is not the source of truth: the HTTP results endpoint remains
authoritative.

## 6. Revocation and residual windows

Sockets revalidate authorization on a heartbeat (`AUTHORIZATION_REVALIDATE_MS`,
60s) and lose the campaign room when membership, permission, tenant status or
capability is revoked. This is a **bounded window, not immediate revocation**.
Session revocation closes the socket on the next revalidation. Full distributed
invalidation belongs to Phase 2.7.

Reconnection repeats the full authorization resolution; the client must re-read
results over HTTP before trusting a resumed stream.

## 7. Template status events

`TemplateStatusEvent` ownership is already derived server-side:

- the local `ManagedTemplate` owner wins;
- otherwise a verified `WabaOwnership` row;
- otherwise only when every line sharing the WABA agrees and none is
  historical;
- ambiguous rows stay `tenantId = NULL` and are contained from tenant reads.

A template event from a foreign WABA can therefore never modify a private
template by id or name coincidence. The legacy stream only returns
`tenantId IS NULL` events and the tenant route denies private WABAs.

## 8. Private template SSE

`GET /api/v1/tenant/templates/stream` remains **409
TEMPLATE_OPERATION_BLOCKED**. Reason: the existing stream is a capped polling
SSE, and enabling it without an executable stream test harness (authorization
during the whole connection, contextual cursor, revocation close) would only
prove the initial connection, which the acceptance criteria explicitly reject.
The legacy stream stays historical-only. This is a documented block, not a
claim that SSE is impossible.

## 9. Tests

- `websocket-gateway-campaign-rooms.test.ts` (5 cases): campaign-only routing,
  fail-closed without tenant, campaign-only subscription, capability denial,
  room removal on revalidation.
- `campaign-delivery.postgres.test.ts`: analytics buckets, evidence,
  denominators, uncertain exclusion and cross-tenant 404.
- `tenant-campaigns-http.postgres.test.ts`: results HTTP authorization, cache
  header, no PII, foreign UUID 404, dual context.

## 10. Risks and dependencies

- Heartbeat-bounded revocation window (2.7 owns distributed invalidation).
- Event ordering is tolerated by clients with a monotonic guard; the server
  already enforces it.
- Private template SSE stays blocked until a real stream test exists.
- No independent security review for 2.6G.
