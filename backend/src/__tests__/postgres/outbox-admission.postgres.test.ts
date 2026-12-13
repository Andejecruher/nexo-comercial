import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import {
  OutboxAdmissionService,
  OutboxQueueSaturatedError,
} from '../../services/events/outbox-admission.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';
import { createTenantOutboxFixture, type TenantOutboxFixture } from './fixtures/tenant-outbox';

/**
 * Phase 2.7D.4 — atomic queue admission over real PostgreSQL.
 *
 * Two independent Prisma clients represent two concurrent producers. The
 * derived count lives in `outbox_events`; there is no duplicated counter to
 * drift or repair.
 */
const admin = new PrismaClient();
const database = `nexo_admission_${randomUUID().replace(/-/g, '')}`;
const tenantId = randomUUID();

let db: PrismaClient;
let db2: PrismaClient;
let admission: OutboxAdmissionService;
let fixture: TenantOutboxFixture;

async function seedEvent(status: 'pending' | 'failed' | 'sending' | 'sent' | 'dead_lettered') {
  return db.outboxEvent.create({
    data: {
      tenantId,
      messageId: fixture.messageId,
      conversationId: fixture.conversationId,
      communicationLineId: fixture.lineId,
      phone: '521100000000',
      payload: { waPayload: { type: 'text' } },
      idempotencyKey: `admission-${randomUUID()}`,
      status,
    },
    select: { id: true },
  });
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  db2 = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  admission = new OutboxAdmissionService(db, { limit: 2 });
  fixture = await createTenantOutboxFixture(db, tenantId);
}, 60_000);

beforeEach(async () => {
  await db.outboxEvent.deleteMany({
    where: { tenantId: { not: '00000000-0000-0000-0000-000000000000' } },
  });
});

afterAll(async () => {
  await db?.$disconnect();
  await db2?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('outbox queue admission', () => {
  it('counts pending, failed and sending; terminal and uncertain free capacity', async () => {
    await seedEvent('pending');
    await seedEvent('failed');
    expect(await admission.queueDepth(tenantId)).toBe(2);

    await seedEvent('sending');
    await seedEvent('sent');
    // Uncertain results are quarantined as dead_lettered with a marker; they
    // are not active queue depth and are never auto-resent.
    await seedEvent('dead_lettered');
    expect(await admission.queueDepth(tenantId)).toBe(3);
  });

  it('two concurrent producers cannot both pass a count-then-create check', async () => {
    // One slot left: exactly one of the two concurrent producers may win.
    await seedEvent('pending');

    const producer = (client: PrismaClient, marker: string) =>
      client.$transaction(async (tx) => {
        await admission.assertTenantCapacity(tx, tenantId);
        await tx.outboxEvent.create({
          data: {
            tenantId,
            messageId: fixture.messageId,
            conversationId: fixture.conversationId,
            communicationLineId: fixture.lineId,
            phone: '521100000000',
            payload: { waPayload: { type: 'text' } },
            idempotencyKey: `concurrent-${marker}-${randomUUID()}`,
          },
        });
      });

    const results = await Promise.allSettled([
      producer(db, 'a'),
      producer(db2, 'b'),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter(
      (result) =>
        result.status === 'rejected' && result.reason instanceof OutboxQueueSaturatedError,
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(await admission.queueDepth(tenantId)).toBe(2);
  });

  it('a rollback after admission does not consume capacity permanently', async () => {
    await seedEvent('pending');
    await expect(
      db.$transaction(async (tx) => {
        await admission.assertTenantCapacity(tx, tenantId);
        await tx.outboxEvent.create({
          data: {
            tenantId,
            messageId: fixture.messageId,
            conversationId: fixture.conversationId,
            communicationLineId: fixture.lineId,
            phone: '521100000000',
            payload: { waPayload: { type: 'text' } },
            idempotencyKey: `rollback-${randomUUID()}`,
          },
        });
        throw new Error('producer failed before commit');
      }),
    ).rejects.toThrow('producer failed before commit');
    expect(await admission.queueDepth(tenantId)).toBe(1);

    // Capacity is still available: the next producer is admitted.
    await db.$transaction(async (tx) => {
      await admission.assertTenantCapacity(tx, tenantId);
    });
  });

  it('never deletes an accepted intent to make room', async () => {
    await seedEvent('pending');
    await seedEvent('pending');
    await expect(
      db.$transaction(async (tx) => {
        await admission.assertTenantCapacity(tx, tenantId);
      }),
    ).rejects.toBeInstanceOf(OutboxQueueSaturatedError);
    expect(await db.outboxEvent.count({ where: { tenantId } })).toBe(2);
  });

  it('isolates tenants and rejects an invalid configured limit', async () => {
    const otherTenant = randomUUID();
    await seedEvent('pending');
    await seedEvent('pending');
    await db.$transaction(async (tx) => {
      await admission.assertTenantCapacity(tx, otherTenant);
    });
    expect(() => new OutboxAdmissionService(db, { limit: 0 })).toThrow();
  });
});
