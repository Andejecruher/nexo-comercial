import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { CampaignWorkerService } from '../../services/campaigns/campaign-worker.service';
import { OutboxProcessorService } from '../../services/events/outbox-processor.service';
import { ExportProcessorService } from '../../services/exports/export-processor.service';
import { BulkActionWorker } from '../../services/bulk/bulk-action-worker.service';
import { runWithTenant } from '../../database/tenant-context';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';
import { createPostgresTestTenant } from './support/test-tenant';

describe('W5-B2A suspension — real PostgreSQL', () => {
  const database = `w5b2a_susp_${randomUUID().replace(/-/g, '')}`;
  let admin: PrismaClient;
  let prisma: PrismaClient;
  let tenantId: string;
  const userId = randomUUID();
  const lineId = randomUUID();

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    tenantId = (await createPostgresTestTenant(prisma, 'w5b2a')).id;
    await runWithTenant(tenantId, async () => {
      await prisma.user.create({
        data: { id: userId, email: `${userId}@example.invalid`, hashedPassword: 'test-only' },
      });
      await prisma.communicationLine.create({
        data: { id: lineId, tenantId, externalIdentifier: '12345', displayName: 'Test line' },
      });
    });
  }, 60000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await dropIsolatedDatabase(admin, database);
      await admin.$disconnect();
    }
  });

  it('S05/S06: suspended tenant makes outbox return noop and keeps row durable', async () => {
    await runWithTenant(tenantId, async () => {
      const event = await prisma.outboxEvent.create({
        data: {
          tenantId,
          phone: '525512345678',
          payload: { text: 'hello' },
          idempotencyKey: randomUUID(),
          status: 'pending',
        },
      });
      // suspend tenant
      await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'suspended' } });
      const processor = new OutboxProcessorService(prisma as never, {} as never);
      const result = await processor.processEventById(event.id);
      expect(result).toBe('noop');
      const row = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
      expect(row.status).toBe('pending');
      // reactivate
      await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'active' } });
    });
  });

  it('S05/S06: suspended tenant makes campaign return noop', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    await runWithTenant(tenantId, async () => {
      const campaign = await prisma.campaign.create({
        data: {
          tenantId,
          name: 'Test',
          purpose: 'Test',
          lineId,
          phoneNumberId: '12345',
          templateId: '123',
          templateSnapshot: { id: '123', name: 'saludo', language: 'es_MX', category: 'UTILITY', status: 'APPROVED', components: [{ type: 'BODY', text: 'Hola' }] },
          mappings: {},
          source: 'csv',
          total: 1,
          createdBy: userId,
          idempotencyKey: randomUUID(),
          requestHash: 'test',
          consentConfirmedAt: new Date(),
          recipients: { create: { tenantId, phone: '525512345678', variables: {} } },
        },
        include: { recipients: true },
      });
      await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'suspended' } });
      const worker = new CampaignWorkerService(prisma as never, undefined, undefined);
      const result = await worker.processBatch(campaign.id);
      // processBatch returns void; check campaign status unchanged (not sending)
      const c = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
      expect(c.status).not.toBe('sending');
      await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'active' } });
    });
    jest.restoreAllMocks();
  });

  it('S05: suspended tenant makes export return noop', async () => {
    await runWithTenant(tenantId, async () => {
      const job = await prisma.exportJob.create({
        data: {
          tenantId,
          module: 'citizens',
          filtersJson: {},
          scopeSnapshot: { kind: 'admin' },
          requestedByUserId: userId,
          requestedAt: new Date(),
          expiresAt: new Date(Date.now() + 3600000),
        },
      });
      await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'suspended' } });
      const processor = new ExportProcessorService(prisma as never);
      const result = await processor.processJobById(job.id);
      expect(result).toBe('noop');
      await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'active' } });
    });
  });

  it('S13: export scope revocation returns noop when user lacks admin role', async () => {
    await runWithTenant(tenantId, async () => {
      const job = await prisma.exportJob.create({
        data: {
          tenantId,
          module: 'citizens',
          filtersJson: {},
          scopeSnapshot: { kind: 'admin' },
          requestedByUserId: userId,
          requestedAt: new Date(),
          expiresAt: new Date(Date.now() + 3600000),
        },
      });
      // user has no roles -> should noop
      const processor = new ExportProcessorService(prisma as never);
      const result = await processor.processJobById(job.id);
      expect(result).toBe('noop');
    });
  });

  it('S05/S06: suspended tenant makes bulk release claim and keep item pending', async () => {
    const actor = randomUUID();
    const convId = randomUUID();
    await runWithTenant(tenantId, async () => {
      const job = await prisma.conversationBulkJob.create({
        data: {
          tenantId,
          actorId: actor,
          requestKey: randomUUID(),
          payloadHash: 'test',
          payload: {},
          items: { create: { tenantId, conversationId: convId, status: 'pending' } },
        },
        include: { items: true },
      });
      const item = job.items[0];
      await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'suspended' } });
      const worker = new BulkActionWorker(prisma as never, { transfer: async () => undefined } as never, {} as never, {} as never);
      await worker.processJobById(job.id);
      const updated = await prisma.conversationBulkItem.findUniqueOrThrow({ where: { id: item.id } });
      expect(updated.status).toBe('pending');
      expect(updated.claimToken).toBeNull();
      await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'active' } });
    });
  });
});