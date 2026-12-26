import { afterAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { runWithTenant } from '../../database/tenant-context';
import { AiTraceRepository } from '../../repositories/ai-trace.repository';
import { PrismaService } from '../../services/prisma.service';
import { createPostgresTestTenant } from './support/test-tenant';

const prisma = new PrismaService();
const repo = new AiTraceRepository(prisma);

describe('AI trace persistence on PostgreSQL', () => {
  afterAll(() => prisma.$disconnect());

  it('scopes relations and outbound links; preserves trace rows on tool deletion and cascades on run deletion', async () => {
    const owner = await createPostgresTestTenant(prisma, 'ai-trace-owner');
    let otherTenantId: string | undefined;
    try {
      otherTenantId = (await createPostgresTestTenant(prisma, 'ai-trace-other')).id;
      const tenantId = owner.id;
      const { runId, toolCallId, conversationId } = await runWithTenant(tenantId, async () => {
        const citizen = await prisma.citizen.create({ data: { tenantId } });
        const conversation = await prisma.conversation.create({
          data: { tenantId, citizenId: citizen.id },
        });
        const agent = await prisma.aiAgent.create({
          data: { tenantId, slug: 'trace', name: 'Trace', provider: 'openai', model: 'test' },
        });
        const topic = await prisma.aiTopic.create({
          data: { tenantId, slug: 'trace', name: 'Trace' },
        });
        const prompt = await prisma.aiPrompt.create({
          data: { tenantId, topicId: topic.id, name: 'Trace', content: 'Test' },
        });
        const line = await prisma.communicationLine.create({
          data: { tenantId, externalIdentifier: randomUUID(), displayName: 'Trace' },
        });
        const run = await prisma.aiRun.create({
          data: {
            tenantId,
            conversationId: conversation.id,
            citizenId: citizen.id,
            communicationLineId: line.id,
            agentId: agent.id,
            topicId: topic.id,
            promptId: prompt.id,
            provider: 'openai',
            model: 'test',
            inputMessage: 'test',
            promptSnapshot: 'test',
          },
        });
        expect(run.inboundMessageIds).toEqual([]);
        const tool = await prisma.aiTool.create({
          data: {
            tenantId,
            name: 'trace-tool',
            description: 'Test',
            type: 'external',
            kind: 'external',
          },
        });
        const toolCall = await prisma.aiToolCall.create({
          data: {
            tenantId,
            runId: run.id,
            toolId: tool.id,
            toolName: tool.name,
            inputPayload: { token: 'original-argument' },
          },
        });
        return { runId: run.id, toolCallId: toolCall.id, conversationId: conversation.id };
      });

      const step = {
        sequenceOrder: 1,
        stepType: 'tool_call',
        name: 'trace-tool',
        status: 'ok',
        toolCallId,
      } as const;
      await runWithTenant(otherTenantId, async () => {
        await expect(repo.createStep(runId, step)).rejects.toThrow();
        await expect(prisma.aiTraceStep.count({ where: { runId } })).resolves.toBe(0);
      });
      await runWithTenant(tenantId, async () => {
        await repo.createStep(runId, step);
        await expect(repo.createStep(runId, step)).rejects.toMatchObject({ code: 'P2002' });
        await expect(
          prisma.aiToolCall.findUniqueOrThrow({ where: { id: toolCallId } }),
        ).resolves.toMatchObject({ inputPayload: { token: 'original-argument' } });

        const idempotencyKey = 'trace-outbound';
        const message = await prisma.message.create({
          data: { tenantId, conversationId, idempotencyKey, direction: 'outbound', body: 'test' },
        });
        const event = await prisma.outboxEvent.create({
          data: { tenantId, conversationId, idempotencyKey, phone: '520000000000', payload: {} },
        });
        const link = { outboundMessageId: message.id, outboxEventId: event.id };
        await expect(
          repo.linkOutboundToRun(runId, conversationId, idempotencyKey),
        ).resolves.toEqual(link);
        await expect(
          prisma.aiRun.findUniqueOrThrow({ where: { id: runId } }),
        ).resolves.toMatchObject(link);

        await prisma.aiToolCall.delete({ where: { id: toolCallId } });
        await expect(
          prisma.aiTraceStep.findFirstOrThrow({ where: { runId } }),
        ).resolves.toMatchObject({ tenantId, runId, toolCallId: null });
        await prisma.aiRun.delete({ where: { id: runId } });
        await expect(prisma.aiTraceStep.count({ where: { runId } })).resolves.toBe(0);
      });
    } finally {
      await prisma.tenant.deleteMany({
        where: { id: { in: [owner.id, ...(otherTenantId ? [otherTenantId] : [])] } },
      });
    }
  });
});
