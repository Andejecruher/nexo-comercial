import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import { MessageType } from '@prisma/client';
import { PrismaService } from '../../services/prisma.service';
import { MessageRepository } from '../../repositories/message.repository';
import { MessageService } from '../../services/message.service';
import { OutboxProcessorService } from '../../services/events/outbox-processor.service';
import { MessageMediaService } from '../../services/media/message-media.service';
import { PrivateMediaStore } from '../../services/whatsapp/private-media.store';
import { reconcilePendingBackgroundTasks } from '../../services/tasks/background-task-reconciler.service';
import type { BackgroundTaskDispatcher } from '../../services/tasks/cloud-tasks-dispatcher.service';
import { runWithTenant } from '../../database/tenant-context';

const prisma = new PrismaService();
const tenants: string[] = [];
const users: string[] = [];
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=',
  'base64',
);

jest.setTimeout(30000);

async function createTenant(label: string): Promise<string> {
  const slug = `${label}-${randomUUID().slice(0, 8)}`.toLowerCase();
  const tenant = await prisma.tenant.create({
    data: {
      name: `Media post-commit ${label}`,
      slug,
      contactEmail: `${slug}@example.test`,
      timezone: 'America/Mexico_City',
      currency: 'MXN',
      status: 'active',
    },
    select: { id: true },
  });
  tenants.push(tenant.id);
  return tenant.id;
}

async function createSender(): Promise<string> {
  const user = await prisma.user.create({
    data: {
      email: `sender-${randomUUID()}@example.test`,
      hashedPassword: 'synthetic-password-hash',
      fullName: 'Synthetic Sender',
    },
    select: { id: true },
  });
  users.push(user.id);
  return user.id;
}

async function createConversation(tenantId: string) {
  return runWithTenant(tenantId, async () => {
    const phone = `521${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
    const citizen = await prisma.citizen.create({ data: { tenantId, phone } });
    const conversation = await prisma.conversation.create({
      data: { tenantId, citizenId: citizen.id },
    });
    const line = await prisma.communicationLine.create({
      data: {
        tenantId,
        displayName: 'Media post-commit line',
        channel: 'whatsapp',
        externalIdentifier: `w35-media-${randomUUID()}`,
      },
    });
    await prisma.conversationMeta.create({
      data: { tenantId, conversationId: conversation.id, communicationLineId: line.id },
    });
    await new MessageRepository(prisma).create({
      conversationId: conversation.id,
      body: 'inbound opens the 24h window',
      direction: 'inbound',
      messageType: MessageType.text,
      externalMessageId: `wamid.media.${randomUUID()}`,
      meta: { eventTimestamp: String(Math.floor(Date.now() / 1000) - 60) },
    });
    return { conversationId: conversation.id, phone, lineId: line.id };
  });
}

function makeUploader() {
  const uploadedIds: string[] = [];
  return {
    uploadedIds,
    provider: {
      uploadMedia: jest.fn(async () => {
        const id = `provider-media-${randomUUID()}`;
        uploadedIds.push(id);
        return { id };
      }),
    },
  };
}

function makeDispatcher(overrides: Partial<BackgroundTaskDispatcher> = {}) {
  const calls: Record<string, string[]> = {
    outbox: [],
    media: [],
    inbox: [],
    realtime: [],
    export: [],
    batch: [],
  };
  const dispatcher: BackgroundTaskDispatcher = {
    dispatchOutboxEvent: async (id: string) => {
      calls.outbox.push(id);
    },
    dispatchMediaAttachment: async (id: string) => {
      calls.media.push(id);
    },
    dispatchInboxEvent: async (id: string) => {
      calls.inbox.push(id);
    },
    dispatchRealtimeEvent: async (id: string) => {
      calls.realtime.push(id);
    },
    dispatchExportJob: async (id: string) => {
      calls.export.push(id);
    },
    dispatchBatchEvent: async (phone: string, generation: number) => {
      calls.batch.push(`${phone}:${generation}`);
    },
    ...overrides,
  };
  return { dispatcher, calls };
}

function sendMedia(service: MessageService, conversationId: string, senderId: string) {
  return service.sendMedia(
    {
      conversationId,
      senderId,
      idempotencyKey: `idem-media-${randomUUID()}`,
      caption: 'Adjunto',
    },
    { buffer: png, mimeType: 'image/png', filename: 'foto.png' },
  );
}

beforeEach(() => {
  jest.spyOn(PrivateMediaStore.prototype, 'put').mockResolvedValue(undefined);
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const tenantId of tenants.splice(0)) {
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
  }
  for (const id of users.splice(0)) {
    await prisma.user.deleteMany({ where: { id } });
  }
});

afterAll(async () => {
  await prisma.disconnect();
});

describe('MessageService.sendMedia — post-commit evidence on real PostgreSQL', () => {
  it('commits attachment, message and outbox before invoking the media dispatcher', async () => {
    const tenantId = await createTenant('commit');
    const senderId = await createSender();
    const { conversationId, phone } = await createConversation(tenantId);
    const uploader = makeUploader();
    const outbox = new OutboxProcessorService(
      prisma,
      uploader.provider as never,
      undefined as never,
    );
    let observed: {
      attachmentId?: string;
      messageId?: string | null;
      processingState?: string;
      outboxPresent?: boolean;
      messageOutboxVisible?: boolean;
    } = {};
    const { dispatcher } = makeDispatcher({
      dispatchOutboxEvent: async () => undefined,
      dispatchMediaAttachment: async (id: string) => {
        const attachment = await prisma.attachment.findUniqueOrThrow({
          where: { id },
          include: { message: true },
        });
        const outboxRow = await prisma.outboxEvent.findFirst({
          where: { tenantId, conversationId },
          orderBy: { createdAt: 'desc' },
        });
        observed = {
          attachmentId: id,
          messageId: attachment.messageId,
          processingState: attachment.processingState,
          outboxPresent: outboxRow !== null,
          messageOutboxVisible: attachment.message?.id === outboxRow?.conversationId ? false : Boolean(attachment.messageId),
        };
      },
    });
    const service = new MessageService(
      new MessageRepository(prisma),
      outbox,
      undefined,
      prisma,
      uploader.provider as never,
      undefined,
      undefined,
      dispatcher,
    );

    const result = await runWithTenant(tenantId, () =>
      sendMedia(service, conversationId, senderId),
    );

    expect(result.isReplay).toBe(false);
    expect(result.message.conversationId).toBe(conversationId);
    expect(result.message.idempotencyKey).toMatch(/^idem-media-/);
    const attachment = await runWithTenant(tenantId, () =>
      prisma.attachment.findFirstOrThrow({ where: { messageId: result.message.id } }),
    );
    const outboxRow = await runWithTenant(tenantId, () =>
      prisma.outboxEvent.findFirstOrThrow({ where: { conversationId } }),
    );
    expect(observed).toEqual({
      attachmentId: attachment.id,
      messageId: result.message.id,
      processingState: 'pending',
      outboxPresent: true,
      messageOutboxVisible: true,
    });
    expect(outboxRow.phone).toBe(phone);
    expect(uploader.uploadedIds).toContain(attachment.providerMediaId);
  });

  it('rolls back attachment and outbox and emits no dispatch when the transaction fails', async () => {
    const tenantId = await createTenant('rollback');
    const senderId = await createSender();
    const { conversationId } = await createConversation(tenantId);
    const uploader = makeUploader();
    const outbox = new OutboxProcessorService(prisma, uploader.provider as never, undefined as never);
    const mediaDispatch = jest.fn(async () => undefined);
    const { dispatcher } = makeDispatcher({
      dispatchOutboxEvent: async () => undefined,
      dispatchMediaAttachment: mediaDispatch,
    });
    const notifier = {
      isEnabled: () => true,
      notifyCritical: async () => {
        throw new Error('forced rollback inside transaction');
      },
    };
    const service = new MessageService(
      new MessageRepository(prisma),
      outbox,
      notifier as never,
      prisma,
      uploader.provider as never,
      undefined,
      undefined,
      dispatcher,
    );
    const idempotencyKey = `idem-rollback-${randomUUID()}`;

    await expect(
      runWithTenant(tenantId, () =>
        service.sendMedia(
          { conversationId, senderId, idempotencyKey, caption: 'Rollback' },
          { buffer: png, mimeType: 'image/png', filename: 'rollback.png' },
        ),
      ),
    ).rejects.toThrow('forced rollback inside transaction');

    expect(mediaDispatch).not.toHaveBeenCalled();
    const state = await runWithTenant(tenantId, async () => ({
      message: await prisma.message.findUnique({
        where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
      }),
      outbox: await prisma.outboxEvent.findUnique({
        where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
      }),
      attachment: await prisma.attachment.findFirst({
        where: { providerMediaId: uploader.uploadedIds[0] },
      }),
    }));
    expect(state).toEqual({ message: null, outbox: null, attachment: null });
  });

  it('keeps the attachment durable when media dispatch fails and lets the reconciler recover it', async () => {
    const tenantId = await createTenant('dispatch-fail');
    const senderId = await createSender();
    const { conversationId } = await createConversation(tenantId);
    const uploader = makeUploader();
    const outbox = new OutboxProcessorService(prisma, uploader.provider as never, undefined as never);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { dispatcher } = makeDispatcher({
      dispatchOutboxEvent: async () => undefined,
      dispatchMediaAttachment: async () => {
        throw new Error('cloud tasks unavailable');
      },
    });
    const service = new MessageService(
      new MessageRepository(prisma),
      outbox,
      undefined,
      prisma,
      uploader.provider as never,
      undefined,
      undefined,
      dispatcher,
    );

    const result = await runWithTenant(tenantId, () =>
      sendMedia(service, conversationId, senderId),
    );
    expect(result.isReplay).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      '[MessageService] media dispatch failed, recoverable by reconciler',
      expect.objectContaining({ error: 'cloud tasks unavailable' }),
    );
    const attachment = await runWithTenant(tenantId, () =>
      prisma.attachment.findFirstOrThrow({ where: { messageId: result.message.id } }),
    );

    const recovery = makeDispatcher();
    const reconciliation = await reconcilePendingBackgroundTasks(
      prisma,
      recovery.dispatcher,
      { maxPerType: 250, pageSize: 50 },
    );
    expect(reconciliation.failed).toBe(0);
    expect(recovery.calls.media).toContain(attachment.id);
    const stillPending = await runWithTenant(tenantId, () =>
      prisma.attachment.findUniqueOrThrow({ where: { id: attachment.id } }),
    );
    expect(stillPending.processingState).toBe('pending');
  });

  it('claims a pending attachment once when two processing signals race', async () => {
    const tenantId = await createTenant('duplicate');
    const senderId = await createSender();
    const { conversationId } = await createConversation(tenantId);
    const uploader = makeUploader();
    const outbox = new OutboxProcessorService(prisma, uploader.provider as never, undefined as never);
    const service = new MessageService(
      new MessageRepository(prisma),
      outbox,
      undefined,
      prisma,
      uploader.provider as never,
    );
    const result = await runWithTenant(tenantId, () =>
      sendMedia(service, conversationId, senderId),
    );
    const attachment = await runWithTenant(tenantId, () =>
      prisma.attachment.findFirstOrThrow({ where: { messageId: result.message.id } }),
    );

    const download = jest.fn(async () => Readable.from([png]));
    const put = jest.fn(async ({ key }: { key: string }) => ({
      storageKey: key,
      fileSizeBytes: BigInt(png.length),
      mimeType: 'image/png',
    }));
    const storage = {
      key: (
        tenant: string,
        lineId: string,
        conversation: string,
        attachmentId: string,
        filename: string,
      ) => `${tenant}/conversations/${lineId}/${conversation}/${attachmentId}-${filename}`,
      recover: jest.fn(async () => null),
      put,
    };
    const media = new MessageMediaService(
      prisma,
      { downloadMediaStream: download } as never,
      undefined,
      storage as never,
      { delete: jest.fn(async () => true) } as never,
    );

    const results = await Promise.all([
      media.processAttachment(attachment.id),
      media.processAttachment(attachment.id),
    ]);

    expect(results.sort()).toEqual(['noop', 'processed']);
    expect(download).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
    const stored = await runWithTenant(tenantId, () =>
      prisma.attachment.findUniqueOrThrow({ where: { id: attachment.id } }),
    );
    expect(stored.processingState).toBe('stored');
    expect(stored.attempts).toBe(1);
  });

  it('persistMessageWithOutbox keeps the pending attachment recoverable by the reconciler', async () => {
    const tenantId = await createTenant('persist-outbox');
    const senderId = await createSender();
    const { conversationId, phone } = await createConversation(tenantId);
    const uploader = makeUploader();
    const outbox = new OutboxProcessorService(prisma, uploader.provider as never, undefined as never);
    const service = new MessageService(
      new MessageRepository(prisma),
      outbox,
      undefined,
      prisma,
      uploader.provider as never,
    );
    const conv = await runWithTenant(tenantId, () =>
      new MessageRepository(prisma).findConversationWithCitizenPhone(conversationId),
    );
    expect(conv).not.toBeNull();
    const idempotencyKey = `idem-persist-${randomUUID()}`;
    const storageKey = `provider-media-${randomUUID()}`;
    const payload = {
      messaging_product: 'whatsapp' as const,
      recipient_type: 'individual' as const,
      to: phone,
      type: 'text' as const,
      text: { body: 'persist' },
    };

    const message = await runWithTenant(tenantId, () =>
      (
        service as unknown as {
          persistMessageWithOutbox: (
            params: Record<string, unknown>,
            conversation: NonNullable<typeof conv>,
            ticketId: string | undefined,
            body: typeof payload,
          ) => Promise<{ id: string }>;
        }
      ).persistMessageWithOutbox(
        {
          conversationId,
          body: 'persist',
          messageType: MessageType.text,
          senderId,
          idempotencyKey,
          attachment: {
            storageKey,
            mimeType: 'image/png',
            fileSizeBytes: BigInt(png.length),
            originalFilename: 'persist.png',
          },
        },
        conv!,
        undefined,
        payload,
      ),
    );

    const attachment = await runWithTenant(tenantId, () =>
      prisma.attachment.findFirstOrThrow({ where: { messageId: message.id } }),
    );
    const outboxRow = await runWithTenant(tenantId, () =>
      prisma.outboxEvent.findUnique({
        where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
      }),
    );
    expect(attachment.processingState).toBe('pending');
    expect(attachment.providerMediaId).toBe(storageKey);
    expect(outboxRow).not.toBeNull();

    const recovery = makeDispatcher();
    const reconciliation = await reconcilePendingBackgroundTasks(
      prisma,
      recovery.dispatcher,
      { maxPerType: 250, pageSize: 50 },
    );
    expect(reconciliation.failed).toBe(0);
    expect(recovery.calls.media).toContain(attachment.id);
  });
});
