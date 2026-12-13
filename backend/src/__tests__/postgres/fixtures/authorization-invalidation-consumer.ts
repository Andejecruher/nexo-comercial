/**
 * Phase 2.7E multiprocess fixture.
 *
 * One independent Node process with its own Prisma connection and its own
 * invalidation poller. It prints READY once its cursor is initialized at the
 * current head, then reports every observed invalidation on stdout.
 */
import { PrismaClient } from '@prisma/client';
import {
  AuthorizationInvalidationConsumer,
  AuthorizationInvalidationPoller,
} from '../../../services/authorization/authorization-invalidation.consumer';
import type { PrismaService } from '../../../services/prisma.service';

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const consumer = new AuthorizationInvalidationConsumer([
    {
      name: 'report',
      handle: async (message) => {
        process.stdout.write(
          `${JSON.stringify({
            observed: message.eventId,
            subject: message.subject,
            latencyMs: Date.now() - Date.parse(message.occurredAt),
          })}\n`,
        );
      },
    },
  ]);
  const poller = new AuthorizationInvalidationPoller(
    prisma as unknown as PrismaService,
    consumer,
    { intervalMs: 100, batchSize: 20 },
  );
  await poller.start();
  process.stdout.write('READY\n');
  // The poller interval is unref'd; keep this fixture process alive until the
  // parent kills it.
  setInterval(() => undefined, 1_000);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
