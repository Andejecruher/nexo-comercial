import { describe, expect, it, jest } from '@jest/globals';
import { runAsSystem, runWithTenant } from '../../../database/tenant-context';
import { AiTraceRepository } from '../../../repositories/ai-trace.repository';

const tenantId = 'tenant-a';
const step = { sequenceOrder: 1, stepType: 'routing', name: 'routing', status: 'ok' } as const;

function setup() {
  const create = jest.fn<() => Promise<object>>().mockResolvedValue({});
  const update = jest.fn<() => Promise<object>>().mockResolvedValue({});
  const findMessage = jest
    .fn<() => Promise<{ id: string }>>()
    .mockResolvedValue({ id: 'outbound' });
  const findEvent = jest.fn<() => Promise<{ id: string }>>().mockResolvedValue({ id: 'event' });
  const prisma = {
    aiTraceStep: { create },
    aiRun: { update },
    message: { findUnique: findMessage },
    outboxEvent: { findUnique: findEvent },
  } as unknown as ConstructorParameters<typeof AiTraceRepository>[0];
  return { repo: new AiTraceRepository(prisma), create, update, findMessage, findEvent };
}

describe('AiTraceRepository', () => {
  it('requires a tenant for every operation, even under system bypass', async () => {
    const { repo, create, update, findMessage, findEvent } = setup();
    await expect(repo.createStep('run', step)).rejects.toMatchObject({
      code: 'TENANT_CONTEXT_MISSING',
    });
    await expect(
      repo.updateRunSummary('run', { terminationCode: 'completed', totalDurationMs: 1 }),
    ).rejects.toMatchObject({ code: 'TENANT_CONTEXT_MISSING' });
    await expect(
      runAsSystem(() => repo.linkOutboundToRun('run', 'conversation', 'key'), 'test:trace'),
    ).rejects.toMatchObject({ code: 'TENANT_CONTEXT_MISSING' });
    for (const method of [create, update, findMessage, findEvent])
      expect(method).not.toHaveBeenCalled();
  });

  it('scopes both linked relations, the outbound lookups and all run updates', async () => {
    const { repo, create, update, findMessage, findEvent } = setup();
    await runWithTenant(tenantId, async () => {
      await repo.createStep('run', { ...step, toolCallId: 'tool-call' });
      await repo.updateRunSummary('run', { terminationCode: 'completed', totalDurationMs: 1 });
      await expect(repo.linkOutboundToRun('run', 'conversation', 'key')).resolves.toEqual({
        outboundMessageId: 'outbound',
        outboxEventId: 'event',
      });
    });
    expect(create).toHaveBeenCalledWith({
      data: {
        ...step,
        tenantId,
        run: { connect: { id: 'run', tenantId } },
        toolCall: { connect: { id: 'tool-call', tenantId, runId: 'run' } },
      },
    });
    expect(findMessage).toHaveBeenCalledWith({
      where: {
        tenantId_idempotencyKey: { tenantId, idempotencyKey: 'key' },
        conversationId: 'conversation',
        direction: 'outbound',
      },
      select: { id: true },
    });
    expect(findEvent).toHaveBeenCalledWith({
      where: {
        tenantId_idempotencyKey: { tenantId, idempotencyKey: 'key' },
        conversationId: 'conversation',
      },
      select: { id: true },
    });
    expect(update).toHaveBeenNthCalledWith(1, {
      where: { id: 'run', tenantId },
      data: { terminationCode: 'completed', totalDurationMs: 1 },
    });
    expect(update).toHaveBeenNthCalledWith(2, {
      where: { id: 'run', tenantId, conversationId: 'conversation' },
      data: { outboundMessageId: 'outbound', outboxEventId: 'event' },
    });
  });
});
