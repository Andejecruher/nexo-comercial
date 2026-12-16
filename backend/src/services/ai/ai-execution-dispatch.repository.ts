import type { PrismaService } from '../prisma.service';
import { TenantWorkScheduler } from '../concurrency/tenant-work-scheduler.service';
import { WORK_CLASS } from '../concurrency/work-class';

/**
 * Phase 2.8D.3B - durable AI dispatch.
 *
 * Admission commits a `pending` AiRun. This repository is the only place that
 * turns it into a claimed execution: `FOR UPDATE SKIP LOCKED`, a PostgreSQL
 * lease, a fresh attempt token and the shared tenant cursor. Nothing is held in
 * process memory, so a crash never loses the intent.
 */

export interface AiDispatchClaim {
  runId: string;
  tenantId: string;
  attemptToken: string;
  leaseUntil: Date;
  deadline: Date;
}

export interface AiDispatchClaimOptions {
  leaseSeconds: number;
}

export type AiDispatchRecovery = {
  recovered: number;
  failed: number;
};

export const AI_DISPATCH_LIMITS = {
  minLeaseSeconds: 5,
  maxLeaseSeconds: 300,
  defaultLeaseSeconds: 60,
  maxDispatchAttempts: 5,
} as const;

export class AiExecutionDispatchRepository {
  private readonly scheduler: TenantWorkScheduler;

  constructor(private readonly prisma: PrismaService) {
    this.scheduler = new TenantWorkScheduler(prisma);
  }

  async claimNext(options: AiDispatchClaimOptions): Promise<AiDispatchClaim | null> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          {
            id: string;
            attempt_token: string;
            lease_until: Date;
            deadline: Date;
            tenant_id: string;
          }[]
        >`
          WITH candidate AS (
            SELECT r.id AS run_id, c.conversation_tenant_id AS tenant_id
            FROM ai_runs r
            JOIN conversations c ON c.id = r.conversation_id
            JOIN tenants t ON t.id = c.conversation_tenant_id AND t.status = 'active'
            LEFT JOIN tenant_work_scheduler w
              ON w.tenant_id = t.id AND w.work_class = ${WORK_CLASS.ai}
            WHERE r.status = 'pending'
              AND r.principal_kind IS NOT NULL
              AND r.attempt_token IS NULL AND r.lease_until IS NULL
              AND r.deadline > clock_timestamp()
              AND (w.deferred_until IS NULL OR w.deferred_until <= clock_timestamp())
            ORDER BY COALESCE(w.last_served_at, to_timestamp(0)) ASC,
                     r.created_at ASC, r.id ASC
            FOR UPDATE OF r SKIP LOCKED
            LIMIT 1
          )
          UPDATE ai_runs r
          SET status = 'running',
              attempt_token = gen_random_uuid(),
              lease_until = LEAST(
                r.deadline,
                clock_timestamp() + make_interval(secs => ${options.leaseSeconds})
              ),
              dispatch_attempts = r.dispatch_attempts + 1
          FROM candidate c
          WHERE r.id = c.run_id
          RETURNING r.id, r.attempt_token, r.lease_until, r.deadline, c.tenant_id`;

        const claimed = rows[0];
        if (!claimed) return null;
        await this.scheduler.markServed([claimed.tenant_id], WORK_CLASS.ai, tx);
        return {
          runId: claimed.id,
          tenantId: claimed.tenant_id,
          attemptToken: claimed.attempt_token,
          leaseUntil: claimed.lease_until,
          deadline: claimed.deadline,
        } satisfies AiDispatchClaim;
      },
      { timeout: 15_000 },
    );
  }

  /**
   * Expires abandoned leases. A run that never invoked a tool returns to
   * `pending` with its counters intact; a run with any invocation evidence is
   * failed as uncertain instead of replaying a new model answer over it.
   */
  async recoverExpired(
    options: { maxDispatchAttempts: number } = { maxDispatchAttempts: AI_DISPATCH_LIMITS.maxDispatchAttempts },
    limit = 20,
  ): Promise<AiDispatchRecovery> {
    return this.prisma.$transaction(
      async (tx) => {
        const expired = await tx.$queryRaw<
          { id: string; dispatch_attempts: number }[]
        >`
          SELECT id, dispatch_attempts FROM ai_runs
          WHERE status = 'running' AND lease_until <= clock_timestamp()
          ORDER BY lease_until ASC
          FOR UPDATE SKIP LOCKED
          LIMIT ${limit}`;
        let recovered = 0;
        let failed = 0;
        for (const run of expired) {
          const [evidence] = await tx.$queryRaw<{ invocations: bigint }[]>`
            SELECT count(*) AS invocations FROM ai_tool_calls
            WHERE run_id = ${run.id}::uuid`;
          const invocations = Number(evidence?.invocations ?? 0);
          if (invocations > 0 || run.dispatch_attempts >= options.maxDispatchAttempts) {
            await tx.$executeRaw`
              UPDATE ai_tool_calls
              SET status = 'failed', error_message = 'ATTEMPT_UNCERTAIN',
                  finished_at = clock_timestamp()
              WHERE run_id = ${run.id}::uuid AND status = 'running'`;
            await tx.$executeRaw`
              UPDATE ai_runs
              SET status = 'failed',
                  stop_reason = ${invocations > 0 ? 'attempt_uncertain' : 'dispatch_attempts_exhausted'},
                  finished_at = clock_timestamp()
              WHERE id = ${run.id}::uuid AND status = 'running'`;
            failed += 1;
          } else {
            await tx.$executeRaw`
              UPDATE ai_runs
              SET status = 'pending', attempt_token = NULL, lease_until = NULL
              WHERE id = ${run.id}::uuid AND status = 'running'`;
            recovered += 1;
          }
        }
        return { recovered, failed };
      },
      { timeout: 15_000 },
    );
  }

  /** Fails runs whose absolute deadline passed, even before a sweep of work. */
  async expireDeadlines(limit = 20): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const expired = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM ai_runs
          WHERE status IN ('pending', 'running')
            AND deadline IS NOT NULL AND deadline <= clock_timestamp()
          ORDER BY deadline ASC
          FOR UPDATE SKIP LOCKED
          LIMIT ${limit}`;
        for (const run of expired) {
          await tx.$executeRaw`
            UPDATE ai_tool_calls
            SET status = 'failed', error_message = 'DEADLINE_EXCEEDED',
                finished_at = clock_timestamp()
            WHERE run_id = ${run.id}::uuid AND status = 'running'`;
          await tx.$executeRaw`
            UPDATE ai_runs
            SET status = 'failed', stop_reason = 'deadline_exceeded',
                finished_at = clock_timestamp()
            WHERE id = ${run.id}::uuid AND status IN ('pending', 'running')`;
        }
        return expired.length;
      },
      { timeout: 15_000 },
    );
  }
}
