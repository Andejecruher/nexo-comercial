# Operational Observability

**Phase:** 2.7G.4
**Status:** Minimal transversal contract implemented on the existing structured
logger. No new platform, no real alert delivery.

## 1. Existing mechanisms (reused)

- `backend/src/utils/structured-logger.ts` (JSON lines, level-gated).
- `backend/src/services/realtime/realtime-observability.service.ts`
  (log-based realtime metrics with gauge heartbeat).
- `AuditLog` for administrative audit.
- Worker/task HTTP responses and `/healthz` / `/ready`.

No Prometheus, OpenTelemetry collector, Datadog or similar is installed.

## 2. Contract

`backend/src/utils/operational-observability.ts`:

```ts
increment(name, labels)
observe(name, valueMs, labels)
gauge(name, value, labels)
emitJobLifecycle({ correlationId, jobId, jobType, tenantId, operation,
                   state, attempt, durationMs, reason, outcome, recovery })
```

Rules:

- **Closed label set**: `jobType`, `operation`, `outcome`, `reason`, `state`,
  `scope`. Unknown keys are dropped, so a tenant id, phone, token or arbitrary
  id cannot silently become a label.
- **Bounded values**: 64 characters, numbers rounded.
- **Tenant context** is allowed in a lifecycle line, never as an unbounded
  metric label.
- **No secrets or private payloads**: no JWT, token, credential, phone, message
  body or provider secret.

## 3. Job lifecycle states

`pending`, `claimed`, `running`, `blocked`, `deferred`, `uncertain`,
`succeeded`, `failed`, `recovered`. Each line carries the correlation id and,
when it exists, the job id, the tenant, the operation, the attempt and the
duration.

## 4. Metrics inventory

| Signal | Source | Cardinality |
| --- | --- | --- |
| Queue depth / oldest pending age | existing worker queries (documented, not a new exporter) | global + per tenant query, not a label |
| Throughput / latency | lifecycle lines (`durationMs`) | bounded |
| Parked / deferred / blocked jobs | item counts by state | bounded |
| Uncertain results | item counts by state | bounded |
| Expired leases | bulk expiry log | bounded |
| Rate limiting / slots | existing rate-limit and semaphore logs | bounded |
| Invalidation lag | existing invalidation logs | bounded |
| Dead-letter | existing status counts | bounded |
| Retention eligible/deleted | `retention.eligible`, `retention.deleted` gauges | one per entity |
| Storage orphans | cleanup report (`eligible`, `deleted`, `errors`) | one per run |

## 5. Audit

Administrative actions must reuse `AuditLog`: authorized recovery,
reconciliation, technical policy changes, exclusions, administrative cleanup and
storage operations. Required fields: actor, scope, tenant when applicable,
resource, operation, reason, correlation id and result. A recovery operation
must never rewrite historical audit evidence, and no secret is logged.

No administrative recovery surface exists in this phase; the documented manual
procedure requires an audited record when it is implemented.

## 6. Alerts and health

Existing probes stay (`/healthz`, `/ready`). Candidate technical signals and
their justification (all configurable, no SLA invented):

| Signal | Proposed threshold | Why |
| --- | --- | --- |
| Maintenance did not run | > 2 × schedule | retention silently stops |
| Oldest pending job age | > 10 min | queue starvation |
| Uncertain items accumulated | non-zero for a day | operator attention |
| Repeated expired leases | > 3 in a window | worker crash loop |
| Dead-letter growing | non-zero delta | transport failure |
| Pub/Sub or PostgreSQL errors | any sustained error rate | dependency failure |
| Orphan inventory non-empty (dry-run) | any | review before enabling deletion |

No alert is sent during tests or from this phase.

## 7. Evidence

- `backend/src/__tests__/unit/operational-observability.test.ts` (3): label
  allow-list drops PII/ids, bounded values, lifecycle line shape.
- `retention-maintenance.postgres.test.ts`: gauges emitted with the entity as
  the only label.

## 8. Residual risks

- Metrics are log-based; aggregation depends on the deployment's log backend.
- Most domains still use ad-hoc structured logs; adoption of the lifecycle
  contract is incremental.
- Alert thresholds are proposals, not an operating SLA.
