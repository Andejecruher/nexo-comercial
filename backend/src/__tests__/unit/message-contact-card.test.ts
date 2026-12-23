import { MessageService } from '../../services/message.service';
import { runWithTenant } from '../../database/tenant-context';

const TEST_TENANT_ID = '11111111-1111-4111-8111-111111111111';
/** Ejecuta el cuerpo del test dentro de un contexto de tenant (extensión Prisma / requireTenantId). */
const itTenant = (name: string, fn: () => unknown): void => {
  it(name, async () => {
    await runWithTenant(TEST_TENANT_ID, async () => fn());
  });
};

function buildService(citizen: Record<string, unknown>) {
  const message = {
    id: 'message-1',
    conversationId: '550e8400-e29b-41d4-a716-446655440001',
    body: 'María González',
    messageType: 'contacts',
    direction: 'outbound',
    createdAt: new Date(),
  };
  const messageRepo = {
    findByIdempotencyKey: jest.fn().mockResolvedValue(null),
    findConversationWithCitizenPhone: jest.fn().mockResolvedValue({
      id: '550e8400-e29b-41d4-a716-446655440001',
      citizen: { phone: '5215511111111' },
      meta: { communicationLineId: '550e8400-e29b-41d4-a716-446655440099' },
    }),
    customerWindow: jest.fn().mockResolvedValue({ isOpen: true }),
    createInTransaction: jest.fn().mockResolvedValue(message),
  };
  const outboxProcessor = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const prisma = {
    citizen: { findUnique: jest.fn().mockResolvedValue(citizen) },
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ outboxEvent: { create: jest.fn().mockResolvedValue({}) } }),
    ),
  };
  const service = new MessageService(
    messageRepo as never,
    outboxProcessor as never,
    undefined,
    prisma as never,
  );
  return { messageRepo, outboxProcessor, prisma, service };
}

describe('MessageService.sendContactMessage', () => {
  itTenant('builds a Meta contacts payload using the SEPOMEX colonia as street', async () => {
    const citizen = {
      id: '550e8400-e29b-41d4-a716-446655440010',
      name: 'María',
      lastName: 'González',
      phone: '+52 1 55-1234-5678',
      email: 'maria@example.com',
      colonia: 'Centro',
    };
    const { messageRepo, outboxProcessor, prisma, service } = buildService(citizen);

    await service.sendContactMessage({
      conversationId: '550e8400-e29b-41d4-a716-446655440001',
      senderId: '550e8400-e29b-41d4-a716-446655440002',
      idempotencyKey: 'contact-card-1',
      citizenId: citizen.id,
    });

    expect(prisma.citizen.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: citizen.id } }),
    );
    expect(messageRepo.createInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        messageType: 'contacts',
        body: 'María González',
        meta: expect.objectContaining({ contactCitizenId: citizen.id }),
      }),
    );
    expect(outboxProcessor.enqueue).toHaveBeenCalledWith(
      '5215511111111',
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: '5215511111111',
        type: 'contacts',
        contacts: [
          {
            name: {
              formatted_name: 'María González',
              first_name: 'María',
              last_name: 'González',
            },
            phones: [{ phone: '5215512345678', type: 'CELL', wa_id: '5215512345678' }],
            emails: [{ email: 'maria@example.com', type: 'WORK' }],
            addresses: [{ street: 'Centro', type: 'HOME' }],
          },
        ],
      },
      'contact-card-1',
      '550e8400-e29b-41d4-a716-446655440001',
      { lineId: '550e8400-e29b-41d4-a716-446655440099' },
    );
  });

  itTenant('omits the address when the citizen has no colonia', async () => {
    const citizen = {
      id: '550e8400-e29b-41d4-a716-446655440010',
      name: 'María',
      lastName: 'González',
      phone: '+52 1 55-1234-5678',
      email: 'maria@example.com',
      colonia: null,
    };
    const { outboxProcessor, service } = buildService(citizen);

    await service.sendContactMessage({
      conversationId: '550e8400-e29b-41d4-a716-446655440001',
      senderId: '550e8400-e29b-41d4-a716-446655440002',
      idempotencyKey: 'contact-card-2',
      citizenId: citizen.id,
    });

    expect(outboxProcessor.enqueue).toHaveBeenCalledWith(
      '5215511111111',
      expect.objectContaining({
        contacts: [
          expect.objectContaining({
            name: { formatted_name: 'María González', first_name: 'María', last_name: 'González' },
          }),
        ],
      }),
      'contact-card-2',
      '550e8400-e29b-41d4-a716-446655440001',
      { lineId: '550e8400-e29b-41d4-a716-446655440099' },
    );
    const contactArg = (outboxProcessor.enqueue as jest.Mock).mock.calls[0][1];
    expect(contactArg.contacts[0].addresses).toBeUndefined();
  });
});
