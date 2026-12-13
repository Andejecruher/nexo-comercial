import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  InboxEventRetentionService,
  PARKED_QUOTA_EXCEEDED,
  PARKED_RETENTION_EXPIRED,
  type InboxRetentionConfig,
} from '../../services/events/inbox-event-retention.service';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

const admin = new PrismaClient();
const database = `nexo_inbox_retention_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let prisma: PrismaService;
let tenantId: string;
let otherTenantId: string;

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

const config: InboxRetentionConfig = {
  intervalMs: 3_600_000,
  terminalRetentionDays: 30,
  parkedRetentionDays: 5,
  maxPerTenant: 1000,
  alertPercent: 80,
  batchSize: 2,
};

function service(overrides: Partial<InboxRetentionConfig> = {}): InboxEventRetentionService {
  return new InboxEventRetentionService(prisma, { ...config, ...overrides });
}

async function makeEvent(data: Record<string, unknown>): Promise<{ id: string }> {
  return db.inboxEvent.create({
    data: {
      wamid: `wamid.${randomUUID()}`,
      phone: '5215555555555',
      payload: {},
      ...data,
    },
    select: { id: true },
  });
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  prisma = db as unknown as PrismaService;
  const tenant = await db.tenant.create({
    data: {
      name: 'Inbox retention',
      slug: `inbox-ret-${randomUUID().slice(0, 8)}`,
      contactEmail: `inbox-ret-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: 'active',
    },
  });
  tenantId = tenant.id;
  const other = await db.tenant.create({
    data: {
      name: 'Inbox retention B',
      slug: `inbox-ret-b-${randomUUID().slice(0, 8)}`,
      contactEmail: `inbox-ret-b-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: 'active',
    },
  });
  otherTenantId = other.id;
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('inbox retention on real PostgreSQL', () => {
  it('preserves parked events by moving them to dead-letter with owner and reason', async () => {
    const expired = await makeEvent({
      tenantId,
      status: 'pending',
      createdAt: daysAgo(10),
    });
    const fresh = await makeEvent({ tenantId, status: 'pending', createdAt: daysAgo(1) });
    const locked = await makeEvent({
      tenantId,
      status: 'pending',
      lockedAt: new Date(),
      createdAt: daysAgo(10),
    });
    const ingested = await makeEvent({
      tenantId,
      status: 'pending',
      ingestedAt: new Date(),
      createdAt: daysAgo(10),
    });
    const unowned = await makeEvent({ status: 'pending', createdAt: daysAgo(10) });

    await service().enforce();

    for (const row of [expired, fresh, locked, ingested, unowned]) {
      expect(await db.inboxEvent.count({ where: { id: row.id } })).toBe(1);
    }
    const transitioned = await db.inboxEvent.findUniqueOrThrow({ where: { id: expired.id } });
    expect(transitioned.status).toBe('dead_lettered');
    expect(transitioned.tenantId).toBe(tenantId);
    expect(transitioned.lastError).toBe(PARKED_RETENTION_EXPIRED);
    expect((await db.inboxEvent.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe(
      'pending',
    );
  });

  it('purges only terminal events older than the terminal retention', async () => {
    const oldProcessed = await makeEvent({
      tenantId,
      status: 'processed',
      processedAt: daysAgo(40),
      createdAt: daysAgo(40),
    });
    const freshProcessed = await makeEvent({
      tenantId,
      status: 'processed',
      processedAt: daysAgo(2),
      createdAt: daysAgo(40),
    });
    const oldFailed = await makeEvent({ tenantId, status: 'failed', createdAt: daysAgo(40) });
    const oldDead = await makeEvent({
      tenantId,
      status: 'dead_lettered',
      lastErrorAt: daysAgo(40),
      createdAt: daysAgo(40),
    });

    const result = await service().enforce();
    expect(result.terminalPurged).toBeGreaterThanOrEqual(2);
    expect(await db.inboxEvent.count({ where: { id: oldProcessed.id } })).toBe(0);
    expect(await db.inboxEvent.count({ where: { id: freshProcessed.id } })).toBe(1);
    expect(await db.inboxEvent.count({ where: { id: oldFailed.id } })).toBe(1);
    expect(await db.inboxEvent.count({ where: { id: oldDead.id } })).toBe(0);
  });

  it('caps the parked footprint per tenant without deleting the excess', async () => {
    const rows = [];
    for (let index = 0; index < 3; index += 1) {
      rows.push(
        await makeEvent({
          tenantId: otherTenantId,
          status: 'pending',
          createdAt: daysAgo(1 + index),
        }),
      );
    }
    const result = await service({ maxPerTenant: 2 }).enforce();
    expect(result.quotaExceeded).toBeGreaterThanOrEqual(1);
    expect(await db.inboxEvent.count({ where: { id: { in: rows.map((row) => row.id) } } })).toBe(3);
    const capped = await db.inboxEvent.findMany({
      where: { id: { in: rows.map((row) => row.id) }, status: 'dead_lettered' },
    });
    expect(capped).toHaveLength(1);
    expect(capped[0]!.lastError).toBe(PARKED_QUOTA_EXCEEDED);
    expect(capped[0]!.tenantId).toBe(otherTenantId);
  });

  it('is idempotent: a second run converges without deleting anything new', async () => {
    const first = await service().enforce();
    const second = await service().enforce();
    expect(second.terminalPurged).toBe(0);
    expect(second.parkedExpired).toBe(0);
    expect(first.tenants.length).toBeGreaterThanOrEqual(0);
  });
});
