import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { OutboxProcessorService } from '../../services/events/outbox-processor.service';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.4I.0 — outbox fencing race against real PostgreSQL.
 *
 * Scenario: worker A's send fails definitively and it is about to release the
 * attempt fence. Its lease has expired, so worker B claims the same row and
 * delivers it successfully. A must never overwrite B's result afterwards.
 *
 * The interleaving is forced at A's fence release: the lease is expired and B
 * runs to completion before A continues.
 */
const admin = new PrismaClient();
const database = `nexo_fencing_${randomUUID().replace(/-/g, '')}`;

let db: PrismaClient;

const WA_PAYLOAD = {
  messaging_product: 'whatsapp',
  type: 'text',
  to: '521100000000',
  text: { body: 'hola' },
};

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

it('a worker that lost its lease cannot overwrite the winner state', async () => {
  const citizen = await db.citizen.create({
    data: { phone: WA_PAYLOAD.to },
  });
  const line = await db.communicationLine.create({ data: {
    displayName: 'Synthetic fencing line', externalIdentifier: `fencing-${randomUUID()}`,
  } });
  const conversation = await db.conversation.create({
    data: { citizenId: citizen.id, isCanonical: true, meta: { create: { communicationLineId: line.id } } },
  });
  await db.message.create({
    data: {
      conversationId: conversation.id,
      direction: 'inbound',
      body: 'inbound',
      meta: { eventTimestamp: String(Math.floor(Date.now() / 1000)) },
    },
  });
  const event = await db.outboxEvent.create({
    data: {
      phone: WA_PAYLOAD.to,
      payload: { waPayload: WA_PAYLOAD },
      conversationId: conversation.id,
      idempotencyKey: `fencing-${randomUUID()}`,
      status: 'pending',
    },
  });
  const winningWamid = `wamid-winner-${randomUUID()}`;

  let sendCalls = 0;
  let releaseB!: () => void;
  const bRelease = new Promise<void>((resolve) => {
    releaseB = resolve;
  });
  let bReachedProvider!: () => void;
  const bAtProvider = new Promise<void>((resolve) => {
    bReachedProvider = resolve;
  });
  const provider = {
    send: async () => {
      sendCalls += 1;
      // Worker A fails definitively; worker B pauses at the provider call so
      // A can run its remaining writes while B owns the row.
      if (sendCalls === 1) throw new Error('provider rejected');
      bReachedProvider();
      await bRelease;
      return { messages: [{ id: winningWamid }] };
    },
  };

  const processorB = new OutboxProcessorService(
    db as unknown as PrismaService,
    provider as never,
  );

  let interleaved = false;
  let bPromise: Promise<unknown> | undefined;
  const racingPrisma = new Proxy(db, {
    get(target, property, receiver) {
      if (property !== 'outboxEvent') return Reflect.get(target, property, receiver);
      const delegate = target.outboxEvent;
      return new Proxy(delegate, {
        get(modelTarget, method, modelReceiver) {
          if (method !== 'updateMany') {
            return Reflect.get(modelTarget, method, modelReceiver);
          }
          return async (args: {
            data?: { sendAttemptedAt?: unknown };
          }): Promise<{ count: number }> => {
            // A's fence release is the write that nulls sendAttemptedAt.
            if (!interleaved && args?.data?.sendAttemptedAt === null) {
              interleaved = true;
              // Simulate lease expiry, then let A release and B run to
              // completion before A resumes.
              await db.outboxEvent.update({
                where: { id: event.id },
                data: { lockedAt: new Date(Date.now() - 10 * 60_000) },
              });
              const released = await delegate.updateMany(args as never);
              bPromise = processorB.processEventById(event.id);
              await Promise.race([
                bAtProvider,
                bPromise.then(() => { throw new Error('Worker B did not reach the provider'); }),
              ]);
              return released;
            }
            return delegate.updateMany(args as never);
          };
        },
      });
    },
  });

  const processorAWithRace = new OutboxProcessorService(
    racingPrisma as unknown as PrismaService,
    provider as never,
  );

  try {
    await processorAWithRace.processEventById(event.id);
  } catch (error) {
    expect((error as Error).message).toBe('provider rejected');
  }
  releaseB();
  await bPromise;
  expect(interleaved).toBe(true);
  expect(sendCalls).toBe(2);

  const final = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
  expect(final.status).toBe('sent');
  expect(final.wamid).toBe(winningWamid);
});
