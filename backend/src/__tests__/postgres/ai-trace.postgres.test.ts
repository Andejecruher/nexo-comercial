import { afterAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { AILogger } from '../../ai/logging/ai.logger';
import { runWithTenant } from '../../database/tenant-context';
import { AiTraceRepository } from '../../repositories/ai-trace.repository';
import { PrismaService } from '../../services/prisma.service';
import { createPostgresTestTenant } from './support/test-tenant';

const prisma = new PrismaService();
const repo = new AiTraceRepository(prisma);

describe('AI trace persistence on PostgreSQL', () => {
  afterAll(() => prisma.$disconnect());

  it('paginates only runs attributable to the ticket and exposes safe telemetry', async () => {
    const owner = await createPostgresTestTenant(prisma, 'ticket-traces');
    const other = await createPostgresTestTenant(prisma, 'ticket-traces-other');
    const tenantId = owner.id;
    try {
      const ticketId = await runWithTenant(tenantId, async () => {
        const citizen = await prisma.citizen.create({ data: { tenantId } });
        const conversation = await prisma.conversation.create({
          data: { tenantId, citizenId: citizen.id },
        });
        const caseFields = { tenantId, conversationId: conversation.id, citizenId: citizen.id };
        const first = await prisma.ticket.create({
          data: { ...caseFields, folio: 'first', status: 'CLOSED' },
        });
        const second = await prisma.ticket.create({ data: { ...caseFields, folio: 'second' } });
        const inbound = async (ticketId?: string) =>
          (
            await prisma.message.create({
              data: {
                tenantId,
                conversationId: conversation.id,
                ticketId,
                direction: 'inbound',
                body: 'private',
              },
            })
          ).id;
        const a = await inbound(first.id);
        const b = await inbound(second.id);
        const unassigned = await inbound();
        await expect(repo.resolveTurnTicket(conversation.id, [a])).resolves.toBe(first.id);
        await expect(repo.resolveTurnTicket(conversation.id, [a, b])).resolves.toBeUndefined();
        await expect(
          repo.resolveTurnTicket(conversation.id, [a, unassigned]),
        ).resolves.toBeUndefined();

        const agent = await prisma.aiAgent.create({
          data: {
            tenantId,
            slug: 'ticket-trace',
            name: 'Trace',
            provider: 'openai',
            model: 'test',
          },
        });
        const topic = await prisma.aiTopic.create({
          data: { tenantId, slug: 'ticket-trace', name: 'Trace' },
        });
        const prompt = await prisma.aiPrompt.create({
          data: { tenantId, topicId: topic.id, name: 'Trace', content: 'private' },
        });
        const line = await prisma.communicationLine.create({
          data: { tenantId, externalIdentifier: randomUUID(), displayName: 'Trace' },
        });
        const start = (inboundMessageIds: string[], ticketId?: string) =>
          new AILogger(prisma).startRun({
            conversationId: conversation.id,
            citizenId: citizen.id,
            agentId: agent.id,
            topicId: topic.id,
            promptId: prompt.id,
            communicationLineId: line.id,
            provider: 'openai',
            model: 'test',
            inputMessage: '¿Hay citas?',
            promptSnapshot: 'Ofrece horarios.\nAuthorization: private',
            correlationId: 'private',
            maxSteps: 4,
            inboundMessageIds,
            ticketId,
          });
        const legacy = await start([a]);
        const attributed = await start([a], first.id);
        const secondRun = await start([b], second.id);
        for (const ids of [[a, b], [a, unassigned], [a, randomUUID()], [a, 'invalid'], []]) {
          await start(ids);
        }
        await prisma.aiRun.update({
          where: { id: attributed },
          data: { createdAt: new Date('2030-01-01'), totalTokens: 42, terminationCode: 'error' },
        });
        for (const sequenceOrder of [2, 1]) {
          await repo.createStep(attributed, {
            stepType: 'llm_call',
            name: 'openai',
            status: 'ok',
            sequenceOrder,
            metadata: {
              totalTokens: 42,
              headers: { authorization: 'private' },
              promptSnapshot: 'private',
            },
          });
        }
        const page = await repo.listTicketRuns({ ticketId: first.id, limit: 1 });
        expect(page).toMatchObject({
          items: [
            {
              id: attributed,
              terminationCode: 'error',
              totalTokens: 42,
              inputMessage: '¿Hay citas?',
              promptSnapshot: 'Ofrece horarios.\n[Redactado]',
              steps: [
                {
                  sequenceOrder: 1,
                  metadata: { totalTokens: 42, messagesSent: null, reasoning: null },
                },
                { sequenceOrder: 2 },
              ],
            },
          ],
          meta: { nextCursor: attributed, hasNextPage: true },
        });
        expect(JSON.stringify(page)).not.toContain('private');
        const older = await repo.listTicketRuns({
          ticketId: first.id,
          limit: 1,
          cursor: attributed,
        });
        expect(older?.items.map((run) => run.id)).toEqual([legacy]);
        expect(older?.meta.hasNextPage).toBe(false);
        expect(
          (await repo.listTicketRuns({ ticketId: second.id, limit: 10 }))?.items.map(
            (run) => run.id,
          ),
        ).toEqual([secondRun]);
        return first.id;
      });
      await runWithTenant(other.id, async () => {
        await expect(repo.listTicketRuns({ ticketId, limit: 10 })).resolves.toBeUndefined();
      });
      await expect(repo.listTicketRuns({ ticketId, limit: 10 })).rejects.toThrow();
    } finally {
      await prisma.tenant.deleteMany({ where: { id: { in: [owner.id, other.id] } } });
    }
  });

  it('scopes relations and outbound links; preserves trace rows on tool deletion and cascades on run deletion', async () => {
    const owner = await createPostgresTestTenant(prisma, 'ai-trace-owner');
    let otherTenantId: string | undefined;
    try {
      otherTenantId = (await createPostgresTestTenant(prisma, 'ai-trace-other')).id;
      const tenantId = owner.id;
      const { runId, toolCallId, conversationId, ticketId } = await runWithTenant(
        tenantId,
        async () => {
          const citizen = await prisma.citizen.create({ data: { tenantId } });
          const conversation = await prisma.conversation.create({
            data: { tenantId, citizenId: citizen.id },
          });
          const ticket = await prisma.ticket.create({
            data: {
              tenantId,
              conversationId: conversation.id,
              citizenId: citizen.id,
              folio: 'trace',
            },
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
            data: {
              tenantId,
              externalIdentifier: randomUUID(),
              displayName: 'Trace',
              whatsappAccessToken: 'fixture-line-token',
              whatsappAppSecret: 'fixture-line-secret',
            },
          });
          const run = await prisma.aiRun.create({
            data: {
              tenantId,
              conversationId: conversation.id,
              ticketId: ticket.id,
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
              inputPayload: { token: 'original-argument', city: 'Puebla' },
              outputPayload: { count: 2, headers: { authorization: 'original-result-secret' } },
              httpStatus: 200,
            },
          });
          return {
            runId: run.id,
            toolCallId: toolCall.id,
            conversationId: conversation.id,
            ticketId: ticket.id,
          };
        },
      );

      const step = {
        sequenceOrder: 1,
        stepType: 'tool_call',
        name: 'trace-tool',
        status: 'ok',
        toolCallId,
      } as const;
      await runWithTenant(otherTenantId, async () => {
        await expect(repo.readRunLineSecrets(runId)).rejects.toThrow(
          'Trace communication line unavailable',
        );
        await expect(repo.createStep(runId, step)).rejects.toThrow();
        await expect(prisma.aiTraceStep.count({ where: { runId } })).resolves.toBe(0);
      });
      await runWithTenant(tenantId, async () => {
        await expect(repo.readRunLineSecrets(runId)).resolves.toEqual([
          'fixture-line-secret',
          'fixture-line-token',
        ]);
        await repo.createStep(runId, step);
        await expect(repo.createStep(runId, step)).rejects.toMatchObject({ code: 'P2002' });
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

        const page = await repo.listTicketRuns({ ticketId, limit: 1 });
        expect(page?.items[0]).toMatchObject({
          deliveryStatus: 'pending',
          steps: [
            {
              metadata: {
                input: { city: 'Puebla' },
                output: { count: 2 },
                toolKind: 'external',
                httpStatus: 200,
              },
            },
          ],
        });
        expect(JSON.stringify(page)).not.toMatch(/original-argument|original-result-secret/);
        await expect(
          prisma.aiToolCall.findUniqueOrThrow({ where: { id: toolCallId } }),
        ).resolves.toMatchObject({
          inputPayload: { token: 'original-argument', city: 'Puebla' },
          outputPayload: { count: 2, headers: { authorization: 'original-result-secret' } },
        });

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
