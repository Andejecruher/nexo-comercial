import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { OperationalRetentionService } from '../../services/retention/operational-retention.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

const admin = new PrismaClient();
const database = `nexo_retention_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

function service(overrides: Record<string, unknown> = {}): OperationalRetentionService {
  return new OperationalRetentionService(db, {
    dryRun: true,
    outboxSentDays: 30,
    realtimePublishedDays: 14,
    authorizationPublishedDays: 14,
    batchSize: 2,
    ...overrides,
  });
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('operational retention (SI-05)', () => {
  it('dry-run reports eligibility without modifying any row', async () => {
    const old = daysAgo(40);
    const outbox = await db.outboxEvent.create({
      data: {
        phone: '5215555555555',
        payload: {},
        idempotencyKey: `ret-dry-${randomUUID()}`,
        status: 'sent',
        sentAt: old,
        createdAt: old,
      },
    });
    const realtime = await db.realtimeOutboxEvent.create({
      data: {
        eventType: 'message.created',
        socketEventName: 'message:new',
        payload: {},
        status: 'published',
        publishedAt: old,
        createdAt: old,
      },
    });
    const invalidation = await db.authorizationInvalidationEvent.create({
      data: {
        subject: 'session',
        subjectId: randomUUID(),
        correlationId: `ret-dry-${randomUUID()}`,
        status: 'published',
        publishedAt: old,
        occurredAt: old,
        createdAt: old,
      },
    });

    const report = await service().run();
    expect(report.dryRun).toBe(true);
    expect(report.policies.find((p) => p.entity === 'outbox_events')?.eligible).toBe(1);
    expect(report.policies.find((p) => p.entity === 'realtime_outbox_events')?.eligible).toBe(1);
    expect(report.policies.find((p) => p.entity === 'authorization_invalidation_events')?.eligible).toBe(1);
    expect(report.policies.every((p) => p.deleted === 0)).toBe(true);

    expect(await db.outboxEvent.count({ where: { id: outbox.id } })).toBe(1);
    expect(await db.realtimeOutboxEvent.count({ where: { id: realtime.id } })).toBe(1);
    expect(
      await db.authorizationInvalidationEvent.count({ where: { id: invalidation.id } }),
    ).toBe(1);
  });

  it('deletes only eligible transport rows and preserves every protected state', async () => {
    const old = daysAgo(40);
    const recent = daysAgo(1);
    const makeOutbox = (data: Record<string, unknown>) =>
      db.outboxEvent.create({
        data: {
          phone: '5215555555555',
          payload: {},
          idempotencyKey: `ret-${randomUUID()}`,
          ...data,
        },
      });
    const eligible = await makeOutbox({ status: 'sent', sentAt: old, createdAt: old });
    const freshSent = await makeOutbox({ status: 'sent', sentAt: recent, createdAt: recent });
    const pending = await makeOutbox({ status: 'pending', createdAt: old });
    const failed = await makeOutbox({ status: 'failed', createdAt: old });
    const uncertainAttempt = await makeOutbox({
      status: 'sent',
      sentAt: old,
      createdAt: old,
      sendAttemptedAt: old,
      wamid: null,
    });

    const makeRealtime = (data: Record<string, unknown>) =>
      db.realtimeOutboxEvent.create({
        data: {
          eventType: 'message.created',
          socketEventName: 'message:new',
          payload: {},
          ...data,
        },
      });
    const realtimeEligible = await makeRealtime({
      status: 'published',
      publishedAt: old,
      createdAt: old,
    });
    const realtimeFresh = await makeRealtime({
      status: 'published',
      publishedAt: recent,
      createdAt: recent,
    });
    const realtimePending = await makeRealtime({ status: 'pending', createdAt: old });
    const realtimeLocked = await makeRealtime({
      status: 'published',
      publishedAt: old,
      createdAt: old,
      lockedAt: new Date(),
      lockedBy: 'relay',
    });

    const makeInvalidation = (data: Record<string, unknown>) =>
      db.authorizationInvalidationEvent.create({
        data: {
          subject: 'session',
          subjectId: randomUUID(),
          correlationId: `ret-${randomUUID()}`,
          occurredAt: old,
          ...data,
        },
      });
    const invalidationEligible = await makeInvalidation({
      status: 'published',
      publishedAt: old,
      createdAt: old,
    });
    const invalidationFresh = await makeInvalidation({
      status: 'published',
      publishedAt: recent,
      createdAt: recent,
    });
    const invalidationPending = await makeInvalidation({ status: 'pending', createdAt: old });
    const invalidationDead = await makeInvalidation({
      status: 'dead_lettered',
      createdAt: old,
    });

    const report = await service({ dryRun: false }).run();
    expect(report.dryRun).toBe(false);
    expect(report.policies.every((p) => p.errors.length === 0)).toBe(true);

    expect(await db.outboxEvent.count({ where: { id: eligible.id } })).toBe(0);
    for (const row of [freshSent, pending, failed, uncertainAttempt]) {
      expect(await db.outboxEvent.count({ where: { id: row.id } })).toBe(1);
    }

    expect(await db.realtimeOutboxEvent.count({ where: { id: realtimeEligible.id } })).toBe(0);
    for (const row of [realtimeFresh, realtimePending, realtimeLocked]) {
      expect(await db.realtimeOutboxEvent.count({ where: { id: row.id } })).toBe(1);
    }

    expect(
      await db.authorizationInvalidationEvent.count({ where: { id: invalidationEligible.id } }),
    ).toBe(0);
    for (const row of [invalidationFresh, invalidationPending, invalidationDead]) {
      expect(
        await db.authorizationInvalidationEvent.count({ where: { id: row.id } }),
      ).toBe(1);
    }
  });

  it('is idempotent and two concurrent runs never delete a protected row', async () => {
    const old = daysAgo(40);
    const rows = await Promise.all(
      Array.from({ length: 5 }, () =>
        db.outboxEvent.create({
          data: {
            phone: '5215555555555',
            payload: {},
            idempotencyKey: `ret-conc-${randomUUID()}`,
            status: 'sent',
            sentAt: old,
            createdAt: old,
          },
        }),
      ),
    );
    const [first, second] = await Promise.all([
      service({ dryRun: false }).run(),
      service({ dryRun: false }).run(),
    ]);
    const totalDeleted = first.policies
      .concat(second.policies)
      .filter((p) => p.entity === 'outbox_events')
      .reduce((sum, p) => sum + p.deleted, 0);
    expect(totalDeleted).toBe(rows.length);
    expect(await db.outboxEvent.count({ where: { id: { in: rows.map((row) => row.id) } } })).toBe(0);

    const again = await service({ dryRun: false }).run();
    expect(again.policies.find((p) => p.entity === 'outbox_events')?.deleted).toBe(0);
  });

  it('keeps campaign-linked intents out of the deletion predicate', async () => {
    const captured: unknown[] = [];
    const fake = {
      outboxEvent: {
        count: async (args: unknown) => {
          captured.push(args);
          return 0;
        },
        findMany: async () => [],
        deleteMany: async () => ({ count: 0 }),
      },
      realtimeOutboxEvent: {
        count: async () => 0,
        findMany: async () => [],
        deleteMany: async () => ({ count: 0 }),
      },
      authorizationInvalidationEvent: {
        count: async () => 0,
        findMany: async () => [],
        deleteMany: async () => ({ count: 0 }),
      },
    };
    await new OperationalRetentionService(fake as never, {
      dryRun: true,
      outboxSentDays: 30,
      batchSize: 10,
    }).run();
    const where = (captured[0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({
      status: 'sent',
      campaignRecipientId: null,
      NOT: { sendAttemptedAt: { not: null }, wamid: null },
    });
  });
});
