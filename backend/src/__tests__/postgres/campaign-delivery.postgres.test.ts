import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, MessageDirection, MessageType, TenantStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { CampaignAnalyticsService } from '../../services/campaigns/campaign-analytics.service';
import {
  campaignStatusDecision,
  projectCampaignDelivery,
} from '../../services/campaigns/campaign-delivery';
import { verifiedTenantCampaignScope } from '../../repositories/campaign-scope';
import { historicalPlatformMessagingScope } from '../../repositories/messaging-scope';
import { MessageRepository } from '../../repositories/message.repository';
import { DeliveryStatusService } from '../../services/whatsapp/delivery-status.service';
import type { ParsedWebhookStatus } from '../../utils/wa-message-parser';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.6G.1–2.6G.3 delivery projection and analytics against real
 * PostgreSQL.
 *
 * Correlation is proven through persisted identity only (wamid + tenant +
 * line + outbox intent + execution). Cross-tenant, cross-line, duplicate,
 * out-of-order and rollback cases are exercised with real constraints and
 * transactions; no Prisma mock is used.
 */
const admin = new PrismaClient();
const database = `nexo_campaign_delivery_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let sequence = 0;

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
}, 120_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

interface Seeded {
  tenantId: string;
  lineId: string;
  phoneNumberId: string;
  userId: string;
  campaignId: string;
  executionId: string;
  recipientId: string;
  outboxId: string;
  wamid: string;
}

async function seed(options: { wamid?: string; dispatchState?: 'queued' | 'uncertain' } = {}): Promise<Seeded> {
  sequence += 1;
  const key = `d${sequence}`;
  const tenant = await db.tenant.create({
    data: {
      name: key,
      slug: `${key}-${randomUUID()}`,
      contactEmail: `${key}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  const phoneNumberId = `66000000${String(sequence).padStart(4, '0')}`;
  const line = await db.communicationLine.create({
    data: {
      tenantId: tenant.id,
      channel: 'whatsapp',
      externalIdentifier: `ext-${key}-${randomUUID()}`,
      displayName: `Line ${key}`,
      whatsappBusinessAccountId: `55000000${String(sequence).padStart(4, '0')}`,
      whatsappPhoneNumberId: phoneNumberId,
      whatsappAccessToken: `token-${key}`,
      whatsappAppSecret: `secret-${key}`,
      whatsappAppId: '123456789',
    },
  });
  const user = await db.user.create({
    data: {
      email: `${key}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  const citizen = await db.citizen.create({
    data: {
      tenantId: tenant.id,
      phone: `+52155${String(sequence).padStart(8, '0')}`,
      consentGiven: true,
      consentAt: new Date(),
    },
  });
  const conversation = await db.conversation.create({
    data: {
      tenantId: tenant.id,
      communicationLineId: line.id,
      citizenId: citizen.id,
    },
  });
  const campaign = await db.campaign.create({
    data: {
      tenantId: tenant.id,
      name: `campaign-${key}`,
      purpose: 'test',
      lineId: line.id,
      phoneNumberId,
      templateId: '900000000000001',
      templateSnapshot: { id: '900000000000001', name: 'promo', language: 'es', status: 'APPROVED', components: [] },
      mappings: {},
      source: 'citizen',
      total: 1,
      createdBy: user.id,
      idempotencyKey: randomUUID(),
      requestHash: randomUUID().replace(/-/g, ''),
      consentConfirmedAt: new Date(),
    },
  });
  const execution = await db.campaignExecution.create({
    data: {
      tenantId: tenant.id,
      campaignId: campaign.id,
      actorUserId: user.id,
      communicationLineId: line.id,
      templateId: campaign.templateId,
      correlationId: `campaign:${campaign.id}:execution`,
      idempotencyKey: randomUUID(),
      status: 'prepared',
      preparedAt: new Date(),
    },
  });
  const recipient = await db.campaignRecipient.create({
    data: {
      campaignId: campaign.id,
      executionId: execution.id,
      citizenId: citizen.id,
      phone: `+52155${String(sequence).padStart(8, '0')}`,
      variables: { 'body.1': 'Hola' },
      status: 'pending',
      dispatchState: options.dispatchState ?? 'queued',
      authorizedAt: new Date(),
      eligibilityCode: 'ELIGIBLE',
    },
  });
  const wamid = options.wamid ?? `wamid.${randomUUID()}`;
  const message = await db.message.create({
    data: {
      tenantId: tenant.id,
      conversationId: conversation.id,
      body: 'campaign:promo',
      direction: MessageDirection.outbound,
      messageType: MessageType.template,
      externalMessageId: wamid,
      idempotencyKey: `msg:${recipient.id}`,
      sendByUserId: user.id,
    },
  });
  const outbox = await db.outboxEvent.create({
    data: {
      tenantId: tenant.id,
      communicationLineId: line.id,
      conversationId: conversation.id,
      messageId: message.id,
      campaignRecipientId: recipient.id,
      actorUserId: user.id,
      phone: recipient.phone,
      payload: {},
      idempotencyKey: `intent:${recipient.id}`,
      correlationId: `tenant:${tenant.id}:campaign:${campaign.id}:recipient:${recipient.id}`,
      status: 'sent',
      wamid,
      sentAt: new Date(),
    },
  });
  return {
    tenantId: tenant.id,
    lineId: line.id,
    phoneNumberId,
    userId: user.id,
    campaignId: campaign.id,
    executionId: execution.id,
    recipientId: recipient.id,
    outboxId: outbox.id,
    wamid,
  };
}

function project(
  seeded: Seeded,
  status: 'sent' | 'delivered' | 'read' | 'failed',
  overrides: Partial<{ tenantId: string; lineId: string; wamid: string }> = {},
) {
  return db.$transaction((tx) =>
    projectCampaignDelivery(tx, {
      tenantId: overrides.tenantId ?? seeded.tenantId,
      lineId: overrides.lineId ?? seeded.lineId,
      wamid: overrides.wamid ?? seeded.wamid,
      status,
      timestamp: new Date(),
    }),
  );
}

describe('campaign delivery correlation', () => {
  it('projects sent -> delivered -> read monotonically', async () => {
    const seeded = await seed();
    const sent = await project(seeded, 'sent');
    expect(sent).toMatchObject({ matched: true, applied: true, status: 'sent', dispatchState: 'accepted' });
    const delivered = await project(seeded, 'delivered');
    expect(delivered).toMatchObject({ matched: true, applied: true, status: 'delivered' });
    const read = await project(seeded, 'read');
    expect(read).toMatchObject({ matched: true, applied: true, status: 'read' });

    const row = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    expect(row.status).toBe('read');
    expect(row.sentAt).not.toBeNull();
    expect(row.deliveredAt).not.toBeNull();
    expect(row.readAt).not.toBeNull();
    expect(row.acceptedAt).toBeNull();
  });

  it('does not apply duplicates or change milestones', async () => {
    const seeded = await seed();
    await project(seeded, 'delivered');
    const before = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    const duplicate = await project(seeded, 'delivered');
    const after = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    expect(duplicate.applied).toBe(false);
    expect(after.status).toBe(before.status);
    expect(after.deliveredAt?.toISOString()).toBe(before.deliveredAt?.toISOString());
  });

  it('does not degrade read with a late delivered or failed event', async () => {
    const seeded = await seed();
    await project(seeded, 'read');
    const lateDelivered = await project(seeded, 'delivered');
    const lateFailed = await project(seeded, 'failed');
    expect(lateDelivered.applied).toBe(false);
    expect(lateFailed.applied).toBe(false);
    const row = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    expect(row.status).toBe('read');
    expect(row.failedAt).toBeNull();
  });

  it('keeps delivered consistent when read arrives later', async () => {
    const seeded = await seed();
    await project(seeded, 'delivered');
    await project(seeded, 'read');
    const row = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    expect(row.status).toBe('read');
    expect(row.deliveredAt).not.toBeNull();
    expect(row.readAt).not.toBeNull();
  });

  it('contains an incompatible line and a foreign tenant', async () => {
    const a = await seed();
    const b = await seed();
    const wrongLine = await project(a, 'delivered', { lineId: b.lineId });
    expect(wrongLine.matched).toBe(false);
    const wrongTenant = await project(a, 'delivered', { tenantId: b.tenantId });
    expect(wrongTenant.matched).toBe(false);
    const row = await db.campaignRecipient.findUniqueOrThrow({ where: { id: a.recipientId } });
    expect(row.status).toBe('pending');
    expect(row.deliveredAt).toBeNull();
  });

  it('does not bind an unknown wamid and recovers once the intent exists', async () => {
    const seeded = await seed();
    const early = await project(seeded, 'delivered', { wamid: `wamid.early.${randomUUID()}` });
    expect(early).toMatchObject({ matched: false, applied: false });
    const late = await project(seeded, 'delivered');
    expect(late).toMatchObject({ matched: true, applied: true });
  });

  it('never associates an event by phone or approximate data', async () => {
    const seeded = await seed();
    const other = await seed();
    const unknown = await project(seeded, 'read', { wamid: other.wamid, tenantId: seeded.tenantId, lineId: seeded.lineId });
    expect(unknown.matched).toBe(false);
    const untouched = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    expect(untouched.status).toBe('pending');
  });

  it('rolls back every partial write when the transaction fails', async () => {
    const seeded = await seed();
    await expect(
      db.$transaction(async (tx) => {
        await projectCampaignDelivery(tx, {
          tenantId: seeded.tenantId,
          lineId: seeded.lineId,
          wamid: seeded.wamid,
          status: 'read',
          timestamp: new Date(),
        });
        throw new Error('injected failure');
      }),
    ).rejects.toThrow('injected failure');
    const row = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    expect(row.status).toBe('pending');
    expect(row.readAt).toBeNull();
  });

  it('preserves integrity when two workers project concurrently', async () => {
    const seeded = await seed();
    await Promise.all([project(seeded, 'delivered'), project(seeded, 'read'), project(seeded, 'sent')]);
    const row = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    expect(['delivered', 'read']).toContain(row.status);
    expect(row.deliveredAt).not.toBeNull();
    const statuses = await db.messageStatus.count({ where: { wamid: seeded.wamid } });
    expect(statuses).toBe(0); // projection never invents a message timeline row
  });

  it('does not resolve an uncertain attempt automatically', async () => {
    const seeded = await seed({ dispatchState: 'uncertain' });
    const projected = await project(seeded, 'delivered');
    expect(projected.dispatchState).toBe('uncertain');
    const row = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    expect(row.dispatchState).toBe('uncertain');
    expect(row.deliveredAt).not.toBeNull();
  });

  it('keeps acceptance distinct from delivery', async () => {
    const seeded = await seed();
    await db.campaignRecipient.update({
      where: { id: seeded.recipientId },
      data: { dispatchState: 'accepted', status: 'sent', acceptedAt: new Date() },
    });
    const row = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    expect(row.acceptedAt).not.toBeNull();
    expect(row.deliveredAt).toBeNull();
    expect(row.readAt).toBeNull();
  });
});

describe('campaign analytics', () => {
  async function analyticsFor(tenantId: string) {
    return new CampaignAnalyticsService(
      db as unknown as PrismaService,
      verifiedTenantCampaignScope(tenantId, 'test.analytics', 'read'),
    );
  }

  it('classifies mutually exclusive buckets and cumulative evidence', async () => {
    const seeded = await seed();
    await project(seeded, 'read');
    const results = await (await analyticsFor(seeded.tenantId)).results(seeded.campaignId);
    expect(results.audience.total).toBe(1);
    expect(results.buckets.read).toBe(1);
    expect(results.buckets.delivered).toBe(0);
    const sum = Object.values(results.buckets).reduce((total, value) => total + value, 0);
    expect(sum).toBe(results.audience.total);
    // Cumulative evidence: read implies delivered.
    expect(results.evidence.read).toBe(1);
    expect(results.evidence.delivered).toBe(1);
    expect(results.rates.delivery).toBeNull(); // acceptedAt was never set
    expect(results.denominators.delivery).toBe(0);
  });

  it('never counts uncertain as delivered', async () => {
    const seeded = await seed({ dispatchState: 'uncertain' });
    await project(seeded, 'delivered');
    const results = await (await analyticsFor(seeded.tenantId)).results(seeded.campaignId);
    expect(results.buckets.uncertain).toBe(1);
    expect(results.buckets.delivered).toBe(0);
    expect(results.processing.state).toBe('needs_review');
  });

  it('does not expose Tenant A results through Tenant B scope', async () => {
    const a = await seed();
    const b = await seed();
    await expect((await analyticsFor(b.tenantId)).results(a.campaignId)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('uses zero-safe denominators', async () => {
    const seeded = await seed();
    const results = await (await analyticsFor(seeded.tenantId)).results(seeded.campaignId);
    expect(results.rates.acceptance).toBeNull();
    expect(results.rates.delivery).toBeNull();
    expect(results.rates.exclusion).toBe(0); // total > 0, zero blocked
    expect(results.denominators.exclusion).toBe(1);
  });
});

describe('DeliveryStatusService campaign projection', () => {
  function service() {
    return new DeliveryStatusService(
      db as unknown as PrismaService,
      new MessageRepository(
        db as unknown as PrismaService,
        historicalPlatformMessagingScope('test.delivery_status', 'read'),
      ),
    );
  }

  function receipt(
    seeded: Seeded,
    status: 'sent' | 'delivered' | 'read' | 'failed',
    overrides: Partial<ParsedWebhookStatus> = {},
  ): ParsedWebhookStatus {
    return {
      wamid: seeded.wamid,
      recipientPhone: '5215500000000',
      status: status as ParsedWebhookStatus['status'],
      timestamp: String(Math.floor(Date.now() / 1000)),
      phoneNumberId: seeded.phoneNumberId,
      ...overrides,
    };
  }

  it('persists the verified receipt and projects it to the owning recipient', async () => {
    const seeded = await seed();
    const complete = await service().apply([receipt(seeded, 'delivered')]);
    expect(complete).toBe(true);
    expect(await db.messageStatus.count({ where: { wamid: seeded.wamid, status: 'delivered' } })).toBe(1);
    const recipient = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    expect(recipient.status).toBe('delivered');
    expect(recipient.deliveredAt).not.toBeNull();
  });

  it('is idempotent for a duplicated receipt', async () => {
    const seeded = await seed();
    await service().apply([receipt(seeded, 'delivered')]);
    const before = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    const complete = await service().apply([receipt(seeded, 'delivered')]);
    expect(complete).toBe(true);
    expect(await db.messageStatus.count({ where: { wamid: seeded.wamid } })).toBe(1);
    const after = await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } });
    expect(after.deliveredAt?.toISOString()).toBe(before.deliveredAt?.toISOString());
  });

  it('never updates a foreign tenant recipient through a line mismatch', async () => {
    const a = await seed();
    const b = await seed();
    const complete = await service().apply([receipt(a, 'delivered', { wamid: b.wamid })]);
    expect(complete).toBe(false);
    const foreign = await db.campaignRecipient.findUniqueOrThrow({ where: { id: b.recipientId } });
    expect(foreign.status).toBe('pending');
    expect(foreign.deliveredAt).toBeNull();
    const own = await db.campaignRecipient.findUniqueOrThrow({ where: { id: a.recipientId } });
    expect(own.status).toBe('pending');
  });

  it('fails closed for an inactive line', async () => {
    const seeded = await seed();
    await db.communicationLine.update({ where: { id: seeded.lineId }, data: { isActive: false } });
    const complete = await service().apply([receipt(seeded, 'read')]);
    expect(complete).toBe(false);
    expect(await db.messageStatus.count({ where: { wamid: seeded.wamid } })).toBe(0);
  });
});

describe('campaign status transition matrix', () => {
  it('never lets a late failure erase positive evidence', () => {
    expect(campaignStatusDecision('read', 'failed')).toBe(false);
    expect(campaignStatusDecision('delivered', 'failed')).toBe(false);
    expect(campaignStatusDecision('failed', 'delivered')).toBe(true);
    expect(campaignStatusDecision('sent', 'read')).toBe(true);
    expect(campaignStatusDecision('read', 'delivered')).toBe(false);
    expect(campaignStatusDecision('pending', 'sent')).toBe(true);
    expect(campaignStatusDecision('sent', 'sent')).toBe(false);
  });
});
