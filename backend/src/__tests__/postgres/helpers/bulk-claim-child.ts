/**
 * Child process for the bulk multiprocess suite (2.7G).
 *
 * It is a real, independent Node.js process with its own Prisma connection:
 * two instances of this script are two processes, not two objects in one.
 *
 * Usage: node -r ts-node/register/transpile-only bulk-claim-child.ts '<json>'
 *  - { mode: 'claim', limit }
 *  - { mode: 'fence', tenantId, readyFile, goFile }
 * The last stdout line is a JSON result.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { ConversationBulkRepository } from '../../../repositories/conversation-bulk.repository';
import { infrastructureBulkScope, verifiedTenantBulkScope } from '../../../repositories/bulk-scope';

interface Options {
  mode: 'claim' | 'fence';
  limit?: number;
  tenantId?: string;
  readyFile?: string;
  goFile?: string;
}

const options = JSON.parse(process.argv[2] ?? '{}') as Options;
const prisma = new PrismaClient();

async function waitFor(file: string, timeoutMs = 30_000): Promise<void> {
  const started = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function main(): Promise<void> {
  const infrastructure = new ConversationBulkRepository(
    prisma as never,
    infrastructureBulkScope('bulk.claim'),
  );

  if (options.mode === 'claim') {
    const claimed = await infrastructure.claimTenantItems(options.limit ?? 5);
    console.log(JSON.stringify({ pid: process.pid, ids: claimed.map((row) => row.id) }));
    return;
  }

  const execute = new ConversationBulkRepository(
    prisma as never,
    verifiedTenantBulkScope(options.tenantId!, 'bulk.execute', 'execute'),
  );
  const [claim] = await infrastructure.claimTenantItems(1);
  writeFileSync(
    options.readyFile!,
    JSON.stringify({ id: claim.id, attemptToken: claim.attemptToken }),
  );
  await waitFor(options.goFile!);
  const fenced = await execute.finishItem({
    itemId: claim.id,
    attemptToken: claim.attemptToken,
    status: 'succeeded',
  });
  console.log(JSON.stringify({ pid: process.pid, fenced }));
}

main()
  .catch((error: unknown) => {
    console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
