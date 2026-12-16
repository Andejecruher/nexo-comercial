import { afterAll, afterEach, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import crypto, { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import express, { type Application } from 'express';
import request from 'supertest';
import { env } from '../../config/env.config';
import { errorHandler } from '../../middlewares/errorHandler';
import { MessageRepository } from '../../repositories/message.repository';
import { infrastructureMessagingScope } from '../../repositories/messaging-scope';
import { historicalPlatformTicketScope } from '../../repositories/ticket-scope';
import {
  TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { createWebhookRouter } from '../../routes/webhook.routes';
import { WebhookController } from '../../controllers/webhook.controller';
import { InboundIngestionService } from '../../services/ingress/inbound-ingestion.service';
import { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';
import { TicketService } from '../../services/tickets/ticket.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { WebhookParserService } from '../../services/whatsapp/webhook-parser.service';
import { WorkflowExecutionRepository } from '../../services/workflows/workflow-execution.repository';
import { WorkflowExecutionRunner } from '../../services/workflows/workflow-execution.runner';
import { tenantWorkflowExecutionScope } from '../../services/workflows/workflow-execution.scope';
import {
  validateWorkflowGraph,
  workflowDigest,
} from '../../services/workflows/workflow-graph.validator';
import { InboundWorkflowEventProducer } from '../../services/workflows/inbound-workflow-event.producer';
import { recordWorkflowEventInTransaction } from '../../services/workflows/workflow-event.record';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8E.1 - authenticated inbound event producer, conversational resource
 * binding and authorized resume, against real PostgreSQL.
 *
 * Every message enters through the real signed webhook (HMAC per line) and the
 * real ingestion service. The work graph is a plain wait → finish DAG: no AI
 * step is involved, so any AiRun would be an unauthorized side effect.
 */

const admin = new PrismaClient();
const database = `nexo_inbound_resume_${randomUUID().replace(/-/g, '')}`;
const backendRoot = path.resolve(__dirname, '../../..');
const producerChild = path.join(__dirname, 'helpers/inbound-producer-child.ts');
const START = TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG;
const READ = TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG;
const CANCEL = TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG;

const INPUT_SCHEMA = {
  type: 'object',
  properties: { sourceMessageId: { type: 'string' }, text: { type: 'string' } },
  required: ['sourceMessageId'],
  additionalProperties: false,
};
const WAIT_SCHEMA = {
  type: 'object',
  properties: {
    messageId: { type: 'string', maxLength: 64 },
    text: { type: 'string', maxLength: 1000 },
  },
  required: ['text'],
  additionalProperties: false,
};
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false,
};

let db: PrismaClient;
let databaseUrl: string;
let app: Application;
let ingestion: InboundIngestionService;
let repo: WorkflowExecutionRepository;
let runner: WorkflowExecutionRunner;
let producer: InboundWorkflowEventProducer;

interface Line {
  id: string;
  externalIdentifier: string;
  secret: string;
}
interface Actor {
  id: string;
}
const tenants: Record<string, string> = {};
const actors: Record<string, Actor> = {};
const lines: Record<string, Line> = {};
const openExecutions: string[] = [];

function enableCapability(tenantId: string, capability: string, actor: string) {
  return db.tenantCapability.upsert({
    where: { tenantId_capability: { tenantId, capability: capability as never } },
    create: {
      tenantId,
      capability: capability as never,
      enabled: true,
      enabledAt: new Date(),
      enabledBy: actor,
    },
    update: { enabled: true, enabledAt: new Date(), enabledBy: actor },
  });
}

async function makeTenant(key: string): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name: key,
      slug: `${key}-${randomUUID()}`,
      contactEmail: `${key}-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  tenants[key] = tenant.id;
  return tenant.id;
}

async function makeUser(key: string): Promise<Actor> {
  const user = await db.user.create({
    data: {
      email: `${key}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  actors[key] = { id: user.id };
  return actors[key]!;
}

async function grant(tenantId: string, userId: string, slugs: string[]): Promise<void> {
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId, status: 'active', joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: `role-${randomUUID().slice(0, 8)}`, slug: `role-${randomUUID()}` },
  });
  for (const slug of slugs) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
}

async function makeLine(tenantId: string, key: string): Promise<Line> {
  // The provider identifier is a numeric external id, as Meta sends it.
  const externalIdentifier = String(
    100_000_000_000 + Math.floor(Math.random() * 800_000_000_000),
  );
  const row = await db.communicationLine.create({
    data: {
      tenantId,
      displayName: key,
      externalIdentifier,
      whatsappPhoneNumberId: externalIdentifier,
      whatsappAppSecret: `secret-${key}-${randomUUID()}`,
      isActive: true,
    },
  });
  const line = { id: row.id, externalIdentifier, secret: row.whatsappAppSecret! };
  lines[key] = line;
  return line;
}

function webhookBody(
  line: Line,
  phone: string,
  wamid: string,
  options: {
    text?: string;
    type?: 'text' | 'image';
    metadata?: Record<string, unknown>;
    from?: string;
  } = {},
): string {
  const type = options.type ?? 'text';
  const message =
    type === 'text'
      ? {
          from: options.from ?? phone,
          id: wamid,
          timestamp: String(Math.floor(Date.now() / 1000)),
          type: 'text',
          text: { body: options.text ?? 'hola' },
        }
      : {
          from: options.from ?? phone,
          id: wamid,
          timestamp: String(Math.floor(Date.now() / 1000)),
          type: 'image',
          image: { id: `media-${randomUUID()}`, mime_type: 'image/jpeg' },
        };
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '1234567890',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: line.externalIdentifier,
                phone_number_id: line.externalIdentifier,
                ...(options.metadata ?? {}),
              },
              contacts: [{ profile: { name: 'Synthetic' }, wa_id: phone }],
              messages: [message],
            },
          },
        ],
      },
    ],
  });
}

function sign(body: string, secret: string): string {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
}

async function sendWebhook(
  body: string,
  signature: string | undefined,
) {
  const pending = request(app).post('/webhook').set('Content-Type', 'application/json');
  if (signature) pending.set('X-Hub-Signature-256', signature);
  return pending.send(body);
}

async function sendMessage(
  line: Line,
  phone: string,
  wamid: string,
  options: Parameters<typeof webhookBody>[3] = {},
) {
  const body = webhookBody(line, phone, wamid, options);
  return sendWebhook(body, sign(body, line.secret));
}

interface ChildOutcome {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/** Spawns a real independent Node process with its own Prisma connection. */
function spawnProducerChild(options: Record<string, unknown>): {
  child: ChildProcess;
  done: Promise<ChildOutcome>;
} {
  const child = spawn(
    process.execPath,
    ['-r', 'ts-node/register/transpile-only', producerChild, JSON.stringify(options)],
    {
      cwd: backendRoot,
      env: {
        ...process.env,
        NEXO_POSTGRES_DISPOSABLE: '0',
        DATABASE_URL: databaseUrl,
        WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED: 'true',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout!.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr!.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const done = new Promise<ChildOutcome>((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  return { child, done };
}

function lastJson<T>(stdout: string): T {
  const line = stdout
    .trim()
    .split('\n')
    .filter((entry) => entry.startsWith('{'))
    .pop();
  if (!line) throw new Error(`no JSON result in: ${stdout}`);
  return JSON.parse(line) as T;
}

function waitGraph(options: { timeoutSeconds?: number; inputSchema?: unknown } = {}) {
  return {
    start: 'entry',
    steps: [
      { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
      {
        id: 'ask',
        type: 'wait_for_event',
        dependsOn: ['entry'],
        config: {
          eventType: 'conversation.message_received',
          timeoutSeconds: options.timeoutSeconds ?? 120,
          inputSchema: options.inputSchema ?? WAIT_SCHEMA,
        },
      },
      {
        id: 'after',
        type: 'transform_data',
        dependsOn: ['ask'],
        config: { operations: [{ op: 'copy', from: 'steps.ask.text', target: 'result.answer' }] },
      },
      {
        id: 'done',
        type: 'finish',
        dependsOn: ['after'],
        config: { outputPath: 'steps.after.result' },
      },
    ],
  };
}

async function createWorkflow(
  tenantId: string,
  creatorUserId: string,
  graph: unknown,
): Promise<{ definitionId: string; versionId: string }> {
  const validation = validateWorkflowGraph(graph);
  if (!validation.ok) throw new Error(`invalid fixture graph: ${validation.issues.join(', ')}`);
  const digest = workflowDigest({
    graph: validation.graph,
    inputSchema: INPUT_SCHEMA,
    outputSchema: OUTPUT_SCHEMA,
    references: validation.references,
  });
  const definition = await db.workflowDefinition.create({
    data: {
      tenantId,
      name: `Workflow ${randomUUID().slice(0, 8)}`,
      slug: `wf-${randomUUID()}`,
      createdByUserId: creatorUserId,
    },
  });
  const version = await db.workflowVersion.create({
    data: {
      tenantId,
      definitionId: definition.id,
      version: 1,
      status: 'published',
      graph: validation.graph as never,
      inputSchema: INPUT_SCHEMA as never,
      outputSchema: OUTPUT_SCHEMA as never,
      references: validation.references as never,
      digest,
      createdByUserId: creatorUserId,
      publishedAt: new Date(),
      publishedByUserId: creatorUserId,
    },
  });
  await db.workflowDefinition.update({
    where: { id: definition.id },
    data: { publishedVersionId: version.id },
  });
  return { definitionId: definition.id, versionId: version.id };
}

function startScope(tenantId: string, userId: string) {
  return tenantWorkflowExecutionScope(
    {
      kind: 'tenant',
      tenantId,
      userId,
      permissions: [START, READ, CANCEL],
      capabilities: { workflowsExecution: true },
    } as never,
    'start',
  );
}

async function admit(
  tenantId: string,
  userId: string,
  definitionId: string,
  sourceMessageId: string,
): Promise<string> {
  const { execution } = await repo.admit(startScope(tenantId, userId), {
    definitionId,
    input: { sourceMessageId },
    idempotencyKey: `start-${randomUUID()}`,
  });
  openExecutions.push(execution.id);
  return execution.id;
}

async function suspend(executionId: string): Promise<void> {
  await runner.runUntilIdle(50);
  const wait = await db.workflowWait.findFirst({ where: { executionId, status: 'waiting' } });
  if (!wait) throw new Error('expected the execution to suspend on a wait');
}

interface WaitingSetup {
  tenantId: string;
  line: Line;
  phone: string;
  conversationId: string;
  sourceMessageId: string;
  executionId: string;
  waitId: string;
}

async function setupWaiting(
  tenantKey: 'A' | 'B',
  lineKey: string,
  options: { graph?: unknown; phone?: string } = {},
): Promise<WaitingSetup> {
  const tenantId = tenants[tenantKey]!;
  const line = lines[lineKey]!;
  const phone = options.phone ?? `521${String(Date.now()).slice(-8)}${Math.floor(Math.random() * 99)}`;
  const firstWamid = `wamid.${randomUUID()}`;
  const first = await sendMessage(line, phone, firstWamid);
  expect(first.status).toBe(200);
  const inbox = await db.inboxEvent.findUniqueOrThrow({ where: { wamid: firstWamid } });
  const sourceMessageId = inbox.messageId!;
  const conversation = await db.message
    .findUniqueOrThrow({ where: { id: sourceMessageId } })
    .then((message) => db.conversation.findUniqueOrThrow({ where: { id: message.conversationId } }));
  const workflow = await createWorkflow(tenantId, actors[`starter${tenantKey}`]!.id, options.graph ?? waitGraph());
  const executionId = await admit(tenantId, actors[`starter${tenantKey}`]!.id, workflow.definitionId, sourceMessageId);
  await suspend(executionId);
  const wait = await db.workflowWait.findFirstOrThrow({
    where: { executionId, status: 'waiting' },
  });
  return {
    tenantId,
    line,
    phone,
    conversationId: conversation.id,
    sourceMessageId,
    executionId,
    waitId: wait.id,
  };
}

afterEach(async () => {
  // Release open work without asserting runtime behavior; evidence rows are
  // terminalized (never deleted, the database forbids it).
  for (const executionId of openExecutions.splice(0)) {
    await db.$executeRaw`
      UPDATE workflow_waits SET status = 'cancelled', stop_reason = 'test_cleanup',
        updated_at = clock_timestamp()
      WHERE execution_id = ${executionId}::uuid AND status = 'waiting'`;
    await db.$executeRaw`
      UPDATE workflow_step_attempts SET status = 'abandoned', finished_at = clock_timestamp()
      WHERE execution_id = ${executionId}::uuid AND status = 'running'`;
    await db.$executeRaw`
      UPDATE workflow_step_executions SET status = 'cancelled', finished_at = clock_timestamp()
      WHERE execution_id = ${executionId}::uuid
        AND status IN ('pending', 'ready', 'running', 'waiting')`;
    await db.$executeRaw`
      UPDATE workflow_executions SET status = 'cancelled', finished_at = clock_timestamp()
      WHERE id = ${executionId}::uuid AND status IN ('pending', 'running')`;
  }
});

beforeAll(async () => {
  env.TENANT_WORKFLOW_EXECUTION_ENABLED = true;
  env.WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED = true;
  const url = await migrateIsolatedDatabase(admin, database);
  databaseUrl = url.toString();
  db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  repo = new WorkflowExecutionRepository(db as PrismaService);
  runner = new WorkflowExecutionRunner(repo, {
    workerId: 'worker-inbound-resume',
    leaseSeconds: 60,
    executionEnabled: () => true,
    runningStepsPerTenant: 5,
  });
  producer = new InboundWorkflowEventProducer();

  await makeTenant('A');
  await makeTenant('B');
  await makeUser('starterA');
  await makeUser('starterB');
  await grant(tenants.A!, actors.starterA!.id, [START, READ, CANCEL]);
  await grant(tenants.B!, actors.starterB!.id, [START, READ, CANCEL]);
  await enableCapability(tenants.A!, 'workflows_execution', actors.starterA!.id);
  await enableCapability(tenants.B!, 'workflows_execution', actors.starterB!.id);
  await enableCapability(tenants.A!, 'messaging_inbound', actors.starterA!.id);
  await enableCapability(tenants.B!, 'messaging_inbound', actors.starterB!.id);
  await makeLine(tenants.A!, 'A1');
  await makeLine(tenants.A!, 'A2');
  await makeLine(tenants.B!, 'B1');

  const capabilities = new TenantCapabilityService(db as PrismaService);
  const notifier = new RealtimeNotifier(undefined, true);
  const tickets = new TicketService(
    db as never,
    historicalPlatformTicketScope('inbound-resume', 'write'),
  );
  ingestion = new InboundIngestionService(
    db as PrismaService,
    notifier,
    tickets,
    capabilities,
  );
  const controller = new WebhookController(
    db as PrismaService,
    { enqueue: async () => undefined } as never,
    new WebhookParserService(),
    new MessageRepository(db as never, infrastructureMessagingScope('inbound-resume.http')),
    undefined,
    notifier,
    ingestion,
  );
  const server = express();
  server.use(
    express.json({
      verify: (req, _res, buffer) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
      },
    }),
  );
  server.use('/webhook', createWebhookRouter(controller, db));
  server.use(errorHandler);
  app = server;
}, 300_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('authenticated inbound event producer', () => {
  it('resumes exactly the bound wait from a signed webhook without transferring authority', async () => {
    const setup = await setupWaiting('A', 'A1');
    const executionsBefore = await db.workflowExecution.count();
    const aiRunsBefore = await db.aiRun.count();
    const wamid = `wamid.${randomUUID()}`;

    const response = await sendMessage(setup.line, setup.phone, wamid, { text: 'documento 123' });
    expect(response.status).toBe(200);

    const event = await db.workflowEventInbox.findFirstOrThrow({
      where: { tenantId: setup.tenantId, externalEventId: wamid },
    });
    expect(event.producer).toBe('inbound_provider');
    expect(event.eventType).toBe('conversation.message_received');
    expect(event.resourceKind).toBe('conversation');
    expect(event.resourceId).toBe(setup.conversationId);
    expect(event.payload).toMatchObject({ text: 'documento 123' });

    expect(await repo.matchPendingEvents()).toBe(1);
    await runner.runUntilIdle(50);

    const execution = await db.workflowExecution.findUniqueOrThrow({
      where: { id: setup.executionId },
    });
    expect(execution.status).toBe('succeeded');
    expect(execution.result).toEqual({ answer: 'documento 123' });
    expect(execution.principalKind).toBe('human_initiated');
    expect(execution.triggerIdentity).toBe('manual');
    expect((await db.workflowWait.findUniqueOrThrow({ where: { id: setup.waitId } })).status).toBe(
      'consumed',
    );
    // The event never admits work or an AI run of its own.
    expect(await db.workflowExecution.count()).toBe(executionsBefore);
    expect(await db.aiRun.count()).toBe(aiRunsBefore);
  });

  it('rejects a wrong signature and a signature valid only for another line', async () => {
    const setup = await setupWaiting('A', 'A1');
    const other = lines.A2!;
    const wamid = `wamid.${randomUUID()}`;
    const body = webhookBody(setup.line, setup.phone, wamid, { text: 'forged' });

    expect((await sendWebhook(body, sign(body, 'wrong-secret'))).status).toBe(401);
    // Valid HMAC, but of the other line's secret.
    expect((await sendWebhook(body, sign(body, other.secret))).status).toBe(401);
    expect((await sendWebhook(body, undefined)).status).toBe(401);

    expect(await db.inboxEvent.count({ where: { wamid } })).toBe(0);
    expect(await db.message.count({ where: { externalMessageId: wamid } })).toBe(0);
    expect(await db.workflowEventInbox.count({ where: { externalEventId: wamid } })).toBe(0);
    expect((await db.workflowWait.findUniqueOrThrow({ where: { id: setup.waitId } })).status).toBe(
      'waiting',
    );
  });

  it('binds to the line that actually received the message, not to manipulated metadata', async () => {
    const setup = await setupWaiting('A', 'A1');
    const other = lines.A2!;
    const wamid = `wamid.${randomUUID()}`;
    // Metadata names A2 and the payload is signed by A2: a real message of A2,
    // not of the wait's line.
    const body = webhookBody(setup.line, setup.phone, wamid, {
      text: 'otra linea',
      metadata: { phone_number_id: other.externalIdentifier },
    });
    expect((await sendWebhook(body, sign(body, other.secret))).status).toBe(200);
    expect(await repo.matchPendingEvents()).toBe(0);
    expect((await db.workflowWait.findUniqueOrThrow({ where: { id: setup.waitId } })).status).toBe(
      'waiting',
    );
    const event = await db.workflowEventInbox.findFirstOrThrow({
      where: { externalEventId: wamid },
    });
    const otherInbox = await db.inboxEvent.findUniqueOrThrow({ where: { wamid } });
    const otherMessage = await db.message.findUniqueOrThrow({ where: { id: otherInbox.messageId! } });
    expect(event.resourceId).toBe(otherMessage.conversationId);
    expect(event.resourceId).not.toBe(setup.conversationId);

    // Metadata names A2 but the signature belongs to A1: rejected before any write.
    const second = `wamid.${randomUUID()}`;
    const mismatched = webhookBody(setup.line, setup.phone, second, {
      metadata: { phone_number_id: other.externalIdentifier },
    });
    expect((await sendWebhook(mismatched, sign(mismatched, setup.line.secret))).status).toBe(401);
    expect(await db.inboxEvent.count({ where: { wamid: second } })).toBe(0);
  });

  it('never turns a message id owned by another tenant into an event for this tenant', async () => {
    const setup = await setupWaiting('A', 'A1');
    const foreignWamid = `wamid.${randomUUID()}`;
    expect((await sendMessage(lines.B1!, '5215550000001', foreignWamid)).status).toBe(200);

    const body = webhookBody(setup.line, setup.phone, foreignWamid, { text: 'ajeno' });
    const response = await sendWebhook(body, sign(body, setup.line.secret));
    expect(response.status).toBe(500);

    expect(
      await db.workflowEventInbox.count({
        where: { tenantId: setup.tenantId, externalEventId: foreignWamid },
      }),
    ).toBe(0);
    expect((await db.workflowWait.findUniqueOrThrow({ where: { id: setup.waitId } })).status).toBe(
      'waiting',
    );
  });

  it('ignores a tenantId supplied by the webhook payload', async () => {
    const setup = await setupWaiting('A', 'A1');
    const wamid = `wamid.${randomUUID()}`;
    const response = await sendMessage(setup.line, setup.phone, wamid, {
      text: 'con tenant falso',
      metadata: { tenantId: tenants.B!, tenant_id: tenants.B! },
    });
    expect(response.status).toBe(200);
    const event = await db.workflowEventInbox.findFirstOrThrow({
      where: { externalEventId: wamid },
    });
    expect(event.tenantId).toBe(setup.tenantId);
    expect(event.resourceId).toBe(setup.conversationId);
    expect(await repo.matchPendingEvents()).toBe(1);
  });

  it('rejects an event reconstructed from an incompatible line', async () => {
    const setup = await setupWaiting('A', 'A1');
    const otherWamid = `wamid.${randomUUID()}`;
    expect((await sendMessage(lines.A2!, setup.phone, otherWamid, { text: 'en A2' })).status).toBe(
      200,
    );
    const otherInbox = await db.inboxEvent.findUniqueOrThrow({ where: { wamid: otherWamid } });
    const before = await db.workflowEventInbox.count({ where: { externalEventId: otherWamid } });

    const outcome = await db.$transaction((tx) =>
      producer.produceFromPersistedMessage(tx, {
        inboxEventId: otherInbox.id,
        messageId: setup.sourceMessageId,
      }),
    );
    expect(outcome.kind).toBe('invalid');
    expect(await db.workflowEventInbox.count({ where: { externalEventId: otherWamid } })).toBe(
      before,
    );
    expect(
      await db.workflowEventInbox.count({
        where: { resourceId: setup.conversationId, externalEventId: otherWamid },
      }),
    ).toBe(0);
  });

  it('is idempotent for a replayed webhook and an incompatible external id', async () => {
    const setup = await setupWaiting('A', 'A1');
    const wamid = `wamid.${randomUUID()}`;
    expect((await sendMessage(setup.line, setup.phone, wamid, { text: 'una vez' })).status).toBe(200);
    expect((await sendMessage(setup.line, setup.phone, wamid, { text: 'otra vez' })).status).toBe(200);
    expect(
      await db.workflowEventInbox.count({ where: { externalEventId: wamid } }),
    ).toBe(1);

    const incompatible = await db.$transaction((tx) =>
      recordWorkflowEventInTransaction(tx, {
        tenantId: setup.tenantId,
        eventType: 'conversation.message_received',
        resourceId: setup.conversationId,
        payload: { messageId: setup.sourceMessageId, text: 'contenido distinto' },
        externalEventId: wamid,
      }),
    );
    expect(incompatible.kind).toBe('incompatible');
  });

  it('keeps the wait waiting when the expected schema cannot be satisfied', async () => {
    const setup = await setupWaiting('A', 'A1');
    const wamid = `wamid.${randomUUID()}`;
    // An image carries no text: the projection has only messageId.
    expect((await sendMessage(setup.line, setup.phone, wamid, { type: 'image' })).status).toBe(200);
    expect(await repo.matchPendingEvents()).toBe(0);
    expect((await db.workflowWait.findUniqueOrThrow({ where: { id: setup.waitId } })).status).toBe(
      'waiting',
    );
    const event = await db.workflowEventInbox.findFirstOrThrow({
      where: { externalEventId: wamid },
    });
    expect(event.status).toBe('rejected');
    const execution = await db.workflowExecution.findUniqueOrThrow({
      where: { id: setup.executionId },
    });
    expect(['pending', 'running']).toContain(execution.status);
  });

  it('contains the event while a human owns the conversation', async () => {
    const setup = await setupWaiting('A', 'A1');
    await db.conversation.update({
      where: { id: setup.conversationId },
      data: { attendanceMode: 'human', botEnabled: false },
    });
    const wamid = `wamid.${randomUUID()}`;
    expect((await sendMessage(setup.line, setup.phone, wamid, { text: 'humano' })).status).toBe(200);
    expect(await repo.matchPendingEvents()).toBe(0);
    expect((await db.workflowWait.findUniqueOrThrow({ where: { id: setup.waitId } })).status).toBe(
      'waiting',
    );
    const event = await db.workflowEventInbox.findFirstOrThrow({
      where: { externalEventId: wamid },
    });
    expect(event.status).toBe('pending');
    const execution = await db.workflowExecution.findUniqueOrThrow({
      where: { id: setup.executionId },
    });
    expect(['pending', 'running']).toContain(execution.status);
  });

  it('never resumes an expired wait', async () => {
    const setup = await setupWaiting('A', 'A1', { graph: waitGraph({ timeoutSeconds: 1 }) });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(await repo.expireWaits()).toBeGreaterThanOrEqual(1);
    expect((await db.workflowWait.findUniqueOrThrow({ where: { id: setup.waitId } })).status).toBe(
      'expired',
    );
    const wamid = `wamid.${randomUUID()}`;
    expect((await sendMessage(setup.line, setup.phone, wamid, { text: 'tarde' })).status).toBe(200);
    expect(await repo.matchPendingEvents()).toBe(0);
    const execution = await db.workflowExecution.findUniqueOrThrow({
      where: { id: setup.executionId },
    });
    expect(execution.status).toBe('failed');
    expect(execution.stopReason).toBe('wait_expired');
  });

  it('consumes one event once with two concurrent consumers', async () => {
    const setup = await setupWaiting('A', 'A1');
    const wamid = `wamid.${randomUUID()}`;
    expect((await sendMessage(setup.line, setup.phone, wamid, { text: 'carrera' })).status).toBe(200);
    const results = await Promise.all([repo.matchPendingEvents(), repo.matchPendingEvents()]);
    expect(results[0]! + results[1]!).toBe(1);
    expect((await db.workflowWait.findUniqueOrThrow({ where: { id: setup.waitId } })).status).toBe(
      'consumed',
    );
    const event = await db.workflowEventInbox.findFirstOrThrow({
      where: { externalEventId: wamid },
    });
    expect(event.status).toBe('consumed');
    const step = await db.workflowStepExecution.findFirstOrThrow({
      where: { executionId: setup.executionId, stepId: 'ask' },
    });
    expect(step.status).toBe('succeeded');
    const successors = await db.workflowStepExecution.count({
      where: { executionId: setup.executionId, stepId: 'after' },
    });
    expect(successors).toBe(1);
  });

  it('does not produce an event when the production gate is closed', async () => {
    const setup = await setupWaiting('A', 'A1');
    env.WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED = false;
    try {
      const wamid = `wamid.${randomUUID()}`;
      expect((await sendMessage(setup.line, setup.phone, wamid, { text: 'sin gate' })).status).toBe(
        200,
      );
      expect(await db.workflowEventInbox.count({ where: { externalEventId: wamid } })).toBe(0);
      expect((await db.workflowWait.findUniqueOrThrow({ where: { id: setup.waitId } })).status).toBe(
        'waiting',
      );
    } finally {
      env.WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED = true;
    }
  });

  it('loses nothing when the message event commits before the wait row', async () => {
    const tenantId = tenants.A!;
    const line = lines.A1!;
    const phone = `521${String(Date.now()).slice(-8)}${Math.floor(Math.random() * 99)}`;
    const firstWamid = `wamid.${randomUUID()}`;
    expect((await sendMessage(line, phone, firstWamid)).status).toBe(200);
    const inbox = await db.inboxEvent.findUniqueOrThrow({ where: { wamid: firstWamid } });
    const workflow = await createWorkflow(tenantId, actors.starterA!.id, waitGraph());
    const executionId = await admit(tenantId, actors.starterA!.id, workflow.definitionId, inbox.messageId!);

    // Entry runs; `ask` is claimed but its wait row is not committed yet.
    await runner.runOnce();
    const claim = await repo.claimNext({
      workerId: 'racer',
      leaseSeconds: 60,
      runningStepsPerTenant: 5,
    });
    expect(claim?.stepLogicalId).toBe('ask');

    const secondWamid = `wamid.${randomUUID()}`;
    expect((await sendMessage(line, phone, secondWamid, { text: 'race' })).status).toBe(200);
    const suspended = await repo.suspendOnWait(claim!, {
      eventType: 'conversation.message_received',
      timeoutSeconds: 120,
      expectedSchema: WAIT_SCHEMA,
    });
    expect(suspended.kind).toBe('suspended');
    expect(await repo.matchPendingEvents()).toBeGreaterThanOrEqual(1);
    await runner.runUntilIdle(50);
    const execution = await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } });
    expect(execution.status).toBe('succeeded');
    expect(execution.result).toEqual({ answer: 'race' });

    // The first message occurred before the step was ever claimed: it is
    // historical evidence and is never consumed.
    const firstEvent = await db.workflowEventInbox.findFirstOrThrow({
      where: { externalEventId: firstWamid },
    });
    expect(firstEvent.status).toBe('pending');
  });

  it('revokes the wait when the original principal loses authority', async () => {
    const setup = await setupWaiting('A', 'A1');
    await db.tenantMembership.updateMany({
      where: { tenantId: setup.tenantId, userId: actors.starterA!.id },
      data: { status: 'suspended' },
    });
    try {
      const wamid = `wamid.${randomUUID()}`;
      expect((await sendMessage(setup.line, setup.phone, wamid, { text: 'revocado' })).status).toBe(
        200,
      );
      expect(await repo.matchPendingEvents()).toBe(0);
      expect((await db.workflowWait.findUniqueOrThrow({ where: { id: setup.waitId } })).status).toBe(
        'revoked',
      );
      const execution = await db.workflowExecution.findUniqueOrThrow({
        where: { id: setup.executionId },
      });
      expect(execution.status).toBe('revoked');
    } finally {
      await db.tenantMembership.updateMany({
        where: { tenantId: setup.tenantId, userId: actors.starterA!.id },
        data: { status: 'active' },
      });
    }
  });

  it('commits the inbound event atomically across a real process crash', async () => {
    // The first receipt must not produce an event, so the child is the only
    // producer of this external id.
    env.WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED = false;
    const wamid = `wamid.${randomUUID()}`;
    const phone = `521${String(Date.now()).slice(-8)}${Math.floor(Math.random() * 99)}`;
    expect((await sendMessage(lines.A1!, phone, wamid)).status).toBe(200);
    const inbox = await db.inboxEvent.findUniqueOrThrow({ where: { wamid } });
    env.WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED = true;
    expect(inbox.messageId).toBeTruthy();

    const crashed = await spawnProducerChild({
      mode: 'crash_before_commit',
      inboxEventId: inbox.id,
      messageId: inbox.messageId,
    }).done;
    expect(crashed.signal).toBe('SIGKILL');
    expect(await db.workflowEventInbox.count({ where: { externalEventId: wamid } })).toBe(0);

    const committed = await spawnProducerChild({
      mode: 'commit',
      inboxEventId: inbox.id,
      messageId: inbox.messageId,
    }).done;
    expect(committed.code).toBe(0);
    expect(lastJson<{ kind: string }>(committed.stdout).kind).toBe('recorded');
    expect(await db.workflowEventInbox.count({ where: { externalEventId: wamid } })).toBe(1);
  });
});
