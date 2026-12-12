import { MessageService } from '../../services/message.service';
import { PrivateMediaStore } from '../../services/whatsapp/private-media.store';
import { PrivateTenantMediaStore } from '../../services/media/private-tenant-media.store';
import { TemplateManagementService } from '../../services/templates/template-management.service';
import { AppError } from '../../utils/app-error';

const tenantA = '00000000-0000-4000-8000-00000000000a';
const lineA = '00000000-0000-4000-8000-0000000000a1';
const lineB = '00000000-0000-4000-8000-0000000000b1';
const conversationId = '00000000-0000-4000-8000-0000000000c1';
const attachmentId = '00000000-0000-4000-8000-0000000000d1';
const senderId = '00000000-0000-4000-8000-0000000000e1';

const png = Buffer.from('89504e470d0a1a0a', 'hex');
const template = {
  id: '123456',
  name: 'saludo',
  language: 'es_MX',
  category: 'UTILITY',
  status: 'APPROVED',
  parameter_format: 'POSITIONAL',
  components: [
    { type: 'HEADER', format: 'IMAGE' },
    { type: 'BODY', text: 'Hola' },
  ],
};

function conversation(tenantId: string | null, lineId: string) {
  return {
    id: conversationId,
    tenantId,
    citizenId: '00000000-0000-4000-8000-0000000000f1',
    citizen: { phone: '+525512345678' },
    meta: { communicationLineId: lineId },
  };
}

describe('MessageService template media ownership', () => {
  afterEach(() => jest.restoreAllMocks());

  it('uploadTemplateMedia rejects a foreign line before uploading anything', async () => {
    jest
      .spyOn(TemplateManagementService.prototype, 'config')
      .mockRejectedValue(AppError.notFound('Línea inexistente'));
    const uploadMedia = jest.fn();
    const service = new MessageService(
      {
        findConversationWithCitizenPhone: jest
          .fn()
          .mockResolvedValue(conversation(tenantA, lineB)),
      } as never,
      {} as never,
      undefined,
      {} as never,
      { uploadMedia } as never,
    );
    await expect(
      service.uploadTemplateMedia(
        { conversationId, lineId: lineB, templateId: '123456', senderId },
        { filename: 'a.png', mimeType: 'image/png', buffer: png },
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(uploadMedia).not.toHaveBeenCalled();
  });

  it('uploadTemplateMedia fails closed without a private bucket, before the provider', async () => {
    jest.spyOn(TemplateManagementService.prototype, 'config').mockResolvedValue({} as never);
    jest
      .spyOn(TemplateManagementService.prototype, 'assertOwnership')
      .mockResolvedValue(template as never);
    const previous = process.env.GCS_PRIVATE_MEDIA_BUCKET;
    delete process.env.GCS_PRIVATE_MEDIA_BUCKET;
    const uploadMedia = jest.fn();
    try {
      const service = new MessageService(
        {
          findConversationWithCitizenPhone: jest
            .fn()
            .mockResolvedValue(conversation(tenantA, lineA)),
        } as never,
        {} as never,
        undefined,
        {} as never,
        { uploadMedia } as never,
      );
      await expect(
        service.uploadTemplateMedia(
          { conversationId, lineId: lineA, templateId: '123456', senderId },
          { filename: 'a.png', mimeType: 'image/png', buffer: png },
        ),
      ).rejects.toMatchObject({ code: 'PRIVATE_MEDIA_NOT_CONFIGURED' });
      expect(uploadMedia).not.toHaveBeenCalled();
    } finally {
      if (previous !== undefined) process.env.GCS_PRIVATE_MEDIA_BUCKET = previous;
    }
  });

  it('uploadTemplateMedia stores tenant media privately and records explicit ownership', async () => {
    jest.spyOn(TemplateManagementService.prototype, 'config').mockResolvedValue({} as never);
    jest
      .spyOn(TemplateManagementService.prototype, 'assertOwnership')
      .mockResolvedValue(template as never);
    jest.spyOn(PrivateMediaStore.prototype, 'put').mockResolvedValue(undefined);
    jest.spyOn(PrivateTenantMediaStore.prototype, 'assertConfigured').mockReturnValue('bucket');
    jest
      .spyOn(PrivateTenantMediaStore.prototype, 'key')
      .mockReturnValue(`tenants/${tenantA}/templates/${attachmentId}/a.png`);
    jest.spyOn(PrivateTenantMediaStore.prototype, 'put').mockResolvedValue({
      storageKey: `tenants/${tenantA}/templates/${attachmentId}/a.png`,
      size: 8n,
      sha256: 'sha',
    });
    const create = jest.fn().mockImplementation(async ({ data }) => data);
    const uploadMedia = jest.fn().mockResolvedValue({ id: '555000111' });
    const service = new MessageService(
      {
        findConversationWithCitizenPhone: jest
          .fn()
          .mockResolvedValue(conversation(tenantA, lineA)),
      } as never,
      {} as never,
      undefined,
      { attachment: { create } } as never,
      { uploadMedia } as never,
    );
    await service.uploadTemplateMedia(
      { conversationId, lineId: lineA, templateId: '123456', senderId },
      { filename: 'a.png', mimeType: 'image/png', buffer: png },
    );
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: tenantA,
        communicationLineId: lineA,
        providerMediaId: '555000111',
        storageKey: `tenants/${tenantA}/templates/${attachmentId}/a.png`,
        uploadedBy: senderId,
        processingState: 'stored',
      }),
    });
  });

  it('sendTemplate never reuses an attachment owned by another tenant', async () => {
    jest
      .spyOn(TemplateManagementService.prototype, 'assertOwnership')
      .mockResolvedValue(template as never);
    const attachmentFindFirst = jest.fn().mockResolvedValue(null);
    const enqueue = jest.fn();
    const prisma = {
      conversation: { findUnique: jest.fn().mockResolvedValue(conversation(tenantA, lineA)) },
      attachment: { findFirst: attachmentFindFirst },
    };
    const service = new MessageService(
      { findByIdempotencyKey: jest.fn().mockResolvedValue(null) } as never,
      { enqueue } as never,
      undefined,
      prisma as never,
    );
    await expect(
      service.sendTemplate({
        conversationId,
        lineId: lineA,
        templateId: '123456',
        values: {},
        attachmentId,
        senderId,
        idempotencyKey: '00000000-0000-4000-8000-0000000000aa',
      }),
    ).rejects.toThrow(/encabezado/i);
    expect(attachmentFindFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: attachmentId,
        tenantId: tenantA,
        communicationLineId: lineA,
      }),
    });
    expect(enqueue).not.toHaveBeenCalled();
  });
});
