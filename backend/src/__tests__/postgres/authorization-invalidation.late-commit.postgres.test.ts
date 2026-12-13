import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  AuthorizationInvalidationConsumer,
  AuthorizationInvalidationPoller,
} from '../../services/authorization/authorization-invalidation.consumer';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.7F.0 — late-commit reproduction.
 *
 * Sequence numbers are assigned at INSERT while visibility happens at COMMIT.
 * Transaction A inserts a lower sequence and stays open; transaction B inserts
 * a higher one and commits. A cursor that advances to B skips A forever.
 */
const admin = new PrismaClient();
const database = `inv_late_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;

function recordingConsumer(): {
  consumer: AuthorizationInvalidationConsumer;
  handled: string[];
} {
  const handled: string[] = [];
  const consumer = new AuthorizationInvalidationConsumer([
    {
      name: 'record',
      handle: async (message) => {
        handled.push(message.subjectId);
      },
    },
  ]);
  return { consumer, handled };
}

/**
 * Runs the out-of-order scenario deterministically: A inserts and stays open,
 * B inserts and commits, the poller runs once, then A commits and the poller
 * runs again. Returns the subjects each poll handled.
 */
async function runOutOfOrder(
  poller: AuthorizationInvalidationPoller,
  handled: string[],
): Promise<{ late: string; early: string }> {
  await poller.pollOnce(); // cursor starts at the current head
  const late = `late-${randomUUID()}`;
  const early = `early-${randomUUID()}`;
  let releaseA!: () => void;
  let aInserted!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  const inserted = new Promise<void>((resolve) => {
    aInserted = resolve;
  });
  const txA = db.$transaction(
    async (tx) => {
      await tx.authorizationInvalidationEvent.create({
        data: { subject: 'user', subjectId: late, correlationId: `test:${late}`, reason: 'manual' },
      });
      aInserted();
      await gate;
    },
    { timeout: 60_000 },
  );
  await inserted; // A's row (lower sequence) exists but is uncommitted
  await db.authorizationInvalidationEvent.create({
    data: { subject: 'user', subjectId: early, correlationId: `test:${early}`, reason: 'manual' },
  });
  await poller.pollOnce();
  expect(handled).toContain(early);
  releaseA();
  await txA;
  await poller.pollOnce();
  return { late, early };
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
}, 60_000);

afterAll(async () => {
  await db.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('authorization invalidation cursor under out-of-order commits', () => {
  it('consumes a lower sequence that commits after a higher one (holdback)', async () => {
    const { consumer, handled } = recordingConsumer();
    const poller = new AuthorizationInvalidationPoller(db as unknown as PrismaService, consumer, {
      holdbackMs: 60_000,
      recheckEvery: 0,
      batchSize: 100,
    });
    const { late } = await runOutOfOrder(poller, handled);
    expect(handled).toContain(late);
  }, 60_000);

  it('shows the defect without a holdback: the lower sequence is skipped', async () => {
    const { consumer, handled } = recordingConsumer();
    const poller = new AuthorizationInvalidationPoller(db as unknown as PrismaService, consumer, {
      holdbackMs: 0,
      recheckEvery: 0,
      batchSize: 100,
    });
    const { late } = await runOutOfOrder(poller, handled);
    // Documented residual defect of a pure sequence cursor; the holdback above
    // is the correction. This assertion is evidence, not an accepted behavior.
    expect(handled).not.toContain(late);
  }, 60_000);

  it('catches the late commit through the bounded tail recheck when the holdback is zero', async () => {
    const { consumer, handled } = recordingConsumer();
    const poller = new AuthorizationInvalidationPoller(db as unknown as PrismaService, consumer, {
      holdbackMs: 0,
      recheckEvery: 1,
      recheckBatchSize: 100,
      batchSize: 100,
    });
    const { late } = await runOutOfOrder(poller, handled);
    // The recheck depth is the bound: this works because the late row is still
    // inside the last 100 rows. It is not a guarantee for arbitrary delays.
    expect(handled).toContain(late);
  }, 60_000);
});
