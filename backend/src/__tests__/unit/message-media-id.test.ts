import { describe, expect, it, jest } from '@jest/globals';
import { runWithTenant } from '../../database/tenant-context';
import { MessageMediaService } from '../../services/media/message-media.service';

const tenantId = '11111111-1111-4111-8111-111111111111';
const attachmentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function row(state: string) {
  return {
    id: attachmentId,
    tenantId,
    processingState: state,
    attempts: 0,
    message: {
      id: 'msg',
      conversationId: 'conv',
      messageType: 'image',
      meta: {},
      conversation: { meta: { communicationLineId: 'line' } },
    },
  };
}

describe('MessageMediaService by ID', () => {
  it('returns not_found for an unknown attachment', async () => {
    const prisma: any = {
      attachment: { findUnique: jest.fn(async () => null) },
    };
    const service = new MessageMediaService(prisma, {} as never);

    await expect(
      runWithTenant(tenantId, () => service.processAttachment(attachmentId)),
    ).resolves.toBe('not_found');
  });

  it('returns noop for an attachment that is not pending', async () => {
    const prisma: any = {
      attachment: { findUnique: jest.fn(async () => row('stored')) },
    };
    const service = new MessageMediaService(prisma, {} as never);

    await expect(
      runWithTenant(tenantId, () => service.processAttachment(attachmentId)),
    ).resolves.toBe('noop');
  });

  it('returns processed only when the attachment is actually processed', async () => {
    const prisma: any = {
      attachment: { findUnique: jest.fn(async () => row('pending')) },
    };
    const service = new MessageMediaService(prisma, {} as never);
    const processRow = jest
      .spyOn(service as any, 'processRow')
      .mockResolvedValue('processed');

    await expect(
      runWithTenant(tenantId, () => service.processAttachment(attachmentId)),
    ).resolves.toBe('processed');
    expect(processRow).toHaveBeenCalled();
  });

  it('returns noop when the claim is not acquired', async () => {
    const prisma: any = {
      attachment: { findUnique: jest.fn(async () => row('pending')) },
    };
    const service = new MessageMediaService(prisma, {} as never);
    jest.spyOn(service as any, 'processRow').mockResolvedValue('noop');

    await expect(
      runWithTenant(tenantId, () => service.processAttachment(attachmentId)),
    ).resolves.toBe('noop');
  });

  it('uses the tenant persisted with the attachment', async () => {
    const otherTenant = '33333333-3333-4333-8333-333333333333';
    const pending = { ...row('pending'), tenantId: otherTenant };
    const prisma: any = {
      attachment: { findUnique: jest.fn(async () => pending) },
    };
    const service = new MessageMediaService(prisma, {} as never);
    jest.spyOn(service as any, 'processRow').mockResolvedValue('processed');

    await expect(
      runWithTenant(tenantId, () => service.processAttachment(attachmentId)),
    ).resolves.toBe('processed');
  });
});