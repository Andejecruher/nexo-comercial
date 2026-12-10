import { beforeEach, describe, expect, it } from '@jest/globals';
import {
  InboxEventRetentionService,
  PARKED_QUOTA_EXCEEDED,
  PARKED_RETENTION_EXPIRED,
  type InboxRetentionConfig,
} from '../../services/events/inbox-event-retention.service';
import type { PrismaService } from '../../services/prisma.service';

interface Row {
  id: string;
  tenantId: string | null;
  status: 'pending' | 'processing' | 'processed' | 'failed' | 'dead_lettered';
  ingestedAt: Date | null;
  lockedAt: Date | null;
  createdAt: Date;
  lastError?: string | null;
  lastErrorAt?: Date | null;
  processedAt?: Date | null;
}

type Where = Record<string, unknown>;

function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'OR') return (value as Where[]).some((clause) => matches(row, clause));
    const actual = (row as unknown as Record<string, unknown>)[key];
    if (value !== null && typeof value === 'object' && 'in' in value) {
      return (value as { in: unknown[] }).in.includes(actual);
    }
    if (value !== null && typeof value === 'object' && 'lt' in value) {
      return actual instanceof Date && actual < (value as { lt: Date }).lt;
    }
    return actual === value;
  });
}

/** Minimal stateful fake; proves the policy, not real PostgreSQL behavior. */
function fakePrisma(rows: Row[]) {
  const sort = (list: Row[]) =>
    list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  return {
    inboxEvent: {
      groupBy: async ({ where }: { where: Where }) => {
        const counts = new Map<string, number>();
        for (const row of rows.filter((r) => matches(r, where))) {
          if (row.tenantId) counts.set(row.tenantId, (counts.get(row.tenantId) ?? 0) + 1);
        }
        return [...counts].map(([tenantId, count]) => ({
          tenantId,
          _count: { _all: count },
        }));
      },
      count: async ({ where }: { where: Where }) =>
        rows.filter((r) => matches(r, where)).length,
      updateMany: async ({ where, data }: { where: Where; data: Partial<Row> }) => {
        const affected = rows.filter((r) => matches(r, where));
        for (const row of affected) Object.assign(row, data);
        return { count: affected.length };
      },
      findMany: async ({ where, take }: { where: Where; take?: number }) => {
        const found = sort(rows.filter((r) => matches(r, where)));
        return (take ? found.slice(0, take) : found).map((r) => ({ id: r.id }));
      },
      deleteMany: async ({ where }: { where: Where }) => {
        const ids = (where.id as { in: string[] }).in;
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (ids.includes(rows[i].id)) rows.splice(i, 1);
        }
        return { count: before - rows.length };
      },
    },
  } as unknown as PrismaService;
}

const NOW = new Date('2026-12-10T12:00:00.000Z');
const days = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

function row(overrides: Partial<Row> & { id: string }): Row {
  return {
    tenantId: 'tenant-a',
    status: 'pending',
    ingestedAt: null,
    lockedAt: null,
    createdAt: days(1),
    lastErrorAt: null,
    processedAt: null,
    ...overrides,
  };
}

const config: InboxRetentionConfig = {
  intervalMs: 3_600_000,
  terminalRetentionDays: 30,
  parkedRetentionDays: 90,
  maxPerTenant: 3,
  alertPercent: 80,
  batchSize: 2,
};

let rows: Row[];
let service: InboxEventRetentionService;

beforeEach(() => {
  rows = [];
  service = new InboxEventRetentionService(fakePrisma(rows), config);
});

describe('InboxEvent retention policy', () => {
  it('expires old parked events without deleting them and preserves the owner', async () => {
    rows.push(row({ id: 'old', createdAt: days(100) }));
    const result = await service.enforce(NOW);
    expect(result.parkedExpired).toBe(1);
    const expired = rows.find((r) => r.id === 'old');
    expect(expired?.status).toBe('dead_lettered');
    expect(expired?.lastError).toBe(PARKED_RETENTION_EXPIRED);
    expect(expired?.tenantId).toBe('tenant-a');
  });

  it('never touches historical rows without a tenant owner', async () => {
    rows.push(row({ id: 'historical', tenantId: null, createdAt: days(365) }));
    await service.enforce(NOW);
    expect(rows.find((r) => r.id === 'historical')?.status).toBe('pending');
  });

  it('does not treat locked or already ingested rows as parked', async () => {
    rows.push(row({ id: 'locked', lockedAt: NOW, createdAt: days(200) }));
    rows.push(row({ id: 'ingested', ingestedAt: NOW, createdAt: days(200) }));
    const result = await service.enforce(NOW);
    expect(result.parkedExpired).toBe(0);
    expect(rows.every((r) => r.status === 'pending')).toBe(true);
  });

  it('dead-letters the oldest excess rows when the per-tenant quota is exceeded', async () => {
    for (let i = 0; i < 5; i += 1) {
      rows.push(row({ id: `r${i}`, createdAt: days(5 - i) }));
    }
    const result = await service.enforce(NOW);
    expect(result.quotaExceeded).toBe(2);
    const dead = rows.filter((r) => r.status === 'dead_lettered').map((r) => r.id).sort();
    expect(dead).toEqual(['r0', 'r1']);
    expect(rows.filter((r) => r.status === 'pending')).toHaveLength(3);
  });

  it('purges only terminal rows older than the terminal retention, in bounded batches', async () => {
    rows.push(row({ id: 'processed-old', status: 'processed', createdAt: days(40) }));
    rows.push(row({ id: 'dead-old', status: 'dead_lettered', createdAt: days(40) }));
    rows.push(row({ id: 'processed-new', status: 'processed', createdAt: days(1) }));
    rows.push(row({ id: 'pending-old', status: 'pending', createdAt: days(40) }));
    const result = await service.enforce(NOW);
    expect(result.terminalPurged).toBe(2);
    expect(rows.map((r) => r.id).sort()).toEqual(['pending-old', 'processed-new']);
  });

  it('is idempotent: a second run makes no further changes', async () => {
    for (let i = 0; i < 5; i += 1) {
      rows.push(row({ id: `r${i}`, createdAt: days(100 + i) }));
    }
    const first = await service.enforce(NOW);
    expect(first.parkedExpired).toBe(5);
    const second = await service.enforce(NOW);
    expect(second.parkedExpired).toBe(0);
    expect(second.quotaExceeded).toBe(0);
    expect(second.terminalPurged).toBe(0);
    expect(rows).toHaveLength(5);
  });

  it('reports an alert at or above the configured percentage', async () => {
    rows.push(row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c' }));
    const usage = await service.usage('tenant-a');
    expect(usage.percent).toBe(100);
    expect(usage.alert).toBe(true);
  });

  it('keeps the quota marker distinct from the retention marker', async () => {
    for (let i = 0; i < 5; i += 1) rows.push(row({ id: `q${i}`, createdAt: days(1 + i) }));
    await service.enforce(NOW);
    const dead = rows.filter((r) => r.status === 'dead_lettered');
    expect(dead.every((r) => r.lastError === PARKED_QUOTA_EXCEEDED)).toBe(true);
  });
});
