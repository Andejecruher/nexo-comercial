import type { RequestHandler } from 'express';
import request from 'supertest';
import { TicketsController } from '../../controllers/tickets.controller';
import { requireTenantId } from '../../database/tenant-context';
import type { AiTraceRepository } from '../../repositories/ai-trace.repository';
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

function setup(permissions: string[], tenantPermissions = permissions) {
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
  const controller = new TicketsController(
    { getTicketDetail } as never,
    {} as never,
    { listTicketRuns },
    new AuthorizationService(prisma as never),
  );
  const app = createTestApp((app) => {
    app.use('/tickets', createTicketsRouter(controller, prisma as never));
  });
  return { app, listTicketRuns, prisma };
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
