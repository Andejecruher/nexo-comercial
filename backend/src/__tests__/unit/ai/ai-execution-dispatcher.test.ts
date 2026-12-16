import { DurableAiExecutionDispatcher } from '../../../services/ai/ai-execution-dispatcher.service';
import type { PrismaService } from '../../../services/prisma.service';

/**
 * Phase 2.8D.5.1 - the dispatcher verifies the durable intent and only pokes an
 * already-running consumer. It never creates work and never compensates.
 */
describe('DurableAiExecutionDispatcher', () => {
  const input = {
    tenantId: '11111111-1111-1111-1111-111111111111',
    executionId: '22222222-2222-2222-2222-222222222222',
    correlationId: '33333333-3333-3333-3333-333333333333',
  };

  function fakePrisma(found: { id: string } | null) {
    const findFirst = jest.fn().mockResolvedValue(found);
    return { prisma: { aiRun: { findFirst } } as unknown as PrismaService, findFirst };
  }

  it('wakes the consumer for a pending owned run', async () => {
    const { prisma, findFirst } = fakePrisma({ id: input.executionId });
    const wake = jest.fn();
    await new DurableAiExecutionDispatcher(prisma, wake).submit(input);

    expect(findFirst).toHaveBeenCalledWith({
      where: {
        id: input.executionId,
        status: 'pending',
        conversation: { tenantId: input.tenantId },
      },
      select: { id: true },
    });
    expect(wake).toHaveBeenCalledWith(input.tenantId);
  });

  it('does not wake when the run is already claimed or unknown', async () => {
    const { prisma } = fakePrisma(null);
    const wake = jest.fn();
    await new DurableAiExecutionDispatcher(prisma, wake).submit(input);
    expect(wake).not.toHaveBeenCalled();
  });

  it('works without a wake callback: the worker discovers the row from PostgreSQL', async () => {
    const { prisma, findFirst } = fakePrisma({ id: input.executionId });
    await expect(new DurableAiExecutionDispatcher(prisma).submit(input)).resolves.toBeUndefined();
    expect(findFirst).toHaveBeenCalledTimes(1);
  });
});
