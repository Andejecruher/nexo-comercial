import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { MessageService } from '../../services/message.service';
import type { MessageRepository } from '../../repositories/message.repository';
import type { OutboxProcessorService } from '../../services/events/outbox-processor.service';
import type { PrismaService } from '../../services/prisma.service';
import type { WhatsAppProvider } from '../../services/whatsapp/whatsapp.provider';
import type { BackgroundTaskDispatcher } from '../../services/tasks/cloud-tasks-dispatcher.service';
import { PrivateMediaStore } from '../../services/whatsapp/private-media.store';
import { runWithTenant } from '../../database/tenant-context';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=',
  'base64',
);

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const CONVERSATION_ID = '550e8400-e29b-41d4-a716-446655440002';
const ATTACHMENT_ID = 'attachment-media-dispatch-1';

function makeService(options: {
  dispatcher?: unknown;
  repoOverrides?: Record<string, unknown>;
  txOverrides?: Record<string, unknown>;
  events?: string[];
}) {
  const events = options.events ?? [];
  const created = {
    id: 'message-media-dispatch-1',
    conversationId: CONVERSATION_ID,
    sendByUserId: 'agent-1',
    createdAt: new Date('2026-12-21T12:00:00.000Z'),
  };
  const repo = {
    findByIdempotencyKey: jest.fn(async () => null),
    findConversationWithCitizenPhone: jest.fn(async () => ({
      id: CONVERSATION_ID,
      citizen: { phone: '521999888777' },
      meta: { communicationLineId: 'line-1' },
    })),
    customerWindow: jest.fn(async () => ({ isOpen: true })),
    createInTransaction: jest.fn(async () => created),
    ...options.repoOverrides,
  };
  const outbox = {
    enqueue: jest.fn(async () => {
      events.push('outbox:enqueue');
    }),
  };
  const tx = {
    $executeRaw: jest.fn(async () => 1),
    message: { findUnique: jest.fn(async () => null) },
    attachment: { create: jest.fn(async () => ({ id: ATTACHMENT_ID })) },
    outboxEvent: { create: jest.fn(async () => ({})) },
    ...options.txOverrides,
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
      events.push('tx:begin');
      const result = await fn(tx);
      events.push('tx:commit');
      return result;
    }),
  };
  const provider = {
    uploadMedia: jest.fn(async () => ({ id: 'provider-media-1' })),
  };
  const service = new MessageService(
    repo as unknown as MessageRepository,
    outbox as unknown as OutboxProcessorService,
    undefined,
    prisma as unknown as PrismaService,
    provider as unknown as WhatsAppProvider,
    undefined,
    undefined,
    options.dispatcher as BackgroundTaskDispatcher | undefined,
  );
  return { service, repo, outbox, prisma, provider, tx };
}

function send(service: MessageService) {
  return service.sendMedia(
    {
      conversationId: CONVERSATION_ID,
      senderId: 'agent-1',
      idempotencyKey: 'idem-media-dispatch',
      caption: 'Adjunto',
    },
    { buffer: png, mimeType: 'image/png', filename: 'foto.png' },
  );
}

describe('MessageService.sendMedia — post-commit media dispatch', () => {
  beforeEach(() => {
    jest.spyOn(PrivateMediaStore.prototype, 'put').mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('dispatches the persisted attachment after the transaction commits and the outbox is enqueued', async () => {
    const events: string[] = [];
    const dispatched: string[] = [];
    const dispatcher = {
      dispatchMediaAttachment: jest.fn(async (id: string) => {
        events.push(`dispatch:${id}`);
        dispatched.push(id);
        expect(events).toContain('tx:commit');
        expect(events).toContain('outbox:enqueue');
      }),
    };
    const { service } = makeService({ dispatcher, events });

    const result = await runWithTenant(TENANT_ID, () => send(service));

    expect(result.isReplay).toBe(false);
    expect(dispatched).toEqual([ATTACHMENT_ID]);
    expect(events).toEqual([
      'tx:begin',
      'tx:commit',
      'outbox:enqueue',
      `dispatch:${ATTACHMENT_ID}`,
    ]);
  });

  it('keeps the durable attachment recoverable when media dispatch fails after commit', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const dispatcher = {
      dispatchMediaAttachment: jest.fn(async () => {
        throw new Error('cloud tasks unavailable');
      }),
    };
    const { service, outbox, tx } = makeService({ dispatcher });

    const result = await runWithTenant(TENANT_ID, () => send(service));

    expect(result.isReplay).toBe(false);
    expect(tx.attachment.create).toHaveBeenCalledTimes(1);
    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    expect(dispatcher.dispatchMediaAttachment).toHaveBeenCalledWith(ATTACHMENT_ID);
    expect(warn).toHaveBeenCalledWith(
      '[MessageService] media dispatch failed, recoverable by reconciler',
      expect.objectContaining({ attachmentId: ATTACHMENT_ID, error: 'cloud tasks unavailable' }),
    );
  });

  it('works without a dispatcher (polling mode) and leaves recovery to the reconciler', async () => {
    const { service, outbox, provider } = makeService({ dispatcher: undefined });

    const result = await runWithTenant(TENANT_ID, () => send(service));

    expect(result.isReplay).toBe(false);
    expect(provider.uploadMedia).toHaveBeenCalledTimes(1);
    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch or enqueue when the persistence transaction rolls back', async () => {
    const events: string[] = [];
    const dispatcher = { dispatchMediaAttachment: jest.fn(async () => undefined) };
    const { service, repo, outbox } = makeService({
      dispatcher,
      events,
      repoOverrides: {
        createInTransaction: jest.fn(async () => {
          throw new Error('transaction aborted');
        }),
      },
    });

    await expect(runWithTenant(TENANT_ID, () => send(service))).rejects.toThrow(
      'transaction aborted',
    );

    expect(repo.createInTransaction).toHaveBeenCalledTimes(1);
    expect(events).not.toContain('tx:commit');
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(dispatcher.dispatchMediaAttachment).not.toHaveBeenCalled();
  });

  it('returns the replay without redispatching media when the idempotency key already exists', async () => {
    const dispatcher = { dispatchMediaAttachment: jest.fn(async () => undefined) };
    const { service, provider, prisma } = makeService({
      dispatcher,
      repoOverrides: {
        findByIdempotencyKey: jest.fn(async () => ({
          id: 'prior-message',
          conversationId: CONVERSATION_ID,
          sendByUserId: 'agent-1',
        })),
      },
    });

    const result = await runWithTenant(TENANT_ID, () => send(service));

    expect(result.isReplay).toBe(true);
    expect(provider.uploadMedia).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(dispatcher.dispatchMediaAttachment).not.toHaveBeenCalled();
  });
});
