import { InboxEventStatus } from '@prisma/client';
import { env } from '../../config/env.config';
import type { PrismaService } from '../prisma.service';
import { startExclusiveInterval } from '../../utils/exclusive-interval';
import { createStructuredLogger } from '../../utils/structured-logger';
import { prismaLogFields } from '../../utils/prisma-errors';

const log = createStructuredLogger('inbox-retention');

/**
 * Storage-protection policy for durable inbound events.
 *
 * These are configurable defaults, not contractual retention periods. The final
 * values require approval. Two populations are handled separately:
 *
 * - Parked events: `pending`, tenant-owned, never ingested and unlocked (the
 *   durable footprint left when the inbound capability is disabled). They are
 *   NEVER deleted by this service. Expired or over-quota rows are moved to
 *   `dead_lettered` with an explicit reason, preserving tenant, line and payload
 *   so a SUPER_ADMIN can still inspect or reprocess them.
 * - Terminal events: `processed` / `dead_lettered` older than the terminal
 *   retention are purged in bounded batches.
 *
 * Every operation is an idempotent `updateMany` / bounded `deleteMany`: running
 * it again converges and never widens the affected set.
 */
export interface InboxRetentionConfig {
  intervalMs: number;
  terminalRetentionDays: number;
  parkedRetentionDays: number;
  maxPerTenant: number;
  alertPercent: number;
  batchSize: number;
}

export function inboxRetentionConfigFromEnv(): InboxRetentionConfig {
  return {
    intervalMs: env.INBOX_EVENT_RETENTION_INTERVAL_MS,
    terminalRetentionDays: env.INBOX_EVENT_TERMINAL_RETENTION_DAYS,
    parkedRetentionDays: env.INBOX_PARKED_EVENT_RETENTION_DAYS,
    maxPerTenant: env.INBOX_PARKED_EVENT_MAX_PER_TENANT,
    alertPercent: env.INBOX_PARKED_EVENT_ALERT_PERCENT,
    batchSize: env.INBOX_EVENT_RETENTION_BATCH_SIZE,
  };
}

export const PARKED_RETENTION_EXPIRED = 'PARKED_EVENT_RETENTION_EXPIRED';
export const PARKED_QUOTA_EXCEEDED = 'PARKED_EVENT_QUOTA_EXCEEDED';

export interface ParkedUsage {
  tenantId: string;
  parked: number;
  limit: number;
  percent: number;
  alert: boolean;
}

export interface InboxRetentionRunResult {
  tenants: ParkedUsage[];
  parkedExpired: number;
  quotaExceeded: number;
  terminalPurged: number;
}

type RetentionPrisma = Pick<
  PrismaService,
  'inboxEvent' | 'tenantCapability'
>;

const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgo(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/** Durable parking footprint. Deliberately excludes locked or ingested rows. */
function parkedWhere(tenantId?: string) {
  return {
    ...(tenantId !== undefined ? { tenantId } : {}),
    status: InboxEventStatus.pending,
    ingestedAt: null,
    lockedAt: null,
  };
}

export class InboxEventRetentionService {
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly prisma: RetentionPrisma,
    private readonly config: InboxRetentionConfig = inboxRetentionConfigFromEnv(),
  ) {}

  async usage(tenantId: string): Promise<ParkedUsage> {
    const parked = await this.prisma.inboxEvent.count({ where: parkedWhere(tenantId) });
    const percent = Math.floor((parked / this.config.maxPerTenant) * 100);
    return {
      tenantId,
      parked,
      limit: this.config.maxPerTenant,
      percent,
      alert: percent >= this.config.alertPercent,
    };
  }

  async enforce(now: Date = new Date()): Promise<InboxRetentionRunResult> {
    const groups = await this.prisma.inboxEvent.groupBy({
      by: ['tenantId'],
      where: parkedWhere(),
      _count: { _all: true },
    });

    const tenants: ParkedUsage[] = [];
    let parkedExpired = 0;
    let quotaExceeded = 0;
    const parkedCutoff = daysAgo(now, this.config.parkedRetentionDays);

    for (const group of groups) {
      const tenantId = group.tenantId;
      if (tenantId === null) continue;

      const expired = await this.prisma.inboxEvent.updateMany({
        where: { ...parkedWhere(tenantId), createdAt: { lt: parkedCutoff } },
        data: {
          status: InboxEventStatus.dead_lettered,
          lastError: PARKED_RETENTION_EXPIRED,
          lastErrorAt: now,
        },
      });
      parkedExpired += expired.count;

      let usage = await this.usage(tenantId);
      if (usage.parked > this.config.maxPerTenant) {
        const excess = usage.parked - this.config.maxPerTenant;
        const oldest = await this.prisma.inboxEvent.findMany({
          where: parkedWhere(tenantId),
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: excess,
          select: { id: true },
        });
        if (oldest.length > 0) {
          const capped = await this.prisma.inboxEvent.updateMany({
            where: { ...parkedWhere(tenantId), id: { in: oldest.map((row) => row.id) } },
            data: {
              status: InboxEventStatus.dead_lettered,
              lastError: PARKED_QUOTA_EXCEEDED,
              lastErrorAt: now,
            },
          });
          quotaExceeded += capped.count;
        }
        usage = await this.usage(tenantId);
      }

      if (usage.alert) {
        log('warn', 'inbox.retention.quota_alert', undefined, {
          tenantId,
          parked: usage.parked,
          limit: usage.limit,
          percent: usage.percent,
        });
      }
      tenants.push(usage);
    }

    const terminalPurged = await this.purgeTerminal(daysAgo(now, this.config.terminalRetentionDays));

    return { tenants, parkedExpired, quotaExceeded, terminalPurged };
  }

  /** Bounded purge: never an unbounded delete in one statement. */
  private async purgeTerminal(cutoff: Date): Promise<number> {
    let total = 0;
    // Processed rows age from processedAt (fallback createdAt for legacy rows).
    total += await this.purgeWhere({
      status: InboxEventStatus.processed,
      OR: [{ processedAt: { lt: cutoff } }, { processedAt: null, createdAt: { lt: cutoff } }],
    });
    // Dead-lettered rows age from lastErrorAt, so a row dead-lettered by
    // retention/quota stays inspectable for a full terminal retention period.
    total += await this.purgeWhere({
      status: InboxEventStatus.dead_lettered,
      OR: [{ lastErrorAt: { lt: cutoff } }, { lastErrorAt: null, createdAt: { lt: cutoff } }],
    });
    return total;
  }

  private async purgeWhere(where: Record<string, unknown>): Promise<number> {
    let total = 0;
    for (;;) {
      const rows = await this.prisma.inboxEvent.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: this.config.batchSize,
        select: { id: true },
      });
      if (rows.length === 0) return total;
      const deleted = await this.prisma.inboxEvent.deleteMany({
        where: { id: { in: rows.map((row) => row.id) } },
      });
      total += deleted.count;
      if (rows.length < this.config.batchSize) return total;
    }
  }

  start(): () => void {
    if (this.timer) return () => this.stop();
    this.timer = startExclusiveInterval(
      async () => {
        const result = await this.enforce();
        if (
          result.parkedExpired > 0 ||
          result.quotaExceeded > 0 ||
          result.terminalPurged > 0
        ) {
          log('info', 'inbox.retention.applied', undefined, {
            parkedExpired: result.parkedExpired,
            quotaExceeded: result.quotaExceeded,
            terminalPurged: result.terminalPurged,
          });
        }
      },
      this.config.intervalMs,
      (error: unknown) => {
        log('error', 'inbox.retention.failed', undefined, prismaLogFields(error));
      },
    );
    return () => this.stop();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
