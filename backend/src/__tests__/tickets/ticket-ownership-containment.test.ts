import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { TenantContext } from '../../services/tenants/tenant-context.service';
import {
  assertTicketRepositoryScope,
  historicalPlatformTicketScope,
  infrastructureTicketScope,
  requireTicketRead,
  requireTicketWrite,
  tenantTicketScope,
  verifiedTenantTicketScope,
  withTicketScope,
} from '../../repositories/ticket-scope';
import { TicketService } from '../../services/tickets/ticket.service';
import {
  clearTotalCache,
  getCachedTotal,
  invalidateTotalCache,
  setCachedTotal,
  totalCacheKey,
} from '../../services/tickets/ticket-total-cache';
import { TicketStatus } from '../../services/tickets/ticket.types';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const CONVERSATION_A = '550e8400-e29b-41d4-a716-446655440000';
const CONVERSATION_B = '550e8400-e29b-41d4-a716-446655440001';

const asyncMock = <T = unknown>() => jest.fn<() => Promise<T>>();

function tenantContext(
  tenantId: string,
  permissions: string[] = ['tenant.tickets.read'],
): TenantContext {
  return {
    kind: 'tenant',
    requestId: 'req',
    actorType: 'user',
    userId: 'user-1',
    membershipId: 'membership-1',
    membershipStatus: 'active',
    tenantId,
    tenantSlug: 'tenant',
    tenantStatus: 'active',
    roles: [],
    permissions,
    operationalModulesEnabled: false,
    capabilities: {} as never,
    branding: { primaryColor: '#000000', secondaryColor: '#ffffff' },
  } as unknown as TenantContext;
}

function makeTicket(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ticket-1',
    tenantId: TENANT_A,
    conversationId: CONVERSATION_A,
    citizenId: 'citizen-1',
    folio: 'F-1',
    status: TicketStatus.OPEN,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makePrismaMock() {
  return {
    ticket: {
      create: asyncMock(),
      findFirst: asyncMock(),
      findUnique: asyncMock(),
      update: asyncMock(),
    },
    ticketMessage: { create: asyncMock(), findFirst: asyncMock() },
    message: { updateMany: asyncMock(), findFirst: asyncMock() },
    conversation: { findUnique: asyncMock(), update: asyncMock() },
    citizen: { findUnique: asyncMock() },
    department: {
      findFirst: jest.fn(async () => ({
        id: 'department-1',
        slug: 'd',
        name: 'Department',
        isActive: true,
        serviceSchedule: null,
        tenant: { timezone: 'America/Mexico_City' },
      })),
    },
  };
}

describe('TicketRepositoryScope', () => {
  it('accepts only branded, frozen scopes', () => {
    const scope = historicalPlatformTicketScope('test', 'read');
    expect(Object.isFrozen(scope)).toBe(true);
    expect(() => assertTicketRepositoryScope(scope)).not.toThrow();
    expect(() =>
      assertTicketRepositoryScope({
        kind: 'verified-tenant',
        tenantId: TENANT_A,
        operation: 'forged',
        access: 'write',
      }),
    ).toThrow(/scope is required/i);
    expect(() => assertTicketRepositoryScope(undefined)).toThrow(/scope is required/i);
  });

  it('rejects a tampered scope', () => {
    const scope = historicalPlatformTicketScope('test', 'read') as {
      access: string;
    };
    expect(() => {
      scope.access = 'write';
    }).toThrow();
  });

  it('separates read, write and infrastructure', () => {
    const read = verifiedTenantTicketScope(TENANT_A, 'test', 'read');
    const write = verifiedTenantTicketScope(TENANT_A, 'test', 'write');
    expect(() => requireTicketRead(read)).not.toThrow();
    expect(() => requireTicketWrite(read)).toThrow(/write capability/);
    expect(() => requireTicketWrite(write)).not.toThrow();
    expect(() => requireTicketRead(infrastructureTicketScope('routing'))).toThrow(
      /Infrastructure scope/,
    );
  });

  it('merges the tenant last so caller filters cannot override it', () => {
    const scope = verifiedTenantTicketScope(TENANT_A, 'test', 'read');
    expect(withTicketScope(scope, { tenantId: TENANT_B, status: 'OPEN' })).toEqual({
      tenantId: TENANT_A,
      status: 'OPEN',
    });
  });

  it('builds tenant scope only from an active tenant context', () => {
    expect(() => tenantTicketScope(tenantContext(TENANT_A), 'read')).not.toThrow();
    expect(() =>
      tenantTicketScope(
        { ...tenantContext(TENANT_A), kind: 'onboarding' } as unknown as TenantContext,
        'read',
      ),
    ).toThrow(/active tenant context/);
  });

  it('requires ticket RBAC: read never writes and manage implies read', () => {
    expect(() => tenantTicketScope(tenantContext(TENANT_A, []), 'read')).toThrow(
      /Ticket read permission/,
    );
    expect(() =>
      tenantTicketScope(tenantContext(TENANT_A, ['tenant.tickets.read']), 'write'),
    ).toThrow(/Ticket manage permission/);
    expect(() =>
      tenantTicketScope(tenantContext(TENANT_A, ['tenant.tickets.manage']), 'read'),
    ).not.toThrow();
    expect(() =>
      tenantTicketScope(tenantContext(TENANT_A, ['tenant.tickets.manage']), 'write'),
    ).not.toThrow();
  });

  it('does not let an unrelated workspace permission authorize tickets', () => {
    expect(() =>
      tenantTicketScope(tenantContext(TENANT_A, ['tenant.workspace.read']), 'read'),
    ).toThrow(/Ticket read permission/);
  });
});

describe('TicketService scoped behaviour', () => {
  let prisma: ReturnType<typeof makePrismaMock>;

  beforeEach(() => {
    prisma = makePrismaMock();
    jest.clearAllMocks();
  });

  it('resolves resources inside the instance scope and cannot change it per call', async () => {
    prisma.ticket.findFirst.mockImplementation((async (args: unknown) => {
      const where = (args as { where: { id: string; tenantId: string | null } }).where;
      if (where.id === 'ticket-a' && where.tenantId === TENANT_A) return makeTicket();
      if (where.id === 'ticket-b' && where.tenantId === TENANT_B)
        return makeTicket({ id: 'ticket-b', tenantId: TENANT_B });
      return null;
    }) as never);
    prisma.ticket.update.mockResolvedValue(makeTicket({ departmentSlug: 'd' }) as never);

    const serviceA = new TicketService(
      prisma as never,
      verifiedTenantTicketScope(TENANT_A, 'test', 'write'),
    );

    await expect(serviceA.assignTicket('ticket-a', { departmentSlug: 'd' })).resolves.toBeDefined();
    await expect(serviceA.assignTicket('ticket-b', { departmentSlug: 'd' })).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(prisma.ticket.update).toHaveBeenCalledWith({
      where: {
        id: 'ticket-a',
        tenantId: TENANT_A,
        status: { not: TicketStatus.CLOSED },
      },
      data: { departmentSlug: 'd' },
    });
  });

  it('creates a scoped service without mutating the receiver', async () => {
    prisma.ticket.findFirst.mockResolvedValue(null as never);
    const historical = new TicketService(
      prisma as never,
      historicalPlatformTicketScope('test', 'read'),
    );
    const scoped = historical.forScope(verifiedTenantTicketScope(TENANT_A, 'test', 'read'));

    await historical.getActiveTicketByConversation(CONVERSATION_A);
    await scoped.getActiveTicketByConversation(CONVERSATION_A);

    const calls = prisma.conversation.findUnique.mock.calls.map(
      (call) =>
        (call as unknown as [{ where: { tenantId: string | null } }])[0].where.tenantId,
    );
    expect(calls).toEqual([null, TENANT_A]);
  });

  it('requires a write scope for creation and mutations', async () => {
    const read = new TicketService(
      prisma as never,
      verifiedTenantTicketScope(TENANT_A, 'test', 'read'),
    );
    await expect(
      read.createTicket({ conversationId: CONVERSATION_A, citizenId: 'citizen-1' }),
    ).rejects.toMatchObject({ code: 'TICKET_SCOPE_DENIED' });
    await expect(read.closeTicket('ticket-1')).rejects.toMatchObject({
      code: 'TICKET_SCOPE_DENIED',
    });
  });

  it('does not guess an owner when the parents disagree', async () => {
    prisma.conversation.findUnique.mockResolvedValue({
      id: CONVERSATION_A,
      citizenId: 'citizen-1',
      tenantId: TENANT_A,
    } as never);
    prisma.citizen.findUnique.mockResolvedValue({ id: 'citizen-1', tenantId: TENANT_B } as never);

    const service = new TicketService(
      prisma as never,
      verifiedTenantTicketScope(TENANT_A, 'test', 'write'),
    );
    await expect(
      service.createTicket({ conversationId: CONVERSATION_A, citizenId: 'citizen-1' }),
    ).rejects.toMatchObject({ code: 'TICKET_OWNERSHIP_AMBIGUOUS' });
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  it('does not let a historical scope read a private ticket', async () => {
    prisma.ticket.findFirst.mockImplementation((async (args: unknown) => {
      const where = (args as { where: { tenantId: string | null } }).where;
      return where.tenantId === null ? null : makeTicket();
    }) as never);
    const service = new TicketService(
      prisma as never,
      historicalPlatformTicketScope('test', 'write'),
    );
    await expect(service.closeTicket('ticket-1')).rejects.toMatchObject({ statusCode: 404 });
    expect(prisma.ticket.update).not.toHaveBeenCalled();
  });
});

describe('ticket total cache partitions', () => {
  beforeEach(() => clearTotalCache());

  it('never shares totals between tenants or the historical partition', () => {
    const filters = { status: 'OPEN' };
    setCachedTotal(totalCacheKey(TENANT_A, filters), 1);
    setCachedTotal(totalCacheKey(TENANT_B, filters), 2);
    setCachedTotal(totalCacheKey('historical', filters), 3);

    invalidateTotalCache(TENANT_A);

    expect(getCachedTotal(totalCacheKey(TENANT_A, filters))).toBeUndefined();
    expect(getCachedTotal(totalCacheKey(TENANT_B, filters))).toBe(2);
    expect(getCachedTotal(totalCacheKey('historical', filters))).toBe(3);
  });
});
