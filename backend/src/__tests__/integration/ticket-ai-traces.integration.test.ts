import type { RequestHandler } from 'express';
import request from 'supertest';
import { TicketsController } from '../../controllers/tickets.controller';
import { requireTenantId } from '../../database/tenant-context';
import { AiTraceRepository } from '../../repositories/ai-trace.repository';
import { createTicketsRouter } from '../../routes/tickets.routes';
import { AuthorizationService } from '../../services/authorization.service';
import { createTenantResolverStub, TEST_TENANT_ID } from '../setup/tenant-stub';
import { createTestApp } from '../setup/test-app';

jest.mock('../../middlewares/jwt.middleware', () => {
  const jwtMiddleware: RequestHandler = (req, res, next) => {
    const userId = req.get('x-test-user');
    if (!userId) {
      res.sendStatus(401);
      return;
    }
    req.user = {
      id: userId,
      email: 'user@example.test',
      fullName: 'Test',
      roles: ['OPERADOR_CHAT'],
    };
    next();
  };
  return { jwtMiddleware };
});

const ticketId = '550e8400-e29b-41d4-a716-446655440001';
const url = `/tickets/${ticketId}/ai-traces`;

function setup(
  permissions: string[],
  tenantPermissions = permissions,
  traces?: Pick<AiTraceRepository, 'listTicketRuns'>,
) {
  jest
    .spyOn(AuthorizationService.prototype, 'getUserPermissionSlugs')
    .mockResolvedValue(permissions);
  const listTicketRuns = jest.fn<
    ReturnType<AiTraceRepository['listTicketRuns']>,
    [Parameters<AiTraceRepository['listTicketRuns']>[0]]
  >(async () => {
    expect(requireTenantId()).toBe(TEST_TENANT_ID);
    return { items: [], meta: { hasNextPage: false, nextCursor: undefined } };
  });
  const prisma = {
    ...createTenantResolverStub(),
    userRole: {
      findMany: jest.fn(async (_query: unknown) => [
        {
          role: { rolePermissions: tenantPermissions.map((slug) => ({ permission: { slug } })) },
        },
      ]),
    },
  };
  const getTicketDetail = jest.fn(async () => ({
    id: ticketId,
    folio: 'TEST',
    createdAt: new Date('2026-12-25T18:00:00Z'),
    updatedAt: new Date('2026-12-25T18:00:00Z'),
  }));
  const log = jest.fn(async (_entry: unknown) => {});
  const controller = new TicketsController(
    { getTicketDetail } as never,
    {} as never,
    traces ?? { listTicketRuns },
    new AuthorizationService(prisma as never),
    { log },
  );
  const app = createTestApp((app) => {
    app.use('/tickets', createTicketsRouter(controller, prisma as never));
  });
  return { app, listTicketRuns, prisma, log };
}

afterEach(() => jest.restoreAllMocks());

it.each([
  { permissions: [] },
  { permissions: ['tickets.view'] },
  { permissions: ['ai_traces.view'] },
  { permissions: ['conversaciones.view'] },
])('denies trace reads without both grants ($permissions)', async ({ permissions }) => {
  const { app, listTicketRuns } = setup(permissions);
  await request(app).get(url).set('x-test-user', 'user').expect(403);
  expect(listTicketRuns).not.toHaveBeenCalled();
});

it.each(['tickets.view', 'conversaciones.view'])(
  'allows %s with trace permission and preserves private caching and validation',
  async (permission) => {
    const { app, listTicketRuns } = setup([permission, 'ai_traces.view']);
    await request(app).get(url).expect(401);
    await request(app).get(`${url}?limit=21`).set('x-test-user', 'user').expect(400);
    expect(listTicketRuns).not.toHaveBeenCalled();
    await request(app)
      .get(`${url}?limit=1`)
      .set('x-test-user', 'user')
      .expect('cache-control', 'private, no-store')
      .expect(200, {
        items: [],
        meta: { hasNextPage: false },
      });
    expect(listTicketRuns).toHaveBeenCalledWith({ ticketId, limit: 1 });
    listTicketRuns.mockResolvedValueOnce(undefined);
    await request(app).get(url).set('x-test-user', 'user').expect(404);
  },
);

it('denies a trace grant inherited only from a different tenant', async () => {
  const { app, listTicketRuns, prisma } = setup(
    ['tickets.view', 'ai_traces.view'],
    ['tickets.view'],
  );
  await request(app).get(url).set('x-test-user', 'user').expect(403);
  expect(listTicketRuns).not.toHaveBeenCalled();
  const detail = await request(app)
    .get(`/tickets/${ticketId}`)
    .set('x-test-user', 'user')
    .expect(200);
  expect(detail.body.ticket).not.toHaveProperty('aiTraceTenantId');
  expect(prisma.userRole.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ userId: 'user', tenantId: TEST_TENANT_ID }),
    }),
  );
});

it('advertises trace access only for the tenant that granted it', async () => {
  const { app } = setup(['tickets.view', 'ai_traces.view']);
  const detail = await request(app)
    .get(`/tickets/${ticketId}`)
    .set('x-test-user', 'user')
    .expect('cache-control', 'private, no-store')
    .expect(200);
  expect(detail.body.ticket.aiTraceTenantId).toBe(TEST_TENANT_ID);
});

it.each(['?limit=0', '?limit=1.5', '?cursor=invalid'])(
  'rejects malformed or out-of-range pagination without reading data (%s)',
  async (query) => {
    const { app, listTicketRuns } = setup(['tickets.view', 'ai_traces.view']);
    const result = await request(app)
      .get(`${url}${query}`)
      .set('x-test-user', 'user')
      .expect('cache-control', 'private, no-store')
      .expect(400);
    expect(result.body.error).toBe('Datos inválidos');
    expect(listTicketRuns).not.toHaveBeenCalled();
  },
);

it('does not expose internal errors from the trace reader', async () => {
  const { app, listTicketRuns } = setup(['tickets.view', 'ai_traces.view']);
  const cursor = '550e8400-e29b-41d4-a716-446655440002';
  listTicketRuns.mockRejectedValueOnce(new Error('internal fixture marker'));
  const result = await request(app)
    .get(`${url}?cursor=${cursor}`)
    .set('x-test-user', 'user')
    .expect('cache-control', 'private, no-store')
    .expect(500);
  expect(result.body).toEqual({
    success: false,
    error: 'Internal server error',
    code: 'INTERNAL_ERROR',
  });
  expect(listTicketRuns).toHaveBeenCalledWith({ ticketId, cursor, limit: 10 });
});

it('projects and audits a redacted inspection without writing to the stored tool call', async () => {
  const credentials = 'fixture-line-credential';
  const inputPayload = {
    city: 'Puebla',
    apiKey: 'fixture-api-key',
    query: { password: 'fixture-password' },
    url: 'https://example.test/availability?signature=fixture-query',
  };
  const outputPayload = {
    count: 2,
    nested: [
      { externalHeaders: { 'X-Partner': 'fixture-external-header' } },
      { raw: 'Cookie: session=fixture-cookie\nAuthorization: Basic fixture-basic' },
      { reflected: credentials, externalAuthEnvKey: 'fixture-env-key' },
      ['X-API-KEY', 'fixture-positional-header'],
      { name: 'Authorization', value: 'fixture-header-pair' },
      { body: JSON.stringify([{ name: 'X-API-Key', value: 'fixture-nested-credential' }, 2]) },
    ],
    large: 'á'.repeat(12_000),
  };
  const toolCall = {
    id: 'tool-call',
    tenantId: TEST_TENANT_ID,
    runId: 'run',
    toolName: 'availability',
    inputPayload,
    outputPayload,
    httpStatus: 200,
  };
  const step = {
    status: 'ok',
    startedAt: new Date('2026-12-25T18:00:00Z'),
    durationMs: 21,
    iteration: 1,
  };
  const findRuns = jest.fn(async () => [
    {
      id: 'run',
      status: 'completed',
      provider: 'openai',
      model: 'test',
      routingReason: 'default',
      createdAt: step.startedAt,
      finishedAt: step.startedAt,
      toolCallsCount: 1,
      inputMessage: 'Hola,\n¿hay citas?',
      promptSnapshot: 'Ofrece horarios.\nwhatsappAppSecret: fixture-app-secret',
      modelResponse: `Hay dos horarios.\n${credentials}`,
      communicationLine: {
        tenantId: TEST_TENANT_ID,
        whatsappAccessToken: credentials,
        whatsappAppSecret: 'fixture-app-secret',
      },
      topic: { tenantId: TEST_TENANT_ID, slug: 'citas' },
      outboundMessageId: 'outbound',
      outboxEventId: 'event',
      traceSteps: [
        {
          ...step,
          id: 'llm',
          sequenceOrder: 1,
          name: 'openai',
          stepType: 'llm_call',
          metadata: {
            messagesSent: [
              { role: 'user', contentPreview: '¿Hay citas?' },
              { role: 'tool', contentPreview: 'token=fixture-message-token', toolCallId: 'call-1' },
              { role: 'tool', contentPreview: '[["x-api-key","fixture-json-pair"],2]' },
            ],
            toolsOffered: ['availability'],
            reasoning: 'Consultar horarios.\napiKey: "fixture-reasoning-key"',
            assistantText: 'Un momento.',
            toolCallsRequested: [{ id: 'call-1', name: 'availability' }],
          },
        },
        {
          ...step,
          id: 'tool',
          sequenceOrder: 2,
          name: 'availability',
          stepType: 'tool_call',
          metadata: { toolKind: 'external' },
          toolCall,
        },
        {
          ...step,
          id: 'old',
          sequenceOrder: 3,
          name: 'openai',
          stepType: 'llm_call',
          metadata: { totalTokens: 42 },
        },
        {
          ...step,
          id: 'wrong-run',
          sequenceOrder: 4,
          name: 'availability',
          stepType: 'tool_call',
          metadata: { toolKind: 'internal' },
          toolCall: {
            ...toolCall,
            runId: 'different-run',
            inputPayload: { city: 'wrong-run-body' },
          },
        },
      ],
    },
  ]);
  const outbound = {
    id: 'outbound',
    idempotencyKey: 'turn',
    body: 'Hay dos horarios.',
    meta: {} as Record<string, string>,
  };
  const findMessages = jest.fn(async () => [
    { ...outbound, statuses: [{ status: 'read' }, { status: 'sent' }] },
  ]);
  const findEvents = jest.fn(async () => [{ id: 'event', idempotencyKey: 'turn', status: 'sent' }]);
  const prisma = {
    ticket: { findUnique: jest.fn(async () => ({ conversationId: 'conversation' })) },
    $queryRaw: jest.fn(async () => [{ id: 'run' }]),
    aiRun: { findMany: findRuns },
    message: { findMany: findMessages },
    outboxEvent: { findMany: findEvents },
  };
  const traces = new AiTraceRepository(prisma as never);
  const grants = ['tickets.view', 'ai_traces.view'];
  const { app, log } = setup(grants, grants, traces);
  const persistedBefore = JSON.stringify(toolCall);
  const response = await request(app).get(url).set('x-test-user', 'user').expect(200);
  const [run] = response.body.items;
  expect(run).toMatchObject({
    inputMessage: 'Hola,\n¿hay citas?',
    promptSnapshot: expect.stringContaining('Ofrece horarios.'),
    modelResponse: expect.stringContaining('Hay dos horarios.'),
    deliveredMessage: 'Hay dos horarios.',
    deliveryStatus: 'read',
    topicSlug: 'citas',
    toolCallsCount: 1,
    steps: [
      {
        metadata: {
          messagesSent: [
            { role: 'user', contentPreview: '¿Hay citas?' },
            { role: 'tool', contentPreview: expect.any(String), toolCallId: 'call-1' },
            { role: 'tool', contentPreview: '["[Redactado]",2]' },
          ],
          toolsOffered: ['availability'],
          reasoning: expect.stringContaining('Consultar horarios.'),
          assistantText: 'Un momento.',
          toolCallsRequested: [{ id: 'call-1', name: 'availability' }],
        },
      },
      {
        metadata: {
          toolName: 'availability',
          toolKind: 'external',
          httpStatus: 200,
          input: { city: 'Puebla', url: 'https://example.test/availability' },
          output: { count: 2 },
        },
      },
      { metadata: { totalTokens: 42, messagesSent: null, reasoning: null } },
      { metadata: { toolKind: 'internal', input: null, output: null } },
    ],
  });
  expect(response.text).not.toMatch(
    /fixture-|apiKey|Authorization|Cookie|externalHeaders|externalAuthEnvKey|whatsappAppSecret/i,
  );
  expect(Buffer.byteLength(JSON.stringify(run.steps[1].metadata.output))).toBeLessThanOrEqual(8192);
  expect(JSON.stringify(toolCall)).toBe(persistedBefore);
  expect(findMessages).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        tenantId: TEST_TENANT_ID,
        conversationId: 'conversation',
        direction: 'outbound',
      }),
    }),
  );
  expect(log).toHaveBeenCalledTimes(1);
  expect(log.mock.calls[0]?.[0]).toMatchObject({
    action: 'ticket.ai_traces.view',
    actorId: 'user',
    tenantId: TEST_TENANT_ID,
    targetType: 'ticket',
    targetId: ticketId,
    metadata: { runCount: 1 },
  });
  expect(JSON.stringify(log.mock.calls)).not.toContain('horarios');

  for (const [status, expected] of [
    ['pending', 'pending'],
    ['failed', 'pending'],
    ['dead_lettered', 'failed'],
    ['sent', 'sent'],
  ]) {
    findMessages.mockResolvedValueOnce([{ ...outbound, statuses: [] }]);
    findEvents.mockResolvedValueOnce([{ id: 'event', idempotencyKey: 'turn', status: status! }]);
    const updated = await request(app).get(url).set('x-test-user', 'user').expect(200);
    expect(updated.body.items[0].deliveryStatus).toBe(expected);
  }

  findMessages.mockResolvedValueOnce([
    {
      ...outbound,
      statuses: [],
      meta: { deliveryState: 'uncertain', failureReason: 'fixture-private' },
    },
  ]);
  findEvents.mockResolvedValueOnce([
    { id: 'event', idempotencyKey: 'turn', status: 'dead_lettered' },
  ]);
  const uncertain = await request(app).get(url).set('x-test-user', 'user').expect(200);
  expect(uncertain.body.items[0].deliveryStatus).toBe('uncertain');
  expect(uncertain.text).not.toContain('fixture-private');
});
