import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { env } from '../../config/env.config';
import { AiExecutionAuthorization } from '../../ai/security/ai-execution-authorization';
import type { AIProvider } from '../../ai/core/types';
import { AiExecutionDispatchRepository } from '../../services/ai/ai-execution-dispatch.repository';
import { AiExecutionWorker } from '../../services/ai/ai-execution-worker';
import type { PrismaService } from '../../services/prisma.service';
import { migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8D.3B - durable AI admission and exclusive dispatch.
 *
 * Real PostgreSQL. The HTTP process only commits an intent; workers discover
 * it from rows. No `running` row ever represents unclaimed work, a second
 * worker cannot claim the same run, and a crashed lease is recovered without
 * resetting counters.
 */

const admin = new PrismaClient();
const database = `nexo_ai_dispatch_${randomUUID().replace(/-/g, '')}`;
const originalGate = env.TENANT_PRIVATE_AI_EXECUTION_ENABLED;

const backendRoot = path.resolve(__dirname, '../../..');
const childFixture = path.join(__dirname, 'helpers/ai-worker-child.ts');
const temp = mkdtempSync(path.join(os.tmpdir(), 'nexo-ai-worker-mp-'));

interface ChildResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runChild(options: Record<string, unknown>): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', childFixture, JSON.stringify(options)],
      {
        cwd: backendRoot,
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          NEXO_POSTGRES_DISPOSABLE: '0',
          TENANT_PRIVATE_AI_EXECUTION_ENABLED: 'true',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

function childJson(result: ChildResult): Record<string, unknown> {
  const line = result.stdout.trim().split('\n').filter(Boolean).at(-1);
  if (!line) throw new Error(`child produced no JSON: ${result.stderr}`);
  return JSON.parse(line) as Record<string, unknown>;
}

async function waitForFile(file: string, timeoutMs = 30_000): Promise<void> {
  const started = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

let db: PrismaClient;
let databaseUrl: string;
let authorization: AiExecutionAuthorization;
let dispatch: AiExecutionDispatchRepository;
let tenantId: string;
let actorUserId: string;
let graph: {
  conversationId: string;
  citizenId: string;
  lineId: string;
  agentId: string;
  topicId: string;
  promptId: string;
  promptContent: string;
  messageIds: string[];
};

const providerCalls: string[] = [];
let providerDelayMs = 0;
let providerShrinksLease = false;

function fakeProviderFactory() {
  const provider: AIProvider = {
    generate: async (input) => {
      providerCalls.push(String(input.messages.at(-1)?.content ?? ''));
      if (providerShrinksLease) {
        // Simulates a long call that outlives the original lease. Only the
        // heartbeat can keep the run alive; the deadline is never extended.
        await db.$executeRaw`
          UPDATE ai_runs SET lease_until = clock_timestamp() + interval '300 milliseconds'
          WHERE id = (
            SELECT id FROM ai_runs WHERE status = 'running'
            ORDER BY created_at DESC LIMIT 1
          )`;
      }
      if (providerDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, providerDelayMs));
      }
      return { text: 'Fake model answer', toolCalls: [], raw: {} };
    },
  };
  return { create: () => provider };
}

async function makeAdmission(index: number, deadlineAt?: Date) {
  const messageId = graph.messageIds[index]!;
  const run = await authorization.admit({
    conversationId: graph.conversationId,
    citizenId: graph.citizenId,
    communicationLineId: graph.lineId,
    agentId: graph.agentId,
    topicId: graph.topicId,
    promptId: graph.promptId,
    sourceMessageId: messageId,
    agent: {
      id: graph.agentId,
      name: 'Tenant agent',
      provider: 'openai',
      model: 'fake',
    },
    topic: {
      topicId: graph.topicId,
      topicSlug: 'dispatch',
      promptId: graph.promptId,
      promptContent: graph.promptContent,
    },
    principal: { kind: 'human_initiated', actorUserId },
    correlationId: randomUUID(),
    maxIterations: 4,
    maxToolCalls: 2,
    ...(deadlineAt ? { deadlineAt } : {}),
  });
  if (!run || run.kind === 'replay' || run.kind === 'admitted') {
    throw new Error(`expected a queued admission, got ${run?.kind ?? 'undefined'}`);
  }
  return run.executionId;
}

function worker(
  key: string,
  options: { heartbeatEnabled?: boolean; heartbeatIntervalMs?: number } = {},
) {
  return new AiExecutionWorker({
    prisma: db as PrismaService,
    authorization,
    providerFactory: fakeProviderFactory(),
    workerId: `worker-${key}`,
    leaseSeconds: 5,
    ...options,
  });
}

let toolId: string;

beforeAll(async () => {
  env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = true;
  const url = await migrateIsolatedDatabase(admin, database);
  databaseUrl = url.toString();
  db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  authorization = new AiExecutionAuthorization(db as PrismaService);
  dispatch = new AiExecutionDispatchRepository(db as PrismaService);

  const tenant = await db.tenant.create({
    data: {
      name: 'Dispatch tenant',
      slug: `dispatch-${randomUUID()}`,
      contactEmail: `dispatch-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  tenantId = tenant.id;
  const user = await db.user.create({
    data: {
      email: `dispatch-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: 'dispatch actor',
      isActive: true,
    },
  });
  actorUserId = user.id;
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId: user.id, status: 'active', joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: 'dispatch-role', slug: `dispatch-role-${randomUUID()}` },
  });
  for (const slug of ['tenant.workspace.read', 'tenant.ai.execution']) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
  await db.tenantCapability.create({
    data: {
      tenantId,
      capability: 'ai_execution',
      enabled: true,
      enabledAt: new Date(),
      enabledBy: user.id,
    },
  });

  const suffix = randomUUID().replace(/-/g, '');
  const agent = await db.aiAgent.create({
    data: {
      slug: `agent-${suffix}`,
      name: 'Tenant agent',
      provider: 'openai',
      model: 'fake',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  const topic = await db.aiTopic.create({
    data: { slug: `topic-${suffix}`, name: 'Tenant topic', ownerScope: 'tenant', tenantId },
  });
  const prompt = await db.aiPrompt.create({
    data: {
      name: 'Tenant prompt',
      topicId: topic.id,
      content: 'Answer the tenant contact',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  await db.aiAgentTopic.create({
    data: { agentId: agent.id, topicId: topic.id, promptId: prompt.id, isDefault: true },
  });
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      externalIdentifier: `line-${suffix}`,
      displayName: 'Tenant line',
      agentId: agent.id,
      aiEnabled: true,
      isDefault: true,
    },
  });
  const citizen = await db.citizen.create({
    data: {
      tenantId,
      phone: `+52${suffix.replace(/\D/g, '').slice(0, 10)}`,
      name: 'Tenant contact',
    },
  });
  const conversation = await db.conversation.create({
    data: {
      tenantId,
      citizenId: citizen.id,
      communicationLineId: line.id,
      meta: { create: { tenantId, communicationLineId: line.id } },
    },
  });
  const messageIds: string[] = [];
  for (let index = 0; index < 32; index += 1) {
    const message = await db.message.create({
      data: {
        conversationId: conversation.id,
        tenantId,
        direction: 'inbound',
        body: `dispatch message ${index}`,
      },
    });
    messageIds.push(message.id);
  }
  const tool = await db.aiTool.create({
    data: {
      name: `tool-${suffix}`,
      description: 'synthetic dispatch tool',
      kind: 'internal',
      internalKey: 'validateNeighborhood',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  toolId = tool.id;
  graph = {
    conversationId: conversation.id,
    citizenId: citizen.id,
    lineId: line.id,
    agentId: agent.id,
    topicId: topic.id,
    promptId: prompt.id,
    promptContent: prompt.content,
    messageIds,
  };
}, 180_000);

afterAll(async () => {
  rmSync(temp, { recursive: true, force: true });
  env.TENANT_PRIVATE_AI_EXECUTION_ENABLED = originalGate;
  await db?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
    );
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.$disconnect();
  }
});

describe('durable AI dispatch', () => {
  // Each scenario starts from no claimable or claimed residue of the previous
  // one; the tests share one migrated database for speed.
  beforeEach(async () => {
    await db.$executeRaw`
      UPDATE ai_runs SET status = 'skipped', stop_reason = 'test_cleanup',
        finished_at = clock_timestamp()
      WHERE status = 'pending'`;
    await db.$executeRaw`
      UPDATE ai_runs SET status = 'failed', stop_reason = 'test_cleanup',
        finished_at = clock_timestamp()
      WHERE status = 'running'`;
  });

  it('admits a pending run with no lease and no attempt token', async () => {
    const runId = await makeAdmission(0);
    const run = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe('pending');
    expect(run.attemptToken).toBeNull();
    expect(run.leaseUntil).toBeNull();
    expect(run.dispatchAttempts).toBe(0);
  });

  it('grants one exclusive claim to concurrent workers', async () => {
    const runId = await makeAdmission(1);
    const [first, second] = await Promise.all([
      dispatch.claimNext({ leaseSeconds: 30 }),
      dispatch.claimNext({ leaseSeconds: 30 }),
    ]);
    const claimed = [first, second].filter((entry) => entry !== null);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]!.runId).toBe(runId);
    const run = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe('running');
    expect(run.dispatchAttempts).toBe(1);
    expect(run.attemptToken).not.toBeNull();
  });

  it('executes a claimed run end to end and persists the model answer', async () => {
    const runId = await makeAdmission(2);
    const outcome = await worker('a').runOnce();
    expect(outcome).toMatchObject({ kind: 'completed', runId });
    const run = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe('completed');
    expect(run.modelResponse).toBe('Fake model answer');
    expect(run.steps).toBe(1);
    expect(providerCalls.at(-1)).toBe('dispatch message 2');
    expect((await worker('a').runOnce()).kind).toBe('idle');
  });

  it('replays the same source message instead of admitting twice', async () => {
    const first = await makeAdmission(3);
    const replay = await authorization.admit({
      conversationId: graph.conversationId,
      citizenId: graph.citizenId,
      communicationLineId: graph.lineId,
      agentId: graph.agentId,
      topicId: graph.topicId,
      promptId: graph.promptId,
      sourceMessageId: graph.messageIds[3]!,
      agent: { id: graph.agentId, name: 'Tenant agent', provider: 'openai', model: 'fake' },
      topic: {
        topicId: graph.topicId,
        topicSlug: 'dispatch',
        promptId: graph.promptId,
        promptContent: graph.promptContent,
      },
      principal: { kind: 'human_initiated', actorUserId },
      correlationId: randomUUID(),
      maxIterations: 4,
      maxToolCalls: 2,
    });
    expect(replay).toMatchObject({ kind: 'replay', executionId: first });
    expect(await db.aiRun.count({ where: { sourceMessageId: graph.messageIds[3]! } })).toBe(1);
  });

  it('recovers an expired lease into pending without resetting counters', async () => {
    const runId = await makeAdmission(4);
    const claim = await dispatch.claimNext({ leaseSeconds: 30 });
    expect(claim?.runId).toBe(runId);
    await db.$executeRaw`
      UPDATE ai_runs SET lease_until = clock_timestamp() - interval '1 second'
      WHERE id = ${runId}::uuid`;
    const recovered = await dispatch.recoverExpired();
    expect(recovered.recovered).toBe(1);
    const run = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe('pending');
    expect(run.attemptToken).toBeNull();
    expect(run.leaseUntil).toBeNull();
    expect(run.dispatchAttempts).toBe(1);
    expect((await worker('b').runOnce()).kind).toBe('completed');
  });

  it('never replays a run that already recorded a tool invocation', async () => {
    const runId = await makeAdmission(5);
    const claim = await dispatch.claimNext({ leaseSeconds: 30 });
    expect(claim?.runId).toBe(runId);
    // Evidence of an invocation: this run must never be replayed from a new
    // model answer, even if its lease expired.
    await db.$executeRaw`
      INSERT INTO ai_tool_calls (id, run_id, tool_id, tool_name)
      SELECT ${randomUUID()}::uuid, ${runId}::uuid, id, name
      FROM ai_tools WHERE id = ${toolId}::uuid`;
    await db.$executeRaw`
      UPDATE ai_runs SET lease_until = clock_timestamp() - interval '1 second'
      WHERE id = ${runId}::uuid`;
    const recovered = await dispatch.recoverExpired();
    expect(recovered.failed).toBe(1);
    const run = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe('failed');
    expect(run.stopReason).toBe('attempt_uncertain');
  });

  it('cancels a pending admission and never executes it', async () => {
    const runId = await makeAdmission(6);
    expect(await authorization.cancelPending(runId, actorUserId, tenantId)).toBe(true);
    const run = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe('skipped');
    expect(run.stopReason).toBe('cancelled');
    expect((await worker('c').runOnce()).kind).toBe('idle');
  });

  it('renews the lease during a long call and fences a worker without heartbeat', async () => {
    providerDelayMs = 800;
    providerShrinksLease = true;
    try {
      const withHeartbeat = await makeAdmission(8);
      expect(
        await worker('hb', { heartbeatIntervalMs: 100 }).runOnce(),
      ).toMatchObject({ kind: 'completed', runId: withHeartbeat });
      const completed = await db.aiRun.findUniqueOrThrow({ where: { id: withHeartbeat } });
      expect(completed.status).toBe('completed');
      // The renewal never moved the absolute deadline.
      expect(completed.deadline!.getTime()).toBeGreaterThan(Date.now());

      const withoutHeartbeat = await makeAdmission(9);
      expect(
        await worker('no-hb', { heartbeatEnabled: false }).runOnce(),
      ).toMatchObject({ kind: 'failed', runId: withoutHeartbeat, reason: 'lease_lost' });
      const abandoned = await db.aiRun.findUniqueOrThrow({ where: { id: withoutHeartbeat } });
      expect(abandoned.status).not.toBe('completed');
    } finally {
      providerDelayMs = 0;
      providerShrinksLease = false;
    }
  });

  it('claims exclusively across two independent worker processes', async () => {
    const runId = await makeAdmission(10);
    const [first, second] = await Promise.all([
      runChild({ mode: 'run', leaseSeconds: 5 }),
      runChild({ mode: 'run', leaseSeconds: 5 }),
    ]);
    const outcomes = [childJson(first), childJson(second)].map(
      (entry) => (entry.outcome as { kind: string }).kind,
    );
    expect(outcomes.sort()).toEqual(['completed', 'idle']);
    expect((await db.aiRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe('completed');
    expect(first.code).toBe(0);
    expect(second.code).toBe(0);
  }, 60_000);

  it('recovers a run whose process crashed after the claim', async () => {
    const runId = await makeAdmission(11);
    const readyFile = path.join(temp, `claim-${runId}.json`);
    const crashed = await runChild({ mode: 'claim-crash', leaseSeconds: 5, readyFile });
    expect(crashed.code).toBe(1);
    expect(JSON.parse(readFileSync(readyFile, 'utf8')).runId).toBe(runId);
    expect((await db.aiRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe('running');

    await db.$executeRaw`
      UPDATE ai_runs SET lease_until = created_at + interval '1 millisecond'
      WHERE id = ${runId}::uuid`;
    const recovered = await runChild({ mode: 'recover' });
    expect(childJson(recovered)).toMatchObject({ recovered: { recovered: 1 } });
    const restarted = await runChild({ mode: 'run', leaseSeconds: 5 });
    expect(childJson(restarted)).toMatchObject({ outcome: { kind: 'completed', runId } });
  }, 90_000);

  it('keeps a lease alive during a long call and blocks a second worker', async () => {
    const runId = await makeAdmission(12);
    const readyFile = path.join(temp, `ready-${runId}`);
    const goFile = path.join(temp, `go-${runId}`);
    const long = runChild({
      mode: 'barrier-run',
      leaseSeconds: 3,
      heartbeatIntervalMs: 400,
      readyFile,
      goFile,
      barrierTimeoutMs: 20_000,
    });
    await waitForFile(readyFile);
    const second = await runChild({ mode: 'run', leaseSeconds: 3 });
    expect(childJson(second)).toMatchObject({ outcome: { kind: 'idle' } });
    writeFileSync(goFile, 'go');
    expect(childJson(await long)).toMatchObject({ outcome: { kind: 'completed', runId } });
  }, 90_000);

  it('stops renewing when the worker is killed and recovers after the lease', async () => {
    const runId = await makeAdmission(13);
    const readyFile = path.join(temp, `kill-ready-${runId}`);
    const goFile = path.join(temp, `kill-go-${runId}`);
    const pending = runChild({
      mode: 'barrier-run',
      leaseSeconds: 2,
      heartbeatIntervalMs: 300,
      readyFile,
      goFile,
      barrierTimeoutMs: 20_000,
    });
    await waitForFile(readyFile);
    const pid = Number(readFileSync(readyFile, 'utf8'));
    process.kill(pid, 'SIGKILL');
    await pending;
    // Wait for the observable lease expiry instead of assuming a fixed delay.
    const waitUntil = Date.now() + 15_000;
    while (Date.now() < waitUntil) {
      const row = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
      if (!row.leaseUntil || row.leaseUntil.getTime() <= Date.now()) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const restarted = await runChild({ mode: 'run', leaseSeconds: 3 });
    expect(childJson(restarted)).toMatchObject({ outcome: { kind: 'completed', runId } });
  }, 90_000);

  it('fences a late worker: no renewal and no tool invocation', async () => {
    const runId = await makeAdmission(14);
    const late = await runChild({ mode: 'late-tool', leaseSeconds: 2 });
    expect(childJson(late)).toMatchObject({ renewed: false });
    expect(childJson(late).invoked).toMatchObject({ error: 'AI_TOOL_DENIED' });
    await runChild({ mode: 'recover' });
    const restarted = await runChild({ mode: 'run', leaseSeconds: 3 });
    expect(childJson(restarted)).toMatchObject({ outcome: { kind: 'completed', runId } });
  }, 90_000);

  it('stops a long call when the run is cancelled', async () => {
    const runId = await makeAdmission(15);
    const readyFile = path.join(temp, `cancel-ready-${runId}`);
    const goFile = path.join(temp, `cancel-go-${runId}`);
    const long = runChild({
      mode: 'barrier-run',
      leaseSeconds: 3,
      heartbeatIntervalMs: 300,
      readyFile,
      goFile,
      barrierTimeoutMs: 20_000,
    });
    await waitForFile(readyFile);
    await db.$executeRaw`
      UPDATE ai_runs SET status = 'skipped', stop_reason = 'cancelled', finished_at = clock_timestamp()
      WHERE id = ${runId}::uuid AND status = 'running'`;
    writeFileSync(goFile, 'go');
    expect(childJson(await long)).toMatchObject({ outcome: { kind: 'failed' } });
    const run = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe('skipped');
    expect(run.modelResponse).toBeNull();
  }, 90_000);

  it('does not let a heartbeat restore revoked authority', async () => {
    const runId = await makeAdmission(16);
    const readyFile = path.join(temp, `revoke-ready-${runId}`);
    const goFile = path.join(temp, `revoke-go-${runId}`);
    const long = runChild({
      mode: 'barrier-run',
      leaseSeconds: 3,
      heartbeatIntervalMs: 300,
      readyFile,
      goFile,
      barrierTimeoutMs: 20_000,
    });
    await waitForFile(readyFile);
    try {
      await db.tenantCapability.deleteMany({
        where: { tenantId, capability: 'ai_execution' },
      });
      writeFileSync(goFile, 'go');
      expect(childJson(await long)).toMatchObject({ outcome: { kind: 'failed' } });
      const run = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
      expect(run.status).toBe('skipped');
      expect(run.stopReason).toBe('authority_changed');
      expect(run.modelResponse).toBeNull();
    } finally {
      await db.tenantCapability.create({
        data: {
          tenantId,
          capability: 'ai_execution',
          enabled: true,
          enabledAt: new Date(),
          enabledBy: actorUserId,
        },
      });
    }
  }, 90_000);

  it('aborts at the absolute deadline even while heartbeating', async () => {
    // Spawning an independent ts-node process takes seconds (measured ~4.7 s
    // on this machine), so a 1.5 s deadline elapses before the child can even
    // reach its barrier: that races process startup, not the deadline. The
    // deadline is still absolute and the child heartbeats while it waits; the
    // test releases the barrier only after the deadline passed, so the
    // heartbeat cannot have extended it.
    const admittedDeadline = new Date(Date.now() + 20_000);
    const runId = await makeAdmission(17, admittedDeadline);
    const readyFile = path.join(temp, `deadline-ready-${runId}`);
    const goFile = path.join(temp, `deadline-go-${runId}`);
    const long = runChild({
      mode: 'barrier-run',
      leaseSeconds: 3,
      heartbeatIntervalMs: 250,
      readyFile,
      goFile,
      barrierTimeoutMs: 40_000,
    });
    await waitForFile(readyFile);
    const untilDeadline = admittedDeadline.getTime() - Date.now() + 250;
    if (untilDeadline > 0) {
      await new Promise((resolve) => setTimeout(resolve, untilDeadline));
    }
    writeFileSync(goFile, 'go');
    expect(childJson(await long)).toMatchObject({ outcome: { kind: 'failed' } });
    const run = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).not.toBe('completed');
    expect(run.deadline!.getTime()).toBe(admittedDeadline.getTime());
  }, 90_000);

  it('fails a pending run whose deadline passed', async () => {
    const runId = await makeAdmission(7, new Date(Date.now() + 80));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const expired = await dispatch.expireDeadlines();
    expect(expired).toBeGreaterThanOrEqual(1);
    const run = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe('failed');
    expect(run.stopReason).toBe('deadline_exceeded');
  });
});
