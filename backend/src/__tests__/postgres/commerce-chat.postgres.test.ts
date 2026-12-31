import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { seedJafraCommerce } from '../../../prisma/seed/dev/jafra-commerce.seed';
import { CUSTOMER_SALES_TOOLS } from '../../ai/registry/commerce-tool.registry';
import { AIService } from '../../ai/services/ai.service';
import { applyDefaultCommercialAiTemplate } from '../../ai/templates/default-commercial-ai.template';
import { ensureGlobalInternalTools } from '../../ai/templates/global-internal-tools';
import { env } from '../../config/env.config';
import { runAsSystem, runWithTenant } from '../../database/tenant-context';
import { tenantIsolationExtension } from '../../database/prisma-tenant.extension';
import { CitizenRepository } from '../../repositories/citizen.repository';
import { ConversationRepository } from '../../repositories/conversation.repository';
import { MessageRepository } from '../../repositories/message.repository';
import { TicketRepository } from '../../repositories/ticket.repository';
import { InboundIngestionService } from '../../services/ingress/inbound-ingestion.service';
import type { PrismaService } from '../../services/prisma.service';
import { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';
import { TicketService } from '../../services/tickets/ticket.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';
import { createPostgresTestTenant } from './support/test-tenant';

const mockCompletion = jest.fn();
jest.mock('openai', () => ({
  __esModule: true,
  default: jest.fn(() => ({ chat: { completions: { create: mockCompletion } } })),
}));

interface ProviderRequest {
  messages: { role: string; name?: string; content: string }[];
  tools: { function: { name: string; parameters: { properties: Record<string, unknown> } } }[];
}

const completion = (content: string, toolCalls: { name: string; input: object }[] = []) => ({
  choices: [
    {
      finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
      message: {
        content,
        tool_calls: toolCalls.map(({ name, input }) => ({
          id: randomUUID(),
          type: 'function',
          function: { name, arguments: JSON.stringify(input) },
        })),
      },
    },
  ],
});

const toolResult = (request: ProviderRequest, name: string): unknown => {
  const message = request.messages
    .filter((item) => item.role === 'tool' && item.name === name)
    .at(-1);
  if (!message) throw new Error(`Expected tool result for ${name}`);
  return JSON.parse(message.content) as unknown;
};

describe('Jafra customer chat through the production tool runner', () => {
  const admin = new PrismaClient();
  const database = 'commerce_chat_' + randomUUID().replaceAll('-', '');
  const originalNvidiaApiKey = env.NVIDIA_API_KEY;
  let db: PrismaClient;
  beforeAll(async () => {
    const url = await migrateIsolatedDatabase(admin, database);
    db = new PrismaClient({ datasourceUrl: url.toString() });
  }, 90_000);
  afterAll(async () => {
    await db?.$disconnect();
    await dropIsolatedDatabase(admin, database);
    await admin.$disconnect();
  });
  afterEach(() => {
    env.NVIDIA_API_KEY = originalNvidiaApiKey;
    jest.restoreAllMocks();
  });

  it('quotes, recovers from validation and commits a confirmed order without panel credentials', async () => {
    const tenant = { ...(await createPostgresTestTenant(db, 'jafra-chat')), name: 'Jafra' };
    const owner = await db.user.create({
      data: { email: 'owner-chat@example.test', hashedPassword: 'test' },
    });
    await db.tenantMembership.create({
      data: { tenantId: tenant.id, userId: owner.id, status: 'active', isOwner: true },
    });
    await db.tenant.update({ where: { id: tenant.id }, data: { ownerId: owner.id } });
    const scoped = db.$extends(tenantIsolationExtension);
    const prisma = scoped as unknown as PrismaService;
    await seedJafraCommerce(scoped, tenant);
    await runAsSystem(() => db.$transaction(ensureGlobalInternalTools), 'test:commerce-chat');
    env.NVIDIA_API_KEY = 'local-test-only';
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const info = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    await runWithTenant(tenant.id, async () => {
      const seededItemCount = await prisma.boardItem.count();
      const applied = await applyDefaultCommercialAiTemplate(prisma, tenant.id, {
        jafraDemo: true,
      });
      const line = await prisma.communicationLine.create({
        data: {
          tenantId: tenant.id,
          displayName: 'Jafra chat',
          externalIdentifier: 'test-jafra-chat',
          agentId: applied.agentId,
          aiEnabled: true,
        },
      });
      const boardsTool = await db.aiTool.findFirstOrThrow({
        where: { internalKey: 'create_board_item' },
      });
      const stockTool = await db.aiTool.findFirstOrThrow({
        where: { internalKey: 'adjust_stock' },
      });
      const topicId = applied.topics.find(({ slug }) => slug === 'ventas_y_pedidos')!.topicId;
      await prisma.aiTopicTool.createMany({
        data: [boardsTool, stockTool].map(({ id }) => ({
          tenantId: tenant.id,
          topicId,
          toolId: id,
        })),
      });
      const notifier = new RealtimeNotifier(undefined, false);
      const tickets = new TicketService(new TicketRepository(prisma), notifier, prisma);
      const ingress = new InboundIngestionService(prisma, notifier, tickets);
      const enqueue = jest.fn().mockResolvedValue(undefined);
      const ai = new AIService({
        prisma,
        ticketService: tickets,
        messageRepo: new MessageRepository(prisma),
        citizenRepo: new CitizenRepository(prisma),
        conversationRepo: new ConversationRepository(prisma),
        outboxProcessor: { enqueue } as unknown as ConstructorParameters<
          typeof AIService
        >[0]['outboxProcessor'],
      });
      const phone = '525500009090';
      const email = 'jafra-chat-private@example.test';
      async function send(body: string) {
        const wamid = `test-${randomUUID()}`;
        const inbound = await ingress.ingest(
          {
            wamid,
            phone,
            phoneNumberId: line.externalIdentifier,
            timestamp: '1700000000',
            message: {
              id: wamid,
              type: 'text',
              from: phone,
              timestamp: '1700000000',
              text: { body },
            },
          },
          wamid,
        );
        const message = await prisma.message.findUniqueOrThrow({
          where: { id: inbound.messageId! },
          include: { conversation: true },
        });
        return ai.handleMessage({
          conversationId: message.conversationId,
          citizenId: message.conversation.citizenId,
          phone,
          lineExternalIdentifier: line.externalIdentifier,
          messageId: message.id,
          messageText: message.body,
          flowState: 'BOT_FLOW',
          correlationId: wamid,
        });
      }

      let productId = '';
      let contactId = '';
      const quoted = 'Son dos sueros por 1,798.00 MXN. ¿Confirmas el pedido?';
      mockCompletion
        .mockResolvedValueOnce(
          completion('', [{ name: 'search_products', input: { q: 'JAF-ROY-SUERO' } }]),
        )
        .mockImplementationOnce(async (request: ProviderRequest) => {
          const result = toolResult(request, 'search_products') as { items: { id: string }[] };
          productId = result.items[0].id;
          return completion('', [{ name: 'create_contact', input: { email } }]);
        })
        .mockImplementationOnce(async (request: ProviderRequest) => {
          expect(toolResult(request, 'create_contact')).toMatchObject({
            error: 'VALIDATION_ERROR',
            issues: [{ field: 'name' }],
          });
          // Compatibilidad con la llamada real que disparó el incidente: número nacional MX.
          return completion('', [
            { name: 'create_contact', input: { name: 'Client Test', email, phone: '5500009090' } },
          ]);
        })
        .mockImplementationOnce(async (request: ProviderRequest) => {
          const result = toolResult(request, 'create_contact') as {
            id: string;
            contact_id: string;
          };
          expect(result.contact_id).toBe(result.id);
          contactId = result.contact_id;
          const stored = await prisma.contact.findFirstOrThrow({ where: { id: contactId } });
          expect(stored).toMatchObject({ email, phone, tenantId: tenant.id });
          return completion(quoted);
        });
      const quote = await send('Quiero comprar dos sueros. Registra mi contacto.');
      expect(quote.handled).toBe(true);
      const requests = mockCompletion.mock.calls.map(([request]) => request as ProviderRequest);
      const advertised = requests[0].tools.map(({ function: tool }) => tool);
      expect(advertised.map(({ name }) => name)).toEqual(
        expect.arrayContaining([...CUSTOMER_SALES_TOOLS]),
      );
      expect(advertised.map(({ name }) => name)).not.toEqual(
        expect.arrayContaining(['adjust_stock']),
      );
      expect(advertised.map(({ name }) => name)).not.toEqual(
        expect.arrayContaining(['create_board_item']),
      );
      expect(
        advertised.find(({ name }) => name === 'create_contact')?.parameters.properties,
      ).not.toHaveProperty('phone');
      expect(await prisma.order.count({ where: { contactId } })).toBe(0);
      const before = await prisma.product.findUniqueOrThrow({ where: { id: productId } });

      mockCompletion
        .mockImplementationOnce(async (request: ProviderRequest) => {
          expect(request.messages).toEqual(
            expect.arrayContaining([{ role: 'assistant', content: quoted }]),
          );
          return completion('', [
            { name: 'search_products', input: { q: 'JAF-ROY-SUERO' } },
            { name: 'search_contacts', input: {} },
          ]);
        })
        .mockImplementationOnce(async (request: ProviderRequest) => {
          const products = toolResult(request, 'search_products') as { items: { id: string }[] };
          const contacts = toolResult(request, 'search_contacts') as { items: { id: string }[] };
          expect(contacts.items[0].id).toBe(contactId);
          expect(products.items[0].id).toBe(productId);
          return completion('', [
            { name: 'create_order', input: { contactId, items: [{ productId, quantity: 2 }] } },
            { name: 'adjust_stock', input: { productId, delta: 10, reason: 'restock' } },
            { name: 'create_board_item', input: { title: 'Must not be written' } },
          ]);
        })
        .mockImplementationOnce(async (request: ProviderRequest) => {
          expect(toolResult(request, 'create_order')).toMatchObject({
            status: 'pending',
            total: '1798',
          });
          expect(toolResult(request, 'adjust_stock')).toMatchObject({ error: 'TOOL_NOT_ALLOWED' });
          expect(toolResult(request, 'create_board_item')).toMatchObject({
            error: 'TOOL_NOT_ALLOWED',
          });
          return completion('Tu pedido quedó registrado.');
        });
      const confirmed = await send('Sí, confirmo el pedido.');
      expect(confirmed.handled).toBe(true);
      const order = await prisma.order.findFirstOrThrow({
        where: { contactId },
        include: { items: true, movements: true },
      });
      expect(order.items).toEqual([expect.objectContaining({ productId, quantity: 2 })]);
      expect(order.movements).toEqual([
        expect.objectContaining({ productId, delta: -2, reason: 'sale', createdBy: owner.id }),
      ]);
      expect((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock).toBe(
        before.stock - 2,
      );
      expect(await prisma.boardItem.count()).toBe(seededItemCount);
      expect(
        await prisma.aiToolCall.findMany({
          where: { runId: quote.runId, toolName: 'create_contact' },
          orderBy: { iteration: 'asc' },
          select: { status: true },
        }),
      ).toEqual([{ status: 'failed' }, { status: 'completed' }]);
      expect(
        await prisma.aiToolCall.count({
          where: { runId: confirmed.runId, toolName: 'create_order', status: 'completed' },
        }),
      ).toBe(1);
      expect(
        await prisma.aiTraceStep.count({
          where: { runId: confirmed.runId, stepType: 'tool_rejected' },
        }),
      ).toBe(2);
      expect(enqueue).toHaveBeenCalledTimes(2);

      const logs = [...warn.mock.calls, ...info.mock.calls]
        .map(([entry]) => String(entry))
        .filter((entry) => entry.includes('"service":"InternalToolRunner"'));
      expect(logs.join('\n')).toMatch(/internal_tool\.validation_failed/);
      expect(logs.join('\n')).toMatch(/internal_tool\.rejected/);
      expect(logs.join('\n')).toMatch(/internal_tool\.invoked/);
      expect(logs.join('\n')).not.toContain(email);
      expect(logs.join('\n')).not.toContain(phone);
    });
  }, 30_000);
});
