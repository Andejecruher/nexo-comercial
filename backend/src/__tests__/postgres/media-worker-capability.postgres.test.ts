import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { PrismaClient } from '@prisma/client';
import { MessageMediaService } from '../../services/media/message-media.service';
import type { PrismaService } from '../../services/prisma.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.4J.3 — media worker acceptance on real PostgreSQL.
 *
 * Two tenants with independent lines. Ownership is rebuilt from persisted
 * rows; the storage and provider are fakes, the arbitration is PostgreSQL.
 */
const admin = new PrismaClient();
const database = `nexo_media_worker_${randomUUID().replace(/-/g, '')}`;

let db: PrismaClient;

interface Fixture {
  tenantId: string;
  lineId: string;
  conversationId: string;
  messageId: string;
  attachmentId: string;
}

async function fixture(options: {
  capabilityEnabled?: boolean;
  lineTenant?: string;
} = {}): Promise<Fixture & { providerMediaId: string }> {
  const suffix = randomUUID().slice(0, 8);
  const tenant = await db.tenant.create({
    data: {
      name: `Media ${suffix}`,
      slug: `media-${suffix}`,
      contactEmail: `media-${suffix}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: 'active',
    },
  });
  const ownLine = await db.communicationLine.create({
    data: {
      tenantId: tenant.id,
      displayName: `Line ${suffix}`,
      channel: 'whatsapp',
      externalIdentifier: `media-line-${suffix}`,
    },
  });
  // The attachment may reference a line of another tenant to prove ownership
  // is revalidated; the conversation keeps its own consistent line.
  const attachmentLine =
    options.lineTenant && options.lineTenant !== tenant.id
      ? await db.communicationLine.create({
          data: {
            tenantId: options.lineTenant,
            displayName: `Foreign line ${suffix}`,
            channel: 'whatsapp',
            externalIdentifier: `foreign-media-line-${suffix}`,
          },
        })
      : ownLine;
  const citizen = await db.citizen.create({ data: { phone: `+5255${Date.now()}${suffix}`, tenantId: tenant.id } });
  const conversation = await db.conversation.create({
    data: { citizenId: citizen.id, tenantId: tenant.id },
  });
  await db.conversationMeta.create({
    data: { conversationId: conversation.id, tenantId: tenant.id, communicationLineId: ownLine.id },
  });
  const message = await db.message.create({
    data: {
      conversationId: conversation.id,
      tenantId: tenant.id,
      direction: 'inbound',
      body: '',
      messageType: 'image',
      externalMessageId: `wamid.${suffix}`,
      meta: { media: { id: `provider-${suffix}`, mime_type: 'image/png' } },
    },
  });
  const providerMediaId = `provider-media-${suffix}`;
  const attachment = await db.attachment.create({
    data: {
      messageId: message.id,
      tenantId: tenant.id,
      communicationLineId: attachmentLine.id,
      providerMediaId,
      storageKey: providerMediaId,
      mimeType: 'image/png',
      fileSizeBytes: 0,
      processingState: 'pending',
    },
  });
  if (options.capabilityEnabled === false) {
    await db.tenantCapability.create({
      data: {
        tenantId: tenant.id,
        capability: 'messaging_media',
        enabled: false,
      },
    });
  }
  return {
    tenantId: tenant.id,
    lineId: attachmentLine.id,
    conversationId: conversation.id,
    messageId: message.id,
    attachmentId: attachment.id,
    providerMediaId,
  };
}

/** Keeps earlier fixture rows out of this test's reconciliation batch. */
async function isolate(f: Fixture): Promise<void> {
  await db.attachment.updateMany({
    where: { processingState: 'pending', id: { not: f.attachmentId } },
    data: { nextAttemptAt: new Date(Date.now() + 86_400_000) },
  });
}

function fakes(overrides: { failStorage?: boolean; failHash?: boolean } = {}) {
  const provider = {
    downloadMediaStream: jest.fn(async () => Readable.from([Buffer.from('fixture-bytes')])),
  };
  const storage = {
    key: (
      _lineId: string,
      _conversationId: string,
      attachmentId: string,
      _fallback: string,
      tenantId: string | null,
    ) =>
      tenantId
        ? `tenants/${tenantId}/messages/${attachmentId}-file.png`
        : `conversations/legacy/${attachmentId}-file.png`,
    recover: jest.fn(async () => null),
    put: jest.fn(async ({ key }: { key: string }) => {
      if (overrides.failStorage) throw new Error('STORAGE_UNAVAILABLE');
      if (overrides.failHash) throw new Error('MEDIA_HASH_MISMATCH');
      return { storageKey: key, fileSizeBytes: 12n, mimeType: 'image/png' };
    }),
  };
  return { provider, storage };
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

it('two concurrent workers claim the same attachment exactly once', async () => {
  const f = await fixture();
  await isolate(f);
  const { provider, storage } = fakes();
  await Promise.all([
    new MessageMediaService(db as unknown as PrismaService, provider as never, undefined, storage as never).reconcile(),
    new MessageMediaService(db as unknown as PrismaService, provider as never, undefined, storage as never).reconcile(),
  ]);
  const stored = await db.attachment.findUniqueOrThrow({ where: { id: f.attachmentId } });
  expect(stored.processingState).toBe('stored');
  expect(stored.storageKey).toBe(`tenants/${f.tenantId}/messages/${f.attachmentId}-file.png`);
  expect(provider.downloadMediaStream).toHaveBeenCalledTimes(1);
  expect(storage.put).toHaveBeenCalledTimes(1);
});

it('parks the job when the media capability is disabled', async () => {
  const f = await fixture({ capabilityEnabled: false });
  await isolate(f);
  const { provider, storage } = fakes();
  const capabilities = new TenantCapabilityService(db as unknown as PrismaService);
  await new MessageMediaService(
    db as unknown as PrismaService,
    provider as never,
    undefined,
    storage as never,
    undefined,
    capabilities,
  ).reconcile();
  const parked = await db.attachment.findUniqueOrThrow({ where: { id: f.attachmentId } });
  expect(parked.processingState).toBe('pending');
  expect(parked.lockedAt).toBeNull();
  expect(provider.downloadMediaStream).not.toHaveBeenCalled();
  expect(storage.put).not.toHaveBeenCalled();
});

it('rejects a line that belongs to another tenant without downloading', async () => {
  const otherLineTenant = await db.tenant.create({
    data: {
      name: 'Other line tenant',
      slug: `other-line-${randomUUID().slice(0, 8)}`,
      contactEmail: 'other@example.test',
      timezone: 'UTC',
      currency: 'MXN',
      status: 'active',
    },
  });
  const f = await fixture({ lineTenant: otherLineTenant.id });
  await isolate(f);
  const { provider, storage } = fakes();
  await new MessageMediaService(
    db as unknown as PrismaService,
    provider as never,
    undefined,
    storage as never,
  ).reconcile();
  const failed = await db.attachment.findUniqueOrThrow({ where: { id: f.attachmentId } });
  expect(failed.processingState).toBe('failed');
  expect(failed.lastErrorCode).toBe('MEDIA_OWNERSHIP_MISMATCH');
  expect(provider.downloadMediaStream).not.toHaveBeenCalled();
  expect(storage.put).not.toHaveBeenCalled();
});

it('keeps the job recoverable after a storage failure', async () => {
  const f = await fixture();
  await isolate(f);
  const { provider, storage } = fakes({ failStorage: true });
  await new MessageMediaService(
    db as unknown as PrismaService,
    provider as never,
    undefined,
    storage as never,
  ).reconcile();
  const retryable = await db.attachment.findUniqueOrThrow({ where: { id: f.attachmentId } });
  expect(retryable.processingState).toBe('pending');
  expect(retryable.attempts).toBe(1);
  expect(retryable.lastErrorCode).toBe('MEDIA_PROCESSING_FAILED');
  expect(retryable.lockedAt).toBeNull();
  expect(provider.downloadMediaStream).toHaveBeenCalledTimes(1);
});

it('processes two tenant contexts concurrently without mixing storage namespaces', async () => {
  const first = await fixture();
  const second = await fixture();
  await db.attachment.updateMany({
    where: { processingState: 'pending', id: { notIn: [first.attachmentId, second.attachmentId] } },
    data: { nextAttemptAt: new Date(Date.now() + 86_400_000) },
  });
  const shared = fakes();
  await Promise.all([
    new MessageMediaService(
      db as unknown as PrismaService,
      shared.provider as never,
      undefined,
      shared.storage as never,
    ).reconcile(),
    new MessageMediaService(
      db as unknown as PrismaService,
      shared.provider as never,
      undefined,
      shared.storage as never,
    ).reconcile(),
  ]);
  const stored = await db.attachment.findMany({
    where: { id: { in: [first.attachmentId, second.attachmentId] } },
    orderBy: { id: 'asc' },
  });
  expect(stored.every((row) => row.processingState === 'stored')).toBe(true);
  for (const row of stored) {
    expect(row.storageKey).toBe(`tenants/${row.tenantId}/messages/${row.id}-file.png`);
  }
  expect(new Set(stored.map((row) => row.tenantId)).size).toBe(2);
  expect(shared.provider.downloadMediaStream).toHaveBeenCalledTimes(2);
  expect(shared.storage.put).toHaveBeenCalledTimes(2);
});

it('fails closed on a content integrity mismatch instead of storing corrupt bytes', async () => {
  const f = await fixture();
  await isolate(f);
  const { provider, storage } = fakes({ failHash: true });
  await new MessageMediaService(
    db as unknown as PrismaService,
    provider as never,
    undefined,
    storage as never,
  ).reconcile();
  const row = await db.attachment.findUniqueOrThrow({ where: { id: f.attachmentId } });
  expect(row.processingState).toBe('failed');
  expect(row.lastErrorCode).toBe('MEDIA_HASH_MISMATCH');
  expect(row.lockedAt).toBeNull();
});

it('the database rejects a manipulated attachment owner that disagrees with the message tenant', async () => {
  const f = await fixture();
  await isolate(f);
  const otherTenant = await db.tenant.create({
    data: {
      name: 'Manipulated owner',
      slug: `manipulated-${randomUUID().slice(0, 8)}`,
      contactEmail: 'manipulated@example.test',
      timezone: 'UTC',
      currency: 'MXN',
      status: 'active',
    },
  });
  await expect(
    db.attachment.update({
      where: { id: f.attachmentId },
      data: { tenantId: otherTenant.id },
    }),
  ).rejects.toThrow(/immutable/);
  const row = await db.attachment.findUniqueOrThrow({ where: { id: f.attachmentId } });
  expect(row.tenantId).toBe(f.tenantId);
});

it('rejects an inactive line instead of using another line credentials', async () => {
  const f = await fixture();
  await isolate(f);
  await db.communicationLine.update({ where: { id: f.lineId }, data: { isActive: false } });
  const { provider, storage } = fakes();
  await new MessageMediaService(
    db as unknown as PrismaService,
    provider as never,
    undefined,
    storage as never,
  ).reconcile();
  const row = await db.attachment.findUniqueOrThrow({ where: { id: f.attachmentId } });
  expect(row.processingState).toBe('failed');
  expect(row.lastErrorCode).toBe('MEDIA_LINE_INACTIVE');
  expect(provider.downloadMediaStream).not.toHaveBeenCalled();
  expect(storage.put).not.toHaveBeenCalled();
});

it('recovers a job left processing by an interrupted worker after the lease expires', async () => {
  const f = await fixture();
  await isolate(f);
  await db.attachment.update({
    where: { id: f.attachmentId },
    data: {
      processingState: 'processing',
      lockedAt: new Date(Date.now() - 60 * 60 * 1000),
      attempts: 1,
    },
  });
  const { provider, storage } = fakes();
  await new MessageMediaService(
    db as unknown as PrismaService,
    provider as never,
    undefined,
    storage as never,
  ).reconcile();
  const row = await db.attachment.findUniqueOrThrow({ where: { id: f.attachmentId } });
  expect(row.processingState).toBe('stored');
  expect(row.lockedAt).toBeNull();
  expect(provider.downloadMediaStream).toHaveBeenCalledTimes(1);
  expect(storage.put).toHaveBeenCalledTimes(1);
});
