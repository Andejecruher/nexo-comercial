# Inbox Execution Boundary (SI-02)

Phase 2.7B.1. This document records the defect, the exact divergence, the
correction and the evidence. It applies to `InboxProcessorService` and
`InboundIngestionService`; it does not change delivery receipts.

## 1. Reported defect

The 2.7A audit (SI-02) found that the Cloud Tasks path reapplied inbound parking
(capability / tenant state) while the internal polling path did not. In GCP the
defect was masked by `DISABLE_INTERNAL_POLLING=true`; that is a deployment
switch, not a guarantee.

## 2. Reproduction on real PostgreSQL

`backend/src/__tests__/postgres/inbox-execution-parity.postgres.test.ts` creates
a disposable migrated database and a tenant with `messaging_inbound` disabled.
It persists an event through the real ingestion path and then processes it:

- **Cloud Tasks** (`processEventById`) → parked, no orchestrator call.
- **Polling** (`processNextBatch` → `claimDbBatch` → `processItem`) → before the
  fix, the event was claimed and handed to the orchestrator without the parking
  check.
- **Batching** (`processBatch`) and lease recovery had the same omission.

The divergence was inside the processor, after the transport chose a path, not
in the webhook.

## 3. The boundary

`backend/src/services/ingress/inbound-execution-boundary.ts`
(`resolveInboundExecution`) is the single decision point. It receives the
persisted `InboxEvent` ownership fields and returns either `allowed` with a
durable context or `parked` with a reason.

It resolves from persisted state only:

1. `communicationLineId` → line row (not the payload's `phoneNumberId`).
2. Line must exist and be active.
3. Line tenant must equal the event tenant (`LINE_OWNER_MISMATCH` otherwise).
   A private line never becomes historical.
4. A tenant-owned event without a line is `EVENT_OWNER_MISSING`; it cannot fall
   back to historical.
5. Tenant must exist and be `active` (`TENANT_NOT_ACTIVE`).
6. `messaging_inbound` capability must be enabled (`INBOUND_CAPABILITY_DISABLED`);
   a missing capability resolver is default-deny (`CAPABILITY_UNAVAILABLE`).
7. Otherwise the context is `provider` (tenant) or `historical` (tenant-less).

Parking releases the claim back to `pending`, clears the lease, keeps the owner
and payload, records `INBOUND_PARK_<REASON>` in `last_error` and consumes no
retry budget. No citizen, conversation, message, ticket, notification, AI call
or outbox row is produced.

## 4. Where it is invoked

| Mechanism | Entry point | Boundary |
|---|---|---|
| Cloud Tasks single event | `processEventById` | before batching/dispatch and again in `processItem` |
| Internal polling | `processNextBatch` → `processItem` | in `processItem` |
| Batching | `processBatch` | per claimed fragment before `handleInboundBatch` |
| Lease recovery | `claimDbBatch` / `recoverBatchWindows` | same paths above |

The batch claim now excludes `processing` rows whose lease is still live, so two
workers cannot claim the same event while the first lease is valid.

## 5. Parity evidence

`inbox-execution-parity.postgres.test.ts` (13 tests, real PostgreSQL):

1. Cloud Tasks processes an authorized event.
2. Polling processes an authorized event.
3. Cloud Tasks parks when inbound is disabled.
4. Polling parks under the same condition (the SI-02 regression).
5. Suspended tenant → no effect from either path.
6. Disabled line → no effect.
7. Historical event keeps its behavior.
8. Private event does not fall back to historical (DB rejects cross-tenant line;
   a tenant event without a line is parked).
9. Batch processing preserves the guarantees.
10. Lease recovery reapplies authorization.
11. Parked event is recoverable.
12. Recovery does not duplicate the message (same wamid remains idempotent).
13. Two workers never process the same event twice.
14. Payload tampering cannot change the persisted owner.

Delivery receipts are handled by `DeliveryStatusService`, not by `InboxEvent`
message processing. They keep their specific treatment and are not subject to
the inbound-message capability decision.

## 6. Residual notes

- Parked tenant events that need ingestion recovery require a `resumeIngestion`
  callback at the consumer. It is idempotent (same wamid) and never uses a
  historical fallback.
- Tenant-aware AI handling is still blocked by the orchestrator
  (`TENANT_AWARE_INBOUND_BLOCKED`); 2.7B does not enable it.
- Polling repeatedly re-checks parked rows; this is intentional so a capability
  re-enable can resume them. Retention caps (P-006 / inbox retention) bound the
  table.

## Phase 2.7H (final)

Final regression evidence: two integral PostgreSQL runs green, 40/40
multiprocess repetitions, 2029 unit/integration tests. The guarantees in this
document are unchanged; residual bounds remain as documented. Full record:
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.
