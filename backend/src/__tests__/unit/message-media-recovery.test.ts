import { createHash } from 'crypto';
import { Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import { MediaValidationStream } from '../../services/media/media-validation-stream';
import { MessageMediaService } from '../../services/media/message-media.service';
import { GoogleProviderError } from '../../services/ine/google-auth';
import { runWithTenant } from '../../database/tenant-context';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=',
  'base64',
);
function sqlText(query: unknown): string {
  const strings = (query as { strings?: string[] }).strings ?? (query as string[]);
  return Array.isArray(strings) ? strings.join('?') : '';
}

function setup() {
  const row: any = {
    id: 'att',
    tenantId: TEST_TENANT_ID,
    messageId: 'msg',
    providerMediaId: 'media',
    communicationLineId: 'original-line',
    providerPhoneNumberId: 'phone',
    processingState: 'pending',
    attempts: 0,
    fileSizeBytes: BigInt(0),
    mimeType: 'image/png',
    originalFilename: 'sample.png',
    message: {
      id: 'msg',
      conversationId: 'conv',
      messageType: 'image',
      meta: {},
      conversation: { meta: { communicationLineId: 'changed-line' } },
    },
  };
  const prisma: any = {
    attachment: {
      findMany: jest.fn().mockResolvedValue([row]),
      updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
        if (where.id) {
          if (
            (where.tenantId !== undefined && row.tenantId !== where.tenantId) ||
            (where.processingState !== undefined &&
              row.processingState !== where.processingState) ||
            (where.attempts !== undefined && row.attempts !== where.attempts)
          )
            return { count: 0 };
          Object.assign(
            row,
            Object.fromEntries(
              Object.entries(data).filter(
                ([, v]) => typeof v !== 'object' || v === null || v instanceof Date,
              ),
            ),
          );
        }
        return { count: 1 };
      }),
    },
    $queryRaw: jest.fn().mockImplementation(async (query: unknown) => {
      const text = sqlText(query);
      const values = ((query as { values?: unknown[] }).values ?? []) as unknown[];
      if (text.includes('SELECT clock_timestamp() AS now')) return [{ now: new Date() }];
      if (text.includes('WITH claimed AS')) {
        if (row.processingState !== 'pending' || row.attempts !== values[2]) return [];
        row.processingState = 'processing';
        row.attempts += 1;
        row.lockedAt = new Date();
        return [{ attempts: row.attempts }];
      }
      if (text.includes('RETURNING locked_at AS "lockedAt"')) {
        if (row.processingState !== 'processing' || row.attempts !== values[2]) return [];
        row.lockedAt = new Date();
        return [{ lockedAt: row.lockedAt }];
      }
      return [];
    }),
    $executeRaw: jest.fn().mockImplementation(async (query: unknown) => {
      const text = sqlText(query);
      const values = ((query as { values?: unknown[] }).values ?? []) as unknown[];
      if (text.includes('next_attempt_at = clock_timestamp()')) {
        const [state, code, , , , generation] = values;
        if (row.processingState !== 'processing' || row.attempts !== generation) return 0;
        row.processingState = state;
        row.lastErrorCode = code;
        row.lockedAt = null;
        row.nextAttemptAt = new Date();
        return 1;
      }
      return 0;
    }),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
  const provider: any = {
    downloadMediaStream: jest.fn().mockImplementation(async () => Readable.from([png])),
  };
  let uploaded = false;
  const info = {
    storageKey: `${TEST_TENANT_ID}/conversations/original-line/conv/att-sample.png`,
    mimeType: 'image/png',
    fileSizeBytes: BigInt(png.length),
    checksumMd5: createHash('md5').update(png).digest('hex'),
    checksumSha256: createHash('sha256').update(png).digest('hex'),
    driveFileId: null,
    driveFolderId: null,
  };
  const storage: any = {
    key: (_tenant: string, _line: string, _conv: string, id: string) =>
      `${TEST_TENANT_ID}/conversations/original-line/conv/${id}-sample.png`,
    recover: jest.fn().mockImplementation(async () => (uploaded ? info : null)),
    put: jest.fn().mockImplementation(async (input: any) => {
      await pipeline(
        input.stream,
        new MediaValidationStream(input.mimeType, input.kind, input.expectedHash),
        new Writable({
          write(_chunk, _encoding, cb) {
            cb();
          },
        }),
      );
      uploaded = true;
      return info;
    }),
  };
  const notifier: any = {
    isEnabled: () => true,
    notifyCritical: jest.fn().mockResolvedValue(undefined),
  };
  const cache = { delete: jest.fn().mockResolvedValue(true) };
  return {
    row,
    prisma,
    provider,
    storage,
    notifier,
    cache,
    service: new MessageMediaService(prisma, provider, notifier, storage, cache),
  };
}
const TEST_TENANT_ID = '11111111-1111-4111-8111-111111111111';
/** Ejecuta el cuerpo del test dentro de un contexto de tenant (extensión Prisma / requireTenantId). */
const itTenant = (name: string, fn: () => unknown): void => {
  it(name, async () => {
    await runWithTenant(TEST_TENANT_ID, async () => fn());
  });
};

itTenant('stores a GCS path only after stream validation and emits a fresh update event', async () => {
  const { service, storage, row, notifier, provider, cache } = setup();
  await service.reconcile();
  expect(row.processingState).toBe('stored');
  expect(row.storageKey).toBe(
    `${TEST_TENANT_ID}/conversations/original-line/conv/att-sample.png`,
  );
  expect(row.driveFileId).toBeNull();
  expect(cache.delete).toHaveBeenCalledWith('media', 'original-line');
  expect(provider.downloadMediaStream).toHaveBeenCalledWith('media', {
    lineExternalIdentifier: 'phone',
    allowDefault: false,
  });
  expect(storage.put).toHaveBeenCalledWith(
    expect.objectContaining({ attachmentId: 'att', stream: expect.any(Readable) }),
  );
  const event = notifier.notifyCritical.mock.calls[0][1];
  expect(event.eventId).not.toBe('msg');
  expect(event.notificationPatch).toBeUndefined();
  expect(event.eventType).toBe('conversation.updated');
});
itTenant('recovers a successful upload after database failure without downloading expired provider media or duplicating GCS objects', async () => {
  const { service, prisma, provider, storage, row } = setup();
  prisma.$transaction.mockRejectedValueOnce(new Error('database unavailable'));
  await service.reconcile();
  expect(row.processingState).toBe('pending');
  provider.downloadMediaStream.mockRejectedValue(new Error('MEDIA_HTTP_404'));
  await service.reconcile();
  expect(row.processingState).toBe('stored');
  expect(provider.downloadMediaStream).toHaveBeenCalledTimes(1);
  expect(storage.put).toHaveBeenCalledTimes(1);
});
itTenant('leaves the message intact and retries a temporary storage failure', async () => {
  const { service, row, storage } = setup();
  storage.put.mockRejectedValueOnce(new GoogleProviderError('GCS_UPLOAD_429', true));
  await service.reconcile();
  expect(row.processingState).toBe('pending');
  expect(row.messageId).toBe('msg');
  expect(row.lastErrorCode).toBe('GCS_UPLOAD_429');
});
itTenant('fails closed for a permanent format error without uploading or publishing readiness', async () => {
  const { service, row, provider, storage, notifier } = setup();
  provider.downloadMediaStream.mockResolvedValue(Readable.from([Buffer.from('not an image')]));
  await service.reconcile();
  expect(row.processingState).toBe('failed');
  expect(row.storageKey).toBeUndefined();
  expect(notifier.notifyCritical).not.toHaveBeenCalled();
});
itTenant('does no provider or storage work when another worker wins the claim', async () => {
  const { service, prisma, provider, storage, cache } = setup();
  const queryRaw = prisma.$queryRaw.getMockImplementation();
  prisma.$queryRaw.mockImplementation(async (query: unknown) =>
    sqlText(query).includes('WITH claimed AS') ? [] : queryRaw(query),
  );
  await service.reconcile();
  expect(provider.downloadMediaStream).not.toHaveBeenCalled();
  expect(storage.put).not.toHaveBeenCalled();
  expect(cache.delete).not.toHaveBeenCalled();
});
itTenant('does not call the provider or storage after losing the lease on renewal', async () => {
  const { service, prisma, provider, storage, cache, row } = setup();
  const queryRaw = prisma.$queryRaw.getMockImplementation();
  prisma.$queryRaw.mockImplementation(async (query: unknown) =>
    sqlText(query).includes('RETURNING locked_at AS "lockedAt"') ? [] : queryRaw(query),
  );
  await service.reconcile();
  expect(row.processingState).toBe('processing');
  expect(provider.downloadMediaStream).not.toHaveBeenCalled();
  expect(storage.put).not.toHaveBeenCalled();
  expect(cache.delete).not.toHaveBeenCalled();
});
itTenant('rejects a stale completion after another owner advances the generation', async () => {
  const { service, prisma, provider, storage, notifier, row } = setup();
  prisma.$transaction.mockImplementation(async (fn: any) => {
    row.attempts += 1;
    row.processingState = 'processing';
    return fn(prisma);
  });
  await service.reconcile();
  expect(row.processingState).toBe('processing');
  expect(notifier.notifyCritical).not.toHaveBeenCalled();
  expect(provider.downloadMediaStream).toHaveBeenCalled();
  expect(storage.put).toHaveBeenCalled();
});
