/**
 * Child process for the Phase 2.8E.1 inbound producer atomicity test.
 *
 * A real, independent Node process with its own Prisma connection:
 *  - mode 'crash_before_commit' records the event inside a transaction and then
 *    SIGKILLs itself, so PostgreSQL rolls the transaction back;
 *  - mode 'commit' records it and lets the transaction commit, printing the
 *    outcome as the last JSON line.
 *
 * Usage: node -r ts-node/register/transpile-only inbound-producer-child.ts '<json>'
 */
import { PrismaClient } from '@prisma/client';
import { InboundWorkflowEventProducer } from '../../../services/workflows/inbound-workflow-event.producer';

interface Options {
  mode: 'crash_before_commit' | 'commit';
  inboxEventId: string;
  messageId: string;
}

const options = JSON.parse(process.argv[2] ?? '{}') as Options;
const prisma = new PrismaClient();
const producer = new InboundWorkflowEventProducer();

async function main(): Promise<void> {
  const outcome = await prisma.$transaction(async (tx) => {
    const result = await producer.produceFromPersistedMessage(tx, {
      inboxEventId: options.inboxEventId,
      messageId: options.messageId,
    });
    if (options.mode === 'crash_before_commit') {
      process.kill(process.pid, 'SIGKILL');
    }
    return result;
  });
  console.log(JSON.stringify(outcome));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
