import type { Prisma, PrismaClient } from '@prisma/client';
import { env } from '../../config/env.config';
import {
  createOperationalMetrics,
  type OperationalMetrics,
} from '../../utils/operational-observability';
import { createStructuredLogger } from '../../utils/structured-logger';

const log = createStructuredLogger('operational-retention');

/**
 * Operational retention for transport rows (Phase 2.7G, SI-05).
 *
 * This is NOT a uniform TTL over every table. Each entity has its own policy:
 *
 * | Entity | Eligible state | Never deleted |
 * | --- | --- | --- |
 * | outbox_events | `sent`, older than the cutoff | pending/sending/failed/dead-lettered, campaign-linked, uncertain evidence (attempt recorded without provider id) |
 * | realtime_outbox_events | `published`, unlocked, older than the cutoff | pending/publishing/failed/dead-lettered, locked rows |
 * | authorization_invalidation_events | `published`, unlocked, older than the cutoff | pending/publishing/failed/dead-lettered (the relay still owns them) |
 *
 * Commercial data, authorization evidence of a live subject, execution
 * results and audit records are deliberately NOT part of this service. The
 * inbox has its own state-aware retention service.
 *
 * Safety:
 *  - dry-run by default (`RETENTION_DRY_RUN`), reporting counts only;
 *  - bounded batches and a bounded number of batches per run;
 *  - the eligibility predicate is re-applied to the DELETE, so a row that
 *    changed state after being selected is not deleted;
 *  - concurrent runs only duplicate work, never a harmful deletion.
 */
export interface RetentionPolicyReport {
  entity: string;
  policy: string;
  cutoff: string;
  eligible: number;
  deleted: number;
  dryRun: boolean;
  protectedStates: string[];
  errors: string[];
}

export interface RetentionRunReport {
  dryRun: boolean;
  batchSize: number;
  maxBatches: number;
  policies: RetentionPolicyReport[];
}

export interface OperationalRetentionOptions {
  dryRun?: boolean;
  outboxSentDays?: number;
  realtimePublishedDays?: number;
  authorizationPublishedDays?: number;
  batchSize?: number;
  maxBatches?: number;
  now?: () => Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

type TransportPrisma = Pick<
  PrismaClient,
  'outboxEvent' | 'realtimeOutboxEvent' | 'authorizationInvalidationEvent'
>;

export class OperationalRetentionService {
  private readonly dryRun: boolean;
  private readonly batchSize: number;
  private readonly maxBatches: number;
  private readonly now: () => Date;
  private readonly metrics: OperationalMetrics = createOperationalMetrics('operational-retention');

  constructor(
    private readonly prisma: TransportPrisma,
    private readonly options: OperationalRetentionOptions = {},
  ) {
    this.dryRun = options.dryRun ?? env.RETENTION_DRY_RUN;
    this.batchSize = options.batchSize ?? env.RETENTION_BATCH_SIZE;
    this.maxBatches = options.maxBatches ?? 10;
    this.now = options.now ?? (() => new Date());
  }

  async run(): Promise<RetentionRunReport> {
    const now = this.now();
    const policies = [
      await this.runPolicy(
        'outbox_events',
        'sent-transport older than cutoff',
        new Date(now.getTime() - (this.options.outboxSentDays ?? env.RETENTION_OUTBOX_SENT_DAYS) * DAY_MS),
        ['pending', 'sending', 'failed', 'dead_lettered', 'campaign-linked', 'uncertain-attempt'],
        (cutoff): Prisma.OutboxEventWhereInput => ({
          status: 'sent',
          OR: [{ sentAt: { lt: cutoff } }, { sentAt: null, createdAt: { lt: cutoff } }],
          campaignRecipientId: null,
          NOT: { sendAttemptedAt: { not: null }, wamid: null },
        }),
        (where) => this.prisma.outboxEvent.count({ where }),
        (where) => this.deleteOutboxBatch(where),
      ),
      await this.runPolicy(
        'realtime_outbox_events',
        'published projections older than cutoff',
        new Date(
          now.getTime() - (this.options.realtimePublishedDays ?? env.RETENTION_REALTIME_PUBLISHED_DAYS) * DAY_MS,
        ),
        ['pending', 'publishing', 'failed', 'dead_lettered', 'locked'],
        (cutoff): Prisma.RealtimeOutboxEventWhereInput => ({ status: 'published', lockedAt: null, publishedAt: { lt: cutoff } }),
        (where) => this.prisma.realtimeOutboxEvent.count({ where }),
        (where) => this.deleteRealtimeBatch(where),
      ),
      await this.runPolicy(
        'authorization_invalidation_events',
        'published intents older than cutoff',
        new Date(
          now.getTime() -
            (this.options.authorizationPublishedDays ?? env.RETENTION_AUTHORIZATION_PUBLISHED_DAYS) *
              DAY_MS,
        ),
        ['pending', 'publishing', 'failed', 'dead_lettered', 'locked'],
        (cutoff): Prisma.AuthorizationInvalidationEventWhereInput => ({ status: 'published', lockedAt: null, publishedAt: { lt: cutoff } }),
        (where) => this.prisma.authorizationInvalidationEvent.count({ where }),
        (where) => this.deleteInvalidationBatch(where),
      ),
    ];
    const report: RetentionRunReport = {
      dryRun: this.dryRun,
      batchSize: this.batchSize,
      maxBatches: this.maxBatches,
      policies,
    };
    for (const policy of policies) {
      log('info', 'retention.policy', undefined, {
        entity: policy.entity,
        dryRun: policy.dryRun,
        eligible: policy.eligible,
        deleted: policy.deleted,
      });
      this.metrics.gauge('retention.eligible', policy.eligible, { operation: policy.entity });
      this.metrics.gauge('retention.deleted', policy.deleted, { operation: policy.entity });
    }
    return report;
  }

  private async runPolicy<Where>(
    entity: string,
    policy: string,
    cutoff: Date,
    protectedStates: string[],
    buildWhere: (cutoff: Date) => Where,
    count: (where: Where) => Promise<number>,
    deleteBatch: (where: Where) => Promise<number>,
  ): Promise<RetentionPolicyReport> {
    const report: RetentionPolicyReport = {
      entity,
      policy,
      cutoff: cutoff.toISOString(),
      eligible: 0,
      deleted: 0,
      dryRun: this.dryRun,
      protectedStates,
      errors: [],
    };
    try {
      const where = buildWhere(cutoff);
      report.eligible = await count(where);
      if (this.dryRun) return report;
      for (let batch = 0; batch < this.maxBatches; batch += 1) {
        const deleted = await deleteBatch(where);
        report.deleted += deleted;
        if (deleted < this.batchSize) break;
      }
    } catch (error: unknown) {
      report.errors.push(error instanceof Error ? error.name : 'UnknownError');
    }
    return report;
  }

  private async deleteOutboxBatch(where: Prisma.OutboxEventWhereInput): Promise<number> {
    const rows = await this.prisma.outboxEvent.findMany({
      where,
      select: { id: true },
      orderBy: { id: 'asc' },
      take: this.batchSize,
    });
    if (rows.length === 0) return 0;
    const result = await this.prisma.outboxEvent.deleteMany({
      where: { AND: [where, { id: { in: rows.map((row) => row.id) } }] },
    });
    return result.count;
  }

  private async deleteRealtimeBatch(where: Prisma.RealtimeOutboxEventWhereInput): Promise<number> {
    const rows = await this.prisma.realtimeOutboxEvent.findMany({
      where,
      select: { id: true },
      orderBy: { id: 'asc' },
      take: this.batchSize,
    });
    if (rows.length === 0) return 0;
    const result = await this.prisma.realtimeOutboxEvent.deleteMany({
      where: { AND: [where, { id: { in: rows.map((row) => row.id) } }] },
    });
    return result.count;
  }

  private async deleteInvalidationBatch(where: Prisma.AuthorizationInvalidationEventWhereInput): Promise<number> {
    const rows = await this.prisma.authorizationInvalidationEvent.findMany({
      where,
      select: { id: true },
      orderBy: { id: 'asc' },
      take: this.batchSize,
    });
    if (rows.length === 0) return 0;
    const result = await this.prisma.authorizationInvalidationEvent.deleteMany({
      where: { AND: [where, { id: { in: rows.map((row) => row.id) } }] },
    });
    return result.count;
  }
}
