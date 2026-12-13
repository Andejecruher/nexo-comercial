import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { ConversationBulkRepository } from '../../repositories/conversation-bulk.repository';
import {
  infrastructureBulkScope,
  verifiedTenantBulkScope,
} from '../../repositories/bulk-scope';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.7G.5 — genuinely multiprocess bulk evidence.
 *
 * Every participant is an independent Node process with its own Prisma
 * connection. Two instances of a class inside one process would not be
 * evidence of distributed exclusion.
 */
const admin = new PrismaClient();
const database = `nexo_bulk_mp_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let databaseUrl: string;
const backendRoot = path.resolve(__dirname, '../../..');
const childFixture = path.join(__dirname, 'helpers/bulk-claim-child.ts');
const temp = mkdtempSync(path.join(os.tmpdir(), 'nexo-bulk-mp-'));

interface ClaimResult {
  pid: number;
  ids: string[];
}
interface FenceResult {
  pid: number;
  fenced: boolean;
}

function runChild<T>(options: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', childFixture, JSON.stringify(options)],
      {
        cwd: backendRoot,
        env: { ...process.env, NEXO_POSTGRES_DISPOSABLE: '0', DATABASE_URL: databaseUrl },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`child exited ${code}: ${stderr}`));
        return;
      }
      const line = stdout
        .trim()
        .split('\n')
        .filter((entry) => entry.startsWith('{'))
        .pop();
      if (!line) {
        reject(new Error(`child produced no result: ${stdout} ${stderr}`));
        return;
      }
      resolve(JSON.parse(line) as T);
    });
  });
}

const tenantId = randomUUID();

async function createJobWithItems(count: number): Promise<{ jobId: string }> {
  const user = await db.user.create({
    data: {
      email: `bulk-mp-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      isActive: true,
    },
  });
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId: user.id, status: 'active', joinedAt: new Date() },
  });
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      externalIdentifier: `mp-line-${randomUUID()}`,
      displayName: 'mp',
      channel: 'whatsapp',
      isActive: true,
    },
  });
  const conversations: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const citizen = await db.citizen.create({
      data: { tenantId, phone: `+52155${randomUUID().replace(/\D/g, '').slice(0, 8)}` },
    });
    const conversation = await db.conversation.create({
      data: { citizenId: citizen.id, tenantId, communicationLineId: line.id },
    });
    conversations.push(conversation.id);
  }
  const job = await db.conversationBulkJob.create({
    data: {
      actorId: user.id,
      tenantId,
      membershipId: membership.id,
      requestKey: randomUUID(),
      payloadHash: 'x',
      payload: { action: 'close_tickets', conversation_ids: conversations },
      items: { create: conversations.map((conversationId) => ({ conversationId })) },
    },
  });
  return { jobId: job.id };
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  databaseUrl = url.toString();
  db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  await db.tenant.create({
    data: {
      id: tenantId,
      name: 'Bulk multiprocess',
      slug: `bulk-mp-${randomUUID().slice(0, 8)}`,
      contactEmail: `bulk-mp-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: 'active',
    },
  });
}, 60_000);

afterAll(async () => {
  rmSync(temp, { recursive: true, force: true });
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

jest.setTimeout(180_000);

it('two independent processes claim disjoint items from the same queue', async () => {
  await createJobWithItems(10);
  const [first, second] = await Promise.all([
    runChild<ClaimResult>({ mode: 'claim', limit: 5 }),
    runChild<ClaimResult>({ mode: 'claim', limit: 5 }),
  ]);
  expect(first.pid).not.toBe(second.pid);
  const union = new Set([...first.ids, ...second.ids]);
  const overlap = first.ids.filter((id) => second.ids.includes(id));
  expect(overlap).toHaveLength(0);
  expect(union.size).toBe(10);
});

it('a late writer in another process cannot finish after the attempt was reassigned', async () => {
  await createJobWithItems(1);
  const readyFile = path.join(temp, `ready-${randomUUID()}.json`);
  const goFile = path.join(temp, `go-${randomUUID()}.json`);
  const child = runChild<FenceResult>({ mode: 'fence', tenantId, readyFile, goFile });

  const deadline = Date.now() + 60_000;
  while (!existsSync(readyFile)) {
    if (Date.now() > deadline) throw new Error('child did not claim in time');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const held = JSON.parse(readFileSync(readyFile, 'utf8')) as {
    id: string;
    attemptToken: string;
  };

  // The lease expires in the parent process and the item is quarantined.
  const infrastructure = new ConversationBulkRepository(
    db as unknown as PrismaService,
    infrastructureBulkScope('bulk.claim'),
  );
  await db.conversationBulkItem.update({
    where: { id: held.id },
    data: { claimedAt: new Date(Date.now() - 600_000) },
  });
  await infrastructure.expireLeases(0);
  expect(
    (await db.conversationBulkItem.findUniqueOrThrow({ where: { id: held.id } })).status,
  ).toBe('uncertain');

  // Documented manual recovery re-queues and the parent claims a new attempt.
  await db.conversationBulkItem.update({
    where: { id: held.id },
    data: { status: 'pending', claimedAt: null, attemptToken: null },
  });
  const [reclaimed] = await infrastructure.claimTenantItems(1);
  expect(reclaimed.id).toBe(held.id);
  expect(reclaimed.attemptToken).not.toBe(held.attemptToken);

  writeFileSync(goFile, '{}');
  const late = await child;
  expect(late.fenced).toBe(false);
  expect(
    (await db.conversationBulkItem.findUniqueOrThrow({ where: { id: held.id } })).status,
  ).toBe('running');

  const execute = new ConversationBulkRepository(
    db as unknown as PrismaService,
    verifiedTenantBulkScope(tenantId, 'bulk.execute', 'execute'),
  );
  expect(
    await execute.finishItem({
      itemId: reclaimed.id,
      attemptToken: reclaimed.attemptToken,
      status: 'succeeded',
    }),
  ).toBe(true);
});
