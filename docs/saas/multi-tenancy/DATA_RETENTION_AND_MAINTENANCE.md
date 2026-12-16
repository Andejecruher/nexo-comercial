# Data Retention and Maintenance

**Phase:** 2.7G.2-2.7G.3
**Status:** Transport retention implemented with dry-run by default; scheduled
invocation documented but not deployed. No tenant enabled.

## 1. Principle

There is no uniform TTL. Every entity has an owner, a state machine and a reason
to exist. Retention distinguishes commercial data, authorization evidence,
execution evidence, provider results, transport events, coordination records,
audit and temporary data.

Technical defaults are conservative and configurable. They are **not** legal or
contractual periods, and this document does not invent one.

## 2. Retention matrix

| Entity | Owned by | Eligible state | Age | Protected | Strategy | Audit |
| --- | --- | --- | --- | --- | --- | --- |
| `inbox_events` | tenant / historical | `processed`, `dead_lettered` | terminal retention (30 d default) | pending, parked, locked, ingested | `InboxEventRetentionService`: parked → dead-letter with reason; terminal → bounded purge | structured log |
| `outbox_events` | tenant / historical | `sent` | 30 d default | pending, sending, failed, dead-lettered, campaign-linked, attempt-without-wamid | `OperationalRetentionService`, dry-run default | `retention.policy` |
| `realtime_outbox_events` | tenant / historical | `published`, unlocked | 14 d default | pending, publishing, failed, dead-lettered, locked | same | same |
| `authorization_invalidation_events` | platform | `published`, unlocked | 14 d default | pending, publishing, failed, dead-lettered, locked | same; holdback (30 s) and tail recheck are far inside the window | same |
| `rate_limit_counters` | platform | window older than retention | 24 h default | current windows | `RateLimitMaintenanceService` | structured log |
| `rate_limit_buckets` | platform | fully refilled and inactive | 24 h default | partially consumed, active, unknown policy | conditional delete on observed tokens/updated_at | structured log |
| `export_jobs` | platform admin | expired / watchdog timeout | job TTL (24 h) | queued, ready before expiry | existing reconcile: delete file then row | existing logs |
| `campaign_executions` / `campaign_recipients` | tenant | **not eligible** | — | commercial and delivery evidence | no deletion in this phase | — |
| `conversation_bulk_jobs` / `items` | tenant / historical | **not eligible** | — | recovery identity and intent evidence | no deletion in this phase | — |
| `notifications` | tenant / historical | **not eligible** | — | recipient history | no deletion in this phase | — |
| `template_status_events` | platform | **not eligible** | — | provider status evidence | no deletion in this phase | — |
| `webhook_event_logs` | platform | **not eligible** | — | audit of inbound transport | no deletion in this phase | — |
| `batch_windows` / `batch_window_claims` | platform coordination | proposal only | — | active batching | not implemented (no demonstrated need) | — |
| concurrency resources / leases | platform coordination | lease release only | — | valid holders | normal release, never by age | existing |
| `refresh_sessions` | user | revoked / expired | existing policy | active sessions | existing auth cleanup | existing |
| `audit_logs` | platform | **not eligible** | — | audit | never deleted by maintenance | — |

A row marked "not eligible" is a deliberate decision, not an omission: deleting
it would destroy the only evidence of an intention, a delivery or an
authorization decision.

## 3. Configuration

| Variable | Default | Justification |
| --- | --- | --- |
| `RETENTION_DRY_RUN` | `true` | No operator has approved destructive retention. |
| `RETENTION_OUTBOX_SENT_DAYS` | 30 | Long enough for delivery reconciliation; the Outbox is transport, not the commercial record. |
| `RETENTION_REALTIME_PUBLISHED_DAYS` | 14 | Projections are already persisted in `notifications`; re-delivery does not need old rows. |
| `RETENTION_AUTHORIZATION_PUBLISHED_DAYS` | 14 | Far above the 30 s holdback and tail recheck; missed events degrade cache freshness, not authorization. |
| `RETENTION_BATCH_SIZE` | 500 | Bounded lock and WAL footprint per statement. |

## 4. Deletion safety

- Batches are bounded; a run processes at most 10 batches per policy.
- The eligibility predicate is re-applied to the `DELETE`, so a row that
  changed state after selection is not deleted.
- Dry-run reports counts and policy only (no payloads) and reserves nothing:
  the effective run re-validates.
- Concurrent runs duplicate work at most; deletion is idempotent.
- No lock is held during storage operations.
- A failed policy is reported per entity and the remaining policies still run.

## 5. Scheduled maintenance (SI-06)

Handlers exist on the worker HTTP app:

| Endpoint | Handler |
| --- | --- |
| `POST /tasks/cron/cleanup-rate-limits` | `RateLimitMaintenanceService.run` |
| `POST /tasks/cron/retention-maintenance` | `OperationalRetentionService.run` |
| `POST /tasks/cron/cleanup-exports` | `ExportProcessorService.reconcile` |
| `POST /tasks/cron/process-bulk-actions` | bulk worker tick |
| `POST /tasks/cron/sync-media`, `sync-delivery-status`, `reconcile-care-mode` | domain reconcilers |

Declared vs verified:

- **Handler implemented:** yes.
- **Declared configuration:** only `background-tasks-reconcile` is created by
  `deploy-infrastructure.sh`. No Scheduler job exists in the repository for the
  endpoints above.
- **Local invocation verified:** `worker-app.test.ts` invokes each route and
  asserts the handler is awaited before the 200.
- **Production invocation configured:** **no**.

The worker endpoints rely on private Cloud Run ingress plus IAM/OIDC, like the
existing task routes; the app itself does not authenticate them. The intended
contract (not executed against production):

```bash
gcloud scheduler jobs create http nexo-maintenance-retention \
  --schedule="0 * * * *" --time-zone="UTC" \
  --uri="${WORKER_URL}/tasks/cron/retention-maintenance" \
  --http-method=POST --oidc-service-account-email="${SCHEDULER_SA}" \
  --location="${REGION}" --project="${PROJECT_ID}"
```

Reuse the existing scheduler service account and the same pattern for
`cleanup-rate-limits` (hourly) and `cleanup-exports` (hourly). Do not run these
commands against production from this checkpoint.

## 6. Mutual exclusion

Multiple replicas can receive the same scheduled task. The design does not rely
on an in-memory cron as a distributed guarantee:

- cleanups are idempotent and revalidate each row;
- bounded batches prevent one invocation from monopolizing the database;
- rate-limit bucket deletion is conditional on the observed state;
- inbox retention uses bounded `updateMany` transitions;
- a crash leaves the remaining rows for the next invocation (recoverable);
- no advisory lock is required for deletion because duplicate deletion is not
  harmful. Where a lease/claim exists (bulk, inbox), the existing fence is used.

## 7. Dry-run

`OperationalRetentionService.run()` with `RETENTION_DRY_RUN=true` reports, per
entity: policy, cutoff, eligible count, protected states, errors, and no deleted
rows. The inbox retention has no destructive dry-run in this phase because it
transitions parked rows to dead-letter rather than deleting them; its purge is
limited to terminal states and bounded batches.

## 8. Evidence

- `retention-maintenance.postgres.test.ts` (4): dry-run does not modify,
  eligible rows deleted while pending/failed/uncertain-attempt/locked/fresh rows
  stay, concurrent runs never delete a protected row, campaign predicate.
- `inbox-retention.postgres.test.ts` (4): parked preserved with owner and
  reason, terminal-only purge, per-tenant cap without deletion, idempotency.
- `worker-app.test.ts`: route invocation.
- `rate-limit-maintenance` tests (existing).

## 9. Residual risks and pending decisions

- Final retention periods need legal/commercial approval; defaults are
  technical.
- Campaign, bulk, notification, template and webhook evidence has no retention
  policy yet: nothing is deleted.
- Scheduled invocation must be created in infrastructure (not done here).
- `dead_lettered` transport rows are preserved for inspection; their retention
  is an operator decision.

## Phase 2.7H (final)

No runtime behavior changed in 2.7H for this area. Final regression: two
integral PostgreSQL runs, 2029 unit/integration tests and 40/40 multiprocess
repetitions green. Open policy items are consolidated in
`COMMERCIAL_ROLLOUT_BLOCKERS.md`; technical status in
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.

<!-- phase-2.8d.5 -->
## Phase 2.8D.5 consolidation (2026-12-13)

This document remains authoritative for its scope. Phase 2.8D.5 did not change
its prior conclusions; final evidence is recorded in
`WORKFLOW_PHASE_2.8D.5_FINAL_ACCEPTANCE.md`, `WORKFLOW_FINAL_SECURITY_REVIEW.md`,
`WORKFLOW_ADVERSARIAL_TEST_MATRIX.md`, `WORKFLOW_CROSS_WORKLOAD_FAIRNESS_REPORT.md`,
`WORKFLOW_OPERATIONAL_READINESS.md` and `WORKFLOW_PHASE_2.8E_HANDOFF.md`.
Open items stay as listed there; no gate was enabled and no grant was added.

## Phase 2.8E.3 data classes (2026-12-14)

New tenant-owned classes: document processing job metadata, result metadata and
per-page extracted text (`document_processing_*`). Original files remain in
`attachments` and private object storage. Recommended controls until `D-RET` is
approved: tenant-scoped access only, no text in logs, metadata-only HTTP, and no
deletion of evidence needed for idempotency/recovery. No retention period was
defined; no backfill or deletion was executed. Extracted text is high
sensitivity and must follow the eventual approved retention policy.

## Phase 2.8E.4 extraction data (2026-12-14)

Structured extraction jobs, results, fields and evidence follow the same open retention decision as document processing (`D-RET`). No automatic deletion window is approved. Results are immutable; fields preserve the extracted value separately from a human decision; evidence is insert-only. Deleting a result cascades to its fields and evidence, but the job FK is restrictive and terminal jobs are retained as evidence. Extracted values may contain personal data (for example a birth date or email) and must be treated as such. No legal retention period is claimed.

## Phase 2.8E.5 quotations

Proposed retention (not definitive legal policy): quotation cases, requests,
results and events are tenant operational records kept while the case is active
and for a bounded post-closure period; document references die with the case but
never delete the source document. Input snapshots contain commercial/personal
field values and follow the same tenant retention as their case. D-RET remains
open: Phase 2.8E.5 defines no definitive legal retention.


## Phase 2.8E.6

D-RET remains open. No retention period was defined and no evidence was purged. Document text, pages, fields, evidence, decisions, snapshots, results and events remain durable.

## Phase 2.8F.2

`D-RET` remains open. `usage_reservations` cannot be deleted and
`usage_ledger_events` is append-only, so no purge or archive path exists yet.
Evidence payloads are bounded to 4096 characters and exclude prompts, secrets,
headers and provider response bodies. No retention period is defined; legal
retention is not claimed.
