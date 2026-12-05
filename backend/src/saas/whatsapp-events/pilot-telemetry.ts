import type { PrismaClient } from '@prisma/client';

import { createSimulatedWhatsAppWorkerQuery } from './worker-db';

type AdmissionOutcome =
  | 'committed'
  | 'denied'
  | 'lock_timeout'
  | 'statement_timeout'
  | 'checkout_timeout'
  | 'body_timeout'
  | 'failure';
type Stage = 'batches' | 'dispatch' | 'receipts' | 'media';
type Source = 'manual' | 'poll' | 'broker';

const stages = new Set<string>(['batches', 'dispatch', 'receipts', 'media']);
const admissionOutcomes = new Set<string>([
  'committed',
  'denied',
  'lock_timeout',
  'statement_timeout',
  'checkout_timeout',
  'body_timeout',
  'failure',
]);
const stageResults = new Set([
  'idle',
  'completed',
  'cancelled',
  'stale',
  'rescheduled',
  'pending',
  'applied',
  'duplicate_or_stale',
  'unmatched',
  'blocked',
  'accepted',
  'rejected',
  'retryable',
  'retry_exhausted',
  'unknown',
  'stored',
  'unavailable',
  'failed',
  'failure',
  'recipient_denied',
  'pilot_suspended',
  'pilot_quota',
]);
const pollProgress = new Set(['completed', 'applied', 'accepted', 'stored']);

export interface PilotTelemetry {
  recordAdmission(outcome: AdmissionOutcome): void;
  recordStage(stage: Stage, result: string, source: Source): void;
}

export function recordPilotAdmission(
  telemetry: Pick<PilotTelemetry, 'recordAdmission'> | undefined,
  outcome: AdmissionOutcome,
): void {
  try {
    telemetry?.recordAdmission(outcome);
  } catch {
    // An observer must not change the admission outcome.
  }
}

function increment(map: Map<string, number>, key: string) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

interface PilotMetrics extends PilotTelemetry {
  snapshot(): {
    admission: Record<string, number>;
    stages: Record<string, number>;
    progressFromPoll: Record<string, number>;
  };
}

/** Process-local operational signals only. Never use them to authorize a pilot action. */
export function createPilotTelemetry(): PilotMetrics {
  const admission = new Map<string, number>();
  const outcomes = new Map<string, number>();
  const progressFromPoll = new Map<string, number>();
  return {
    recordAdmission(outcome: AdmissionOutcome): void {
      increment(admission, admissionOutcomes.has(outcome) ? outcome : 'failure');
    },
    recordStage(stage: Stage, result: string, source: Source): void {
      if (!stages.has(stage)) return;
      increment(outcomes, stage + ':' + (stageResults.has(result) ? result : 'other'));
      if (source === 'poll' && pollProgress.has(result)) increment(progressFromPoll, stage);
    },
    snapshot() {
      return {
        admission: Object.fromEntries(admission),
        stages: Object.fromEntries(outcomes),
        progressFromPoll: Object.fromEntries(progressFromPoll),
      };
    },
  };
}

type PilotState = {
  suspended: boolean;
  in_flight: number;
  attempts_today: number;
  pending_inbox: number;
  expired_claims: number;
  unknown_attempts: number;
};

/** For a trusted dry-run monitor with the worker role, not an HTTP or browser surface. */
export async function readPilotTelemetryState(
  worker: PrismaClient,
  tenantId: string,
  lineId: string,
): Promise<PilotState | undefined> {
  const query = createSimulatedWhatsAppWorkerQuery(worker);
  const [row] = await query<PilotState[]>`
    SELECT suspended, in_flight, attempts_today, pending_inbox, expired_claims, unknown_attempts
    FROM saas.read_simulated_whatsapp_pilot_state(${tenantId}::uuid, ${lineId}::uuid)
  `;
  return row;
}
