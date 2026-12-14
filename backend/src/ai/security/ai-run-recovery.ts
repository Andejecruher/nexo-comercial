/**
 * Abandoned AI run / tool-call recovery.
 *
 * A run is abandoned when it is still `running` but its lease or deadline has
 * already expired. Recovery never re-executes a model turn and never re-applies
 * a confirmed effect:
 *
 *  - `completed` tool calls are the durable proof that a local effect committed
 *    atomically with its receipt; they are preserved untouched.
 *  - A `running` tool call without a receipt means its transaction rolled back,
 *    so no local effect exists. It is failed, never retried.
 *  - Attempt tokens, request hashes, budgets, deadlines and the configuration
 *    digest are immutable during recovery. Only status/stop metadata changes.
 *  - Insufficient evidence (a stale attempt token or an output payload on a
 *    running receipt) quarantines the run instead of guessing.
 *
 * Recovery never returns a terminal run to `running`.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../services/prisma.service';
import { createStructuredLogger } from '../../utils/structured-logger';

const log = createStructuredLogger('AiRunRecovery');

export type RecoveryOutcome =
  | { kind: 'contained'; runId: string; stopReason: string; failedToolCalls: number }
  | { kind: 'quarantined'; runId: string; reason: string }
  | { kind: 'skipped'; runId: string; reason: string };

interface AbandonedRow {
  id: string;
  attemptToken: string | null;
  runningCalls: bigint;
  foreignCalls: bigint;
  unpersistedOutputs: bigint;
}

/**
 * Expires abandoned attempts for a single run inside the caller's transaction.
 * Used when a duplicate source message arrives and the prior attempt must be
 * contained before returning its identity. Returns the number of failed calls.
 */
export async function containAbandonedAttempt(
  tx: Prisma.TransactionClient,
  runId: string,
): Promise<number> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    UPDATE ai_runs
    SET status = 'failed', stop_reason = 'lease_lost', finished_at = clock_timestamp()
    WHERE id = ${runId}::uuid AND status = 'running' AND lease_until <= clock_timestamp()
    RETURNING id`;
  if (!row) return 0;
  const failed = await tx.$executeRaw`
    UPDATE ai_tool_calls
    SET status = 'failed', error_message = 'abandoned_attempt', finished_at = clock_timestamp()
    WHERE run_id = ${runId}::uuid AND status = 'running'`;
  return failed;
}

export class AiRunRecovery {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Claims and contains every expired running run. Uses `FOR UPDATE SKIP LOCKED`
   * so two workers cannot recover the same run, and re-checks the lease after
   * locking so a run that just renewed its lease is left alone.
   */
  async recoverAbandoned(options?: { limit?: number }): Promise<RecoveryOutcome[]> {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 1000);
    const outcomes = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<AbandonedRow[]>`
        SELECT r.id, r.attempt_token AS "attemptToken",
          (SELECT COUNT(*) FROM ai_tool_calls c
             WHERE c.run_id = r.id AND c.status = 'running') AS "runningCalls",
          (SELECT COUNT(*) FROM ai_tool_calls c
             WHERE c.run_id = r.id AND c.status = 'running'
               AND c.attempt_token IS DISTINCT FROM r.attempt_token) AS "foreignCalls",
          (SELECT COUNT(*) FROM ai_tool_calls c
             WHERE c.run_id = r.id AND c.status = 'running'
               AND c.output_payload IS NOT NULL) AS "unpersistedOutputs"
        FROM ai_runs r
        WHERE r.status = 'running'
          AND (r.lease_until <= clock_timestamp() OR r.deadline <= clock_timestamp())
        ORDER BY r.created_at
        LIMIT ${limit}
        FOR UPDATE OF r SKIP LOCKED`;

      const results: RecoveryOutcome[] = [];
      for (const row of rows) {
        // Revalidate after locking: a concurrent writer may have renewed the
        // lease or finalized the run between the scan and the lock.
        const [live] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM ai_runs
          WHERE id = ${row.id}::uuid AND status = 'running'
            AND (lease_until <= clock_timestamp() OR deadline <= clock_timestamp())`;
        if (!live) {
          results.push({ kind: 'skipped', runId: row.id, reason: 'not_abandoned' });
          continue;
        }

        const evidenceIncomplete =
          Number(row.foreignCalls) > 0 || Number(row.unpersistedOutputs) > 0;
        if (evidenceIncomplete) {
          await tx.aiToolCall.updateMany({
            where: { runId: row.id, status: 'running' },
            data: {
              status: 'failed',
              errorMessage: 'quarantined_insufficient_evidence',
              finishedAt: new Date(),
            },
          });
          await tx.aiRun.update({
            where: { id: row.id },
            data: {
              status: 'failed',
              stopReason: 'quarantined_insufficient_evidence',
              finishedAt: new Date(),
            },
          });
          results.push({
            kind: 'quarantined',
            runId: row.id,
            reason: 'quarantined_insufficient_evidence',
          });
          log('warn', 'ai.run.quarantined', row.id, { runId: row.id });
          continue;
        }

        const failedToolCalls = await tx.$executeRaw`
          UPDATE ai_tool_calls
          SET status = 'failed', error_message = 'abandoned_attempt',
              finished_at = clock_timestamp()
          WHERE run_id = ${row.id}::uuid AND status = 'running'`;
        await tx.aiRun.update({
          where: { id: row.id },
          data: { status: 'failed', stopReason: 'lease_lost_recovered', finishedAt: new Date() },
        });
        results.push({
          kind: 'contained',
          runId: row.id,
          stopReason: 'lease_lost_recovered',
          failedToolCalls,
        });
        log('info', 'ai.run.recovered', row.id, {
          runId: row.id,
          failedToolCalls,
        });
      }
      return results;
    });
    return outcomes;
  }
}
