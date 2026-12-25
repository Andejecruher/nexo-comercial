import { InternalToolRunner } from '../../../ai/runners/internal-tool.runner';
import { AssignDepartmentV2Tool } from '../../../ai/tools/assign-department-v2.tool';
import { CitizenRepository } from '../../../repositories/citizen.repository';
import { DepartmentRepository } from '../../../repositories/department.repository';
import { PrismaService } from '../../../services/prisma.service';
import { TicketService } from '../../../services/tickets/ticket.service';
import { runWithTenant } from '../../../database/tenant-context';
import { ToolRegistry } from '../../../ai/registry/tool.registry';

const session = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  conversationId: '22222222-2222-4222-8222-222222222222',
  citizenId: '33333333-3333-4333-8333-333333333333',
  phone: '525512345678',
};

function fixture() {
  const closeActiveTicketByRef = jest.fn().mockResolvedValue({
    ticketId: 'ticket-1',
    conversationId: session.conversationId,
    folio: 'T-1',
    closedAt: new Date('2026-12-24T12:00:00Z'),
  });
  const findUnique = jest.fn().mockResolvedValue(undefined);
  const update = jest.fn().mockResolvedValue({});
  const prisma = { citizen: { findUnique, update }, department: { findUnique } };
  const deps = {
    citizenRepo: new CitizenRepository(prisma as unknown as PrismaService),
    prisma,
    ticketService: { closeActiveTicketByRef },
  };
  const runner = new InternalToolRunner(
    deps as unknown as ConstructorParameters<typeof InternalToolRunner>[0],
  );
  return { runner, prisma, closeActiveTicketByRef };
}

describe('server-owned tool identity', () => {
  it('does not expose stale DB identities or retired internal keys to the model', async () => {
    const tool = {
      id: 'tool-1',
      name: 'assignDepartment',
      kind: 'internal',
      type: 'internal',
      internalKey: 'assignDepartment',
      tenantId: null,
      config: {},
      timeoutMs: 1000,
      allowlistDomains: [],
      inputSchema: { type: 'object', properties: { conversationId: { type: 'string' } } },
    };
    const registry = new ToolRegistry({
      aiTopicTool: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { tool },
            { tool: { ...tool, name: 'retiredTool', internalKey: 'retiredTool' } },
          ]),
      },
    } as unknown as PrismaService);
    const tools = await runWithTenant(session.tenantId, () => registry.getToolsForTopic('topic-1'));
    expect(tools).toHaveLength(1);
    expect(tools[0].inputSchema?.properties).toEqual({
      departmentSlug: expect.objectContaining({ type: 'string' }),
    });
  });
  it('uses the session conversation rather than model conversation/ticket overrides', async () => {
    const { runner, closeActiveTicketByRef } = fixture();
    const result = await runWithTenant(session.tenantId, () =>
      runner.execute(
        'closeTicket',
        {
          conversationId: 'attacker-conversation',
          citizenId: 'attacker-contact',
          phone: '999999999',
          tenantId: 'attacker-tenant',
          ticketId: 'attacker-ticket',
          reason: 'resolved',
        },
        session,
      ),
    );
    expect(result).toMatchObject({ folio: 'T-1' });
    expect(closeActiveTicketByRef).toHaveBeenCalledWith(
      { conversationId: session.conversationId },
      { reason: 'resolved' },
    );
  });

  it('rejects missing context even when the model supplies identity', async () => {
    const { runner, closeActiveTicketByRef } = fixture();
    await expect(
      runWithTenant(session.tenantId, () => runner.execute('closeTicket', { ...session })),
    ).rejects.toThrow();
    expect(closeActiveTicketByRef).not.toHaveBeenCalled();
  });

  it('rejects context from another tenant before any mutation', async () => {
    const { runner, closeActiveTicketByRef } = fixture();
    await expect(
      runWithTenant('another-tenant', () => runner.execute('closeTicket', {}, session)),
    ).rejects.toThrow();
    expect(closeActiveTicketByRef).not.toHaveBeenCalled();
  });

  it('fails closed without ambient tenant context', async () => {
    const { runner, closeActiveTicketByRef } = fixture();
    await expect(runner.execute('closeTicket', {}, session)).rejects.toThrow();
    expect(closeActiveTicketByRef).not.toHaveBeenCalled();
  });

  it('assigns only the session conversation and retains the department handoff', async () => {
    const getActiveTicketByConversation = jest.fn().mockResolvedValue({ id: 'ticket-1' });
    const assignTicket = jest.fn().mockResolvedValue({});
    const tool = new AssignDepartmentV2Tool({
      getActiveTicketByConversation,
      assignTicket,
    } as unknown as TicketService);
    const result = await runWithTenant(session.tenantId, () =>
      tool.execute({ conversationId: 'attacker', departmentSlug: 'ventas' }, session),
    );
    expect(result).toMatchObject({ assigned: true, aiActive: false });
    expect(getActiveTicketByConversation).toHaveBeenCalledWith(session.conversationId);
    expect(assignTicket).toHaveBeenCalledWith('ticket-1', { departmentSlug: 'ventas' });
  });
});

describe('explicit repository tenant guards without the Prisma extension', () => {
  it('scopes contact reads and mutations to the active tenant', async () => {
    const { prisma } = fixture();
    const repo = new CitizenRepository(prisma as unknown as PrismaService);
    await runWithTenant(session.tenantId, async () => {
      await repo.findById(session.citizenId);
      await repo.findByIdMinimal(session.citizenId);
      await repo.updateCitizen(session.citizenId, { name: 'Ana' });
      await repo.updateLeadStatus(session.citizenId, 'converted');
    });
    for (const [args] of prisma.citizen.findUnique.mock.calls) {
      expect(args.where).toMatchObject({ id: session.citizenId, tenantId: session.tenantId });
    }
    for (const [args] of prisma.citizen.update.mock.calls) {
      expect(args.where).toMatchObject({ id: session.citizenId, tenantId: session.tenantId });
    }
  });

  it('rejects contact and department lookups without a tenant before querying', async () => {
    const { prisma } = fixture();
    const citizens = new CitizenRepository(prisma as unknown as PrismaService);
    const departments = new DepartmentRepository(prisma as unknown as PrismaService);
    await expect(citizens.findById(session.citizenId)).rejects.toThrow();
    await expect(departments.findById('department-1')).rejects.toThrow();
    expect(prisma.citizen.findUnique).not.toHaveBeenCalled();
  });
});
