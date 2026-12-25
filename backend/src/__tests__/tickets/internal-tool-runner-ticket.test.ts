import { InternalToolRunner } from '../../ai/runners/internal-tool.runner';
import { runWithTenant } from '../../database/tenant-context';
import { TOOL_TEST_SESSION as session } from '../helpers/tool-session';

function fixture() {
  const ticketService = {
    getActiveTicketByConversation: jest.fn().mockResolvedValue({ id: 'ticket-1' }),
    assignTicket: jest.fn().mockResolvedValue({}),
    updateStatus: jest.fn().mockResolvedValue({}),
    closeActiveTicketByRef: jest.fn().mockResolvedValue({
      ticketId: 'ticket-1',
      conversationId: session.conversationId,
      folio: 'T-1',
      closedAt: new Date('2026-12-24T12:00:00Z'),
    }),
  };
  const prisma = {
    department: {
      findUnique: jest.fn().mockResolvedValue({
        slug: 'ventas',
        name: 'Ventas',
        isActive: true,
        serviceSchedule: {},
      }),
    },
    conversationMeta: { findUnique: jest.fn().mockResolvedValue({ flowState: 'BOT_FLOW' }) },
    conversation: { update: jest.fn().mockResolvedValue({}) },
  };
  const runner = new InternalToolRunner({
    prisma,
    ticketService,
  } as unknown as ConstructorParameters<typeof InternalToolRunner>[0]);
  return { runner, ticketService, prisma };
}

describe('InternalToolRunner ticket wiring with server session', () => {
  it('closes only the session active ticket', async () => {
    const { runner, ticketService } = fixture();
    expect(
      await runWithTenant(session.tenantId, () =>
        runner.execute('closeTicket', { reason: 'resolved' }, session),
      ),
    ).toMatchObject({ folio: 'T-1' });
    expect(ticketService.closeActiveTicketByRef).toHaveBeenCalledWith(
      { conversationId: session.conversationId },
      { reason: 'resolved' },
    );
  });

  it('assigns the active session ticket to the requested active department', async () => {
    const { runner, ticketService } = fixture();
    expect(
      await runWithTenant(session.tenantId, () =>
        runner.execute('assignDepartment', { departmentSlug: 'ventas' }, session),
      ),
    ).toMatchObject({ assigned: true, aiActive: false });
    expect(ticketService.assignTicket).toHaveBeenCalledWith('ticket-1', {
      departmentSlug: 'ventas',
    });
  });

  it('escalates the session ticket and persists the human-attention flags', async () => {
    const { runner, ticketService, prisma } = fixture();
    expect(
      await runWithTenant(session.tenantId, () =>
        runner.execute('escalateToHuman', { reason: 'user_request' }, session),
      ),
    ).toMatchObject({ escalated: true, aiActive: false });
    expect(ticketService.updateStatus).toHaveBeenCalledWith('ticket-1', 'IN_PROGRESS', {
      escalationReason: 'user_request',
    });
    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: session.conversationId, tenantId: session.tenantId },
      data: { attendanceMode: 'human', botEnabled: false },
    });
  });
});
