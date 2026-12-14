import type { AiRun } from '@prisma/client';

/**
 * Phase 2.8D.1 (PRE-5) — allowlist projections for the execution producer.
 *
 * Nothing here spreads a Prisma row. Every field is named explicitly, so a new
 * column can never leak into an HTTP response by accident. The following are
 * never projected: `inputMessage`, `promptSnapshot`, `modelResponse` (only a
 * bounded, redacted summary), `attemptToken`, `leaseUntil`, `deadline`,
 * `configurationDigest`, `policyIdentity`, tool payloads, provider credentials
 * or internal error text.
 */

export type AiExecutionStatus = AiRun['status'];

const STATUS_VALUES: readonly string[] = [
  'pending',
  'running',
  'completed',
  'failed',
  'skipped',
];

/** Stop reasons are a closed projection; unknown values are collapsed. */
const STOP_REASON_VALUES: readonly string[] = [
  'cancelled',
  'authority_changed',
  'quarantined_insufficient_evidence',
  'legacy_writer_contained',
  'provider_unavailable',
];

const MAX_SUMMARY_LENGTH = 500;

export interface AiExecutionStatusDto {
  executionId: string;
  status: AiExecutionStatus;
  stopReason: string | null;
  createdAt: string;
  finishedAt: string | null;
  correlationId: string | null;
  sourceMessageId: string;
  statusUrl: string;
}

export interface AiExecutionAdmissionDto {
  executionId: string;
  status: AiExecutionStatus;
  correlationId: string | null;
  replay: boolean;
  statusUrl: string;
}

export interface AiExecutionResultDto {
  executionId: string;
  status: AiExecutionStatus;
  stopReason: string | null;
  finishedAt: string | null;
  summary: string | null;
  truncated: boolean;
}

export interface AiExecutionCancellationDto {
  executionId: string;
  status: AiExecutionStatus;
  stopReason: string | null;
  accepted: boolean;
}

function normaliseStatus(status: string): AiExecutionStatus {
  return (STATUS_VALUES.includes(status) ? status : 'running') as AiExecutionStatus;
}

function normaliseStopReason(reason: string | null): string | null {
  return reason && STOP_REASON_VALUES.includes(reason) ? reason : null;
}

/**
 * Removes control characters, collapses whitespace, strips bearer-looking
 * tokens and bounds the length. It is a defence-in-depth projection, not a
 * substitute for never selecting private columns.
 */
export function redactText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function statusUrl(executionId: string): string {
  return `/api/v1/tenant/ai/executions/${executionId}`;
}

export function toExecutionStatusDto(run: AiRun): AiExecutionStatusDto {
  if (!run.sourceMessageId) {
    // A human-initiated run always has a source message (migration 91). A row
    // without one is not a projectable execution and must not be described.
    throw new Error('Execution row is not a projectable authenticated run');
  }
  return {
    executionId: run.id,
    status: normaliseStatus(run.status),
    stopReason: normaliseStopReason(run.stopReason),
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    correlationId: run.correlationId,
    sourceMessageId: run.sourceMessageId,
    statusUrl: statusUrl(run.id),
  };
}

export function toExecutionAdmissionDto(run: AiRun, replay: boolean): AiExecutionAdmissionDto {
  return {
    executionId: run.id,
    status: normaliseStatus(run.status),
    correlationId: run.correlationId,
    replay,
    statusUrl: statusUrl(run.id),
  };
}

export function toExecutionResultDto(run: AiRun): AiExecutionResultDto {
  const terminal = run.status !== 'running';
  const raw = terminal ? redactText(run.modelResponse) : null;
  // A response that is itself a structured document may embed tool arguments,
  // tool results or provider payloads. It is not a summary, so it is never
  // projected: only plain text is. This is a structural allowlist, not a
  // key-name filter.
  const structured = raw !== null && (raw.startsWith('{') || raw.startsWith('['));
  const summary = raw && !structured ? raw.slice(0, MAX_SUMMARY_LENGTH) : null;
  return {
    executionId: run.id,
    status: normaliseStatus(run.status),
    stopReason: normaliseStopReason(run.stopReason),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    summary,
    truncated: structured || (raw !== null && raw.length > MAX_SUMMARY_LENGTH),
  };
}

export function toExecutionCancellationDto(run: AiRun): AiExecutionCancellationDto {
  return {
    executionId: run.id,
    status: normaliseStatus(run.status),
    stopReason: normaliseStopReason(run.stopReason),
    accepted: true,
  };
}
