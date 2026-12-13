import { createStructuredLogger } from './structured-logger';

/**
 * Minimal transversal observability contract (Phase 2.7G).
 *
 * It reuses the existing structured logger (log-based metrics); no new
 * observability platform is introduced. The contract exists to keep metric
 * cardinality bounded and job traces comparable across domains:
 *
 *  - labels are restricted to a closed key set; unknown keys are dropped;
 *  - values are truncated, and identifiers/PII must never be used as labels;
 *  - `tenantId` is allowed in a job lifecycle line as bounded context, never a
 *    phone number, token, credential or private payload.
 */
export const OPERATIONAL_METRIC_LABEL_KEYS = [
  'jobType',
  'operation',
  'outcome',
  'reason',
  'state',
  'scope',
] as const;

export type OperationalMetricLabelKey = (typeof OPERATIONAL_METRIC_LABEL_KEYS)[number];
export type OperationalMetricLabels = Partial<Record<OperationalMetricLabelKey, string>>;

export const MAX_LABEL_VALUE_LENGTH = 64;

export interface OperationalMetrics {
  increment(name: string, labels?: OperationalMetricLabels): void;
  observe(name: string, valueMs: number, labels?: OperationalMetricLabels): void;
  gauge(name: string, value: number, labels?: OperationalMetricLabels): void;
}

type LogSink = (
  level: 'info' | 'warn' | 'error',
  event: string,
  correlationId?: string,
  fields?: Record<string, unknown>,
) => void;

function sanitizeLabels(labels?: Record<string, unknown>): Record<string, string> {
  const clean: Record<string, string> = {};
  if (!labels) return clean;
  for (const key of OPERATIONAL_METRIC_LABEL_KEYS) {
    const value = labels[key];
    if (typeof value === 'string' && value.length > 0) {
      clean[key] = value.slice(0, MAX_LABEL_VALUE_LENGTH);
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      clean[key] = String(value);
    }
  }
  return clean;
}

export function createOperationalMetrics(
  service: string,
  sink: LogSink = createStructuredLogger(service),
): OperationalMetrics {
  return {
    increment: (name, labels) =>
      sink('info', 'metric.counter', undefined, {
        metric: name,
        value: 1,
        ...sanitizeLabels(labels),
      }),
    observe: (name, valueMs, labels) =>
      sink('info', 'metric.histogram', undefined, {
        metric: name,
        valueMs: Math.max(0, Math.round(valueMs * 1000) / 1000),
        ...sanitizeLabels(labels),
      }),
    gauge: (name, value, labels) =>
      sink('info', 'metric.gauge', undefined, {
        metric: name,
        value,
        ...sanitizeLabels(labels),
      }),
  };
}

export interface JobLifecycleFields {
  correlationId: string;
  jobId?: string;
  jobType: string;
  tenantId?: string;
  operation: string;
  /** pending | claimed | running | blocked | deferred | uncertain | succeeded | failed | recovered */
  state: string;
  attempt?: number;
  durationMs?: number;
  reason?: string;
  outcome?: string;
  recovery?: string;
}

/** One comparable line per durable-job transition. */
export function emitJobLifecycle(
  fields: JobLifecycleFields,
  sink: LogSink = createStructuredLogger('job-lifecycle'),
): void {
  sink('info', 'job.lifecycle', fields.correlationId, {
    jobId: fields.jobId,
    jobType: fields.jobType,
    tenantId: fields.tenantId,
    operation: fields.operation,
    state: fields.state,
    attempt: fields.attempt,
    durationMs: fields.durationMs,
    reason: fields.reason,
    outcome: fields.outcome,
    recovery: fields.recovery,
  });
}
