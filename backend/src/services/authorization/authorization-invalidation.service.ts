/**
 * Phase 2.7E — durable authorization invalidation.
 *
 * Producer:
 *   The authorization mutation and the invalidation intent are written in the
 *   SAME PostgreSQL transaction. The row is the durable intent; Pub/Sub is only
 *   a delivery accelerator. A rollback removes the intent with the mutation, and
 *   a crash after commit leaves the row for the relay.
 *
 * Relay:
 *   Claims pending rows with SKIP LOCKED, publishes the closed message and marks
 *   it published. Retries are idempotent: a duplicate publication is harmless
 *   because consumers only re-read authoritative state.
 *
 * There is NO distributed atomicity between PostgreSQL and Pub/Sub. The row is
 * the source of truth; delivery is at-least-once and may be lost, which is why
 * every instance also catches up from PostgreSQL and every effect revalidates.
 */
import { randomUUID } from 'crypto';
import { Prisma, AuthorizationInvalidationStatus } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import {
  AuthorizationInvalidationMessage,
  AuthorizationInvalidationReason,
  AuthorizationInvalidationSubject,
  isValidSubjectId,
} from './authorization-invalidation.contracts';

/** Minimal writer shared by PrismaService and an interactive transaction. */
export type AuthorizationInvalidationWriter = {
  authorizationInvalidationEvent: {
    create(args: {
      data: {
        subject: AuthorizationInvalidationSubject;
        subjectId: string;
        tenantId?: string | null;
        reason?: string | null;
        correlationId: string;
        occurredAt?: Date;
      };
      select: { id: true; sequence: true; occurredAt: true };
    }): Promise<{ id: string; sequence: bigint; occurredAt: Date }>;
  };
};

export type EnqueueAuthorizationInvalidationInput = {
  subject: AuthorizationInvalidationSubject;
  subjectId: string;
  tenantId?: string | null;
  reason?: AuthorizationInvalidationReason;
  correlationId?: string;
  occurredAt?: Date;
};

/**
 * Persists the invalidation intent. Call it inside the same transaction as the
 * mutation. It never calls Pub/Sub and never carries credentials or effective
 * permissions.
 */
export async function enqueueAuthorizationInvalidation(
  writer: AuthorizationInvalidationWriter,
  input: EnqueueAuthorizationInvalidationInput,
): Promise<{ id: string; sequence: bigint }> {
  if (!isValidSubjectId(input.subject, input.subjectId)) {
    throw new Error('INVALID_AUTHORIZATION_INVALIDATION_SUBJECT_ID');
  }
  const row = await writer.authorizationInvalidationEvent.create({
    data: {
      subject: input.subject,
      subjectId: input.subjectId,
      tenantId: input.tenantId ?? null,
      reason: input.reason ?? null,
      correlationId: input.correlationId ?? randomUUID(),
      ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
    },
    select: { id: true, sequence: true, occurredAt: true },
  });
  return { id: row.id, sequence: row.sequence };
}

/** Transport boundary. Pub/Sub is the only production implementation. */
export interface AuthorizationInvalidationTransport {
  publish(message: AuthorizationInvalidationMessage): Promise<void>;
}

export type InvalidationMetrics = {
  incrementCounter(name: string, labels?: Record<string, string>): void;
  observeHistogram(name: string, value: number, labels?: Record<string, string>): void;
};

export const noopInvalidationMetrics: InvalidationMetrics = {
  incrementCounter: () => undefined,
  observeHistogram: () => undefined,
};

type ClaimedRow = {
  id: string;
  subject: AuthorizationInvalidationSubject;
  subjectId: string;
  tenantId: string | null;
  reason: string | null;
  correlationId: string;
  occurredAt: Date;
  attempts: number;
  lockedBy: string;
};

export type InvalidationRow = {
  id: string;
  subject: AuthorizationInvalidationSubject;
  subjectId: string;
  tenantId: string | null;
  reason: string | null;
  correlationId: string;
  occurredAt: Date;
};

/** Maps a persisted row to the closed transport message. No extra metadata. */
export function toAuthorizationInvalidationMessage(
  row: InvalidationRow,
): AuthorizationInvalidationMessage {
  return {
    eventId: row.id,
    kind: 'authorization.invalidated',
    subject: row.subject,
    subjectId: row.subjectId,
    ...(row.tenantId ? { tenantId: row.tenantId } : {}),
    ...(row.reason ? { reason: row.reason as AuthorizationInvalidationReason } : {}),
    correlationId: row.correlationId,
    occurredAt: row.occurredAt.toISOString(),
  };
}

export class AuthorizationInvalidationRelay {
  constructor(
    private readonly prisma: PrismaService,
    private readonly transport: AuthorizationInvalidationTransport,
    private readonly options: {
      batchSize?: number;
      maxRetries?: number;
      retryDelaysSeconds?: number[];
      stalePublishingTimeoutSeconds?: number;
      instanceId?: string;
      metrics?: InvalidationMetrics;
    } = {},
  ) {}

  async runCycle(): Promise<void> {
    const rows = await this.claimBatch();
    const metrics = this.options.metrics ?? noopInvalidationMetrics;
    for (const row of rows) {
      const startedAt = Date.now();
      const message = toAuthorizationInvalidationMessage(row);
      try {
        await this.transport.publish(message);
        const completed = await this.markPublished(row.id, row.lockedBy);
        if (!completed) continue;
        metrics.incrementCounter('authorization_invalidation_published', {
          subject: row.subject,
          status: 'published',
        });
        metrics.observeHistogram('authorization_invalidation_publish_latency_ms', Date.now() - startedAt, {
          subject: row.subject,
        });
      } catch (error: unknown) {
        await this.markFailed(
          row.id,
          row.attempts,
          error instanceof Error ? error.message : String(error),
          row.lockedBy,
        );
        metrics.incrementCounter('authorization_invalidation_publish_failed', {
          subject: row.subject,
          status: 'failed',
        });
      }
    }
  }

  private async claimBatch(): Promise<ClaimedRow[]> {
    const size = this.options.batchSize ?? 50;
    const instanceId = this.options.instanceId ?? randomUUID();
    const staleSeconds = this.options.stalePublishingTimeoutSeconds ?? 30;
    return this.prisma.$queryRaw<ClaimedRow[]>(Prisma.sql`
      WITH eligible AS (
        SELECT e.id
        FROM authorization_invalidation_events e
        WHERE (
            (
              e.status IN ('pending', 'failed')
              AND (e.next_retry_at IS NULL OR e.next_retry_at <= now())
            )
            OR (
              e.status = 'publishing'
              AND e.locked_at IS NOT NULL
              AND e.locked_at <= now() - make_interval(secs => ${staleSeconds})
            )
          )
        ORDER BY e.sequence
        FOR UPDATE SKIP LOCKED
        LIMIT ${size}
      )
      UPDATE authorization_invalidation_events e
      SET status = 'publishing', locked_at = now(), locked_by = ${instanceId}
      FROM eligible
      WHERE e.id = eligible.id
      RETURNING e.id, e.subject, e.subject_id AS "subjectId", e.tenant_id AS "tenantId",
        e.reason, e.correlation_id AS "correlationId", e.occurred_at AS "occurredAt",
        e.attempts, e.locked_by AS "lockedBy"
    `);
  }

  private async markPublished(id: string, lockedBy: string): Promise<boolean> {
    const result = await this.prisma.authorizationInvalidationEvent.updateMany({
      where: { id, status: AuthorizationInvalidationStatus.publishing, lockedBy },
      data: {
        status: AuthorizationInvalidationStatus.published,
        publishedAt: new Date(),
        nextRetryAt: null,
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    });
    return result.count === 1;
  }

  private async markFailed(
    id: string,
    attempts: number,
    lastError: string,
    lockedBy: string,
  ): Promise<void> {
    const maxRetries = this.options.maxRetries ?? 8;
    const retryDelays = this.options.retryDelaysSeconds ?? [5, 10, 30, 60, 120, 300, 600];
    const newAttempts = attempts + 1;
    const deadLettered = newAttempts > maxRetries;
    const nextRetryAt = deadLettered
      ? null
      : new Date(Date.now() + (retryDelays[attempts] ?? 600) * 1000);
    await this.prisma.authorizationInvalidationEvent.updateMany({
      where: { id, status: AuthorizationInvalidationStatus.publishing, lockedBy },
      data: {
        status: deadLettered
          ? AuthorizationInvalidationStatus.dead_lettered
          : AuthorizationInvalidationStatus.failed,
        attempts: newAttempts,
        nextRetryAt,
        lastError,
        lockedAt: null,
        lockedBy: null,
      },
    });
  }
}
