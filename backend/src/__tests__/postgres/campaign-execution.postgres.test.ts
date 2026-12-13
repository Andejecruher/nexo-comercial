import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantOutboundMessagingGate } from '../../services/tenants/tenant-messaging-availability';
import { CampaignExecutionService } from '../../services/campaigns/campaign-execution.service';
import { CampaignExecutionGuard } from '../../services/campaigns/campaign-execution.guard';
import { OutboxProcessorService } from '../../services/events/outbox-processor.service';
import { serializeOutboxPayload } from '../../services/events/outbox-payload';
import { OutboxAdmissionService } from '../../services/events/outbox-admission.service';
import {
  DistributedRateLimiter,
  outboundMessagePolicy,
} from '../../services/rate-limit/distributed-rate-limiter.service';
import { DistributedSemaphore } from '../../services/concurrency/distributed-semaphore.service';
import { destinationBucketKey } from '../../services/rate-limit/rate-limit-keys';
import { PrivateTenantMediaStore } from '../../services/media/private-tenant-media.store';
import { tenantCampaignScope } from '../../repositories/campaign-scope';
import type { TenantContext } from '../../services/tenants/tenant-context.service';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.6F execution matrix against real PostgreSQL.
 *
 * It proves that creating a campaign authorizes nothing, that manage/execute/
 * messaging.send are separate, that the durable intent is one per recipient,
 * that the outbox worker revalidates consent/opt-out/authorization, rebuilds a
 * tampered payload, respects the global gate, never resends an uncertain
 * attempt and materializes private media only through an owned attachment.
 *
 * The WhatsApp provider, private storage and template Graph call are fakes;
 * PostgreSQL, constraints, triggers, transactions and concurrency are real.
 */
const admin = new PrismaClient();
const database = `nexo_campaign_exec_${randomUUID().replace(/-/g, '')}`;
const READ = 'tenant.campaigns.read';
const MANAGE = 'tenant.campaigns.manage';
const EXECUTE = 'tenant.campaigns.execute';
const SEND = 'tenant.messaging.send';

let db: PrismaClient;
let dbUrl: string;
let sequence = 0;

const TEMPLATE_ID = '900000000000001';
const template = (media = false) => ({
  id: TEMPLATE_ID,
  name: 'promo_exec',
  language: 'es',
  status: 'APPROVED',
  parameter_format: 'POSITIONAL',
  components: media
    ? [{ type: 'HEADER', format: 'IMAGE' }]
    : [{ type: 'BODY', text: 'Hola {{1}}' }],
});

const originalFetch = global.fetch;

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  dbUrl = url.toString();
  db = new PrismaClient({ datasources: { db: { url: dbUrl } } });
}, 120_000);

afterAll(async () => {
  global.fetch = originalFetch;
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

beforeEach(() => {
  global.fetch = jest.fn(async () =>
    new Response(JSON.stringify({ data: [template()] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  ) as never;
});

interface Seeded {
  tenantId: string;
  lineId: string;
  phoneNumberId: string;
  wabaId: string;
  userId: string;
  membershipId: string;
  citizenId: string;
  campaignId: string;
  recipientId: string;
}

async function seed(options: {
  permissions?: string[];
  membershipStatus?: TenantMembershipStatus;
  tenantStatus?: TenantStatus;
  consentGiven?: boolean;
  source?: 'citizen' | 'csv';
  media?: boolean;
} = {}): Promise<Seeded> {
  sequence += 1;
  const key = `t${sequence}`;
  const tenant = await db.tenant.create({
    data: {
      name: key,
      slug: `${key}-${randomUUID()}`,
      contactEmail: `${key}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: options.tenantStatus ?? TenantStatus.active,
    },
  });
  const wabaId = `88000000${String(sequence).padStart(4, '0')}`;
  const phoneNumberId = `99000000${String(sequence).padStart(4, '0')}`;
  const line = await db.communicationLine.create({
    data: {
      tenantId: tenant.id,
      channel: 'whatsapp',
      externalIdentifier: `ext-${key}-${randomUUID()}`,
      displayName: `Line ${key}`,
      whatsappBusinessAccountId: wabaId,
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
  const membership = await db.tenantMembership.create({
    data: {
      tenantId: tenant.id,
      userId: user.id,
      status: options.membershipStatus ?? TenantMembershipStatus.active,
      joinedAt: new Date(),
    },
  });
  const role = await db.tenantRole.create({
    data: { tenantId: tenant.id, name: `role-${key}`, slug: `role-${key}-${randomUUID()}` },
  });
  for (const slug of new Set([
    'tenant.workspace.read',
    ...(options.permissions ?? [READ, MANAGE, EXECUTE, SEND]),
  ])) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId: tenant.id, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId: tenant.id, membershipId: membership.id, tenantRoleId: role.id },
  });
  for (const capability of ['campaigns', 'messaging_outbound', 'messaging_media'] as const) {
    await db.tenantCapability.create({
      data: {
        tenantId: tenant.id,
        capability,
        enabled: true,
        enabledAt: new Date(),
        enabledBy: user.id,
      },
    });
  }
  const citizen = await db.citizen.create({
    data: {
      tenantId: tenant.id,
      phone: '529611234567',
      consentGiven: options.consentGiven ?? true,
      consentAt: new Date(),
    },
  });
  const campaign = await db.campaign.create({
    data: {
      tenantId: tenant.id,
      name: `campaign-${key}`,
      purpose: 'test',
      lineId: line.id,
      phoneNumberId,
      templateId: TEMPLATE_ID,
      templateSnapshot: template(options.media),
      mappings: {},
      source: options.source ?? 'citizen',
      total: 1,
      createdBy: user.id,
      idempotencyKey: randomUUID(),
      requestHash: randomUUID().replace(/-/g, ''),
      consentConfirmedAt: new Date(),
    },
  });
  const recipient = await db.campaignRecipient.create({
    data: {
      campaignId: campaign.id,
      citizenId: options.source === 'csv' ? null : citizen.id,
      phone: '5219611234567',
      variables: options.media ? {} : { 'body.1': 'Ana' },
    },
  });
  return {
    tenantId: tenant.id,
    lineId: line.id,
    phoneNumberId,
    wabaId,
    userId: user.id,
    membershipId: membership.id,
    citizenId: citizen.id,
    campaignId: campaign.id,
    recipientId: recipient.id,
  };
}

function contextFor(
  seeded: Seeded,
  permissions: string[],
  overrides: Partial<Record<string, unknown>> = {},
): TenantContext {
  return {
    kind: 'tenant',
    requestId: 'test',
    actorType: 'user',
    userId: seeded.userId,
    membershipId: seeded.membershipId,
    membershipStatus: 'active',
    tenantId: seeded.tenantId,
    tenantSlug: 'tenant',
    tenantStatus: 'active',
    roles: [],
    permissions,
    operationalModulesEnabled: false,
    capabilities: {},
    branding: { primaryColor: '#000', secondaryColor: '#fff' },
    ...overrides,
  } as unknown as TenantContext;
}

function capabilities(gate = true): TenantCapabilityService {
  return new TenantCapabilityService(db as unknown as PrismaService, {
    messaging_outbound: () => gate,
  });
}

function executionService(
  seeded: Seeded,
  options: {
    permissions?: string[];
    gate?: boolean;
    context?: Partial<Record<string, unknown>>;
    admission?: OutboxAdmissionService;
  } = {},
): CampaignExecutionService {
  const scope = tenantCampaignScope(
    contextFor(seeded, options.permissions ?? [EXECUTE, SEND], options.context),
    'execute',
  );
  return new CampaignExecutionService(db as unknown as PrismaService, scope, {
    capabilities: capabilities(options.gate ?? true),
    gate: new TenantOutboundMessagingGate(options.gate ?? true),
    ...(options.admission ? { outboxAdmission: options.admission } : {}),
  });
}

function fakeProvider() {
  type SendPayload = {
    to: string;
    template: { name: string; components: Array<{ parameters: Array<{ text?: string }> }> };
  };
  return {
    send: jest.fn(async (_payload: SendPayload) => ({
      messages: [{ id: `wamid-${randomUUID()}` }],
    })),
    uploadMedia: jest.fn(
      async (
        _buffer: Buffer,
        _mimeType: string,
        _filename: string,
        _lineContext?: unknown,
      ) => ({ id: `${700000000000 + Math.floor(Math.random() * 1_000_000)}` }),
    ),
  };
}

async function processEvent(
  eventId: string,
  provider: ReturnType<typeof fakeProvider>,
  options: {
    gate?: boolean;
    mediaStore?: PrivateTenantMediaStore;
  } = {},
): Promise<unknown> {
  const caps = capabilities(options.gate ?? true);
  const guard = new CampaignExecutionGuard(db as unknown as PrismaService, {
    provider: provider as never,
    capabilities: caps,
    outboundEnabled: () => options.gate ?? true,
    ...(options.mediaStore ? { mediaStore: options.mediaStore } : {}),
  });
  const processor = new OutboxProcessorService(
    db as unknown as PrismaService,
    provider as never,
    undefined,
    {
      tenantCapabilities: caps,
      tenantOutboundEnabled: () => options.gate ?? true,
      campaignGuard: guard,
    },
  );
  return processor.processEventById(eventId);
}

async function outboxFor(recipientId: string) {
  return db.outboxEvent.findFirstOrThrow({ where: { campaignRecipientId: recipientId } });
}

describe('Phase 2.6F campaign execution', () => {
  it('creating a campaign authorizes nothing', async () => {
    const seeded = await seed();
    expect(await db.campaignExecution.count({ where: { campaignId: seeded.campaignId } })).toBe(0);
    expect(await db.outboxEvent.count({ where: { tenantId: seeded.tenantId } })).toBe(0);
    expect(
      (await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } }))
        .dispatchState,
    ).toBe('queued');
  });

  it('denies a foreign campaign and never reveals it', async () => {
    const a = await seed();
    const b = await seed();
    await expect(executionService(a).execute(b.campaignId, randomUUID())).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('manage does not grant execution', async () => {
    const seeded = await seed();
    expect(() =>
      tenantCampaignScope(contextFor(seeded, [MANAGE, SEND]), 'execute'),
    ).toThrow(/execute permission/i);
  });

  it('execute without tenant.messaging.send is denied', async () => {
    const seeded = await seed();
    await expect(
      executionService(seeded, { permissions: [EXECUTE] }).execute(
        seeded.campaignId,
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
    expect(await db.outboxEvent.count({ where: { tenantId: seeded.tenantId } })).toBe(0);
  });

  it('the global gate and both capabilities block authorization', async () => {
    const seeded = await seed();
    await expect(
      executionService(seeded, { gate: false }).execute(seeded.campaignId, randomUUID()),
    ).rejects.toMatchObject({ code: 'TENANT_MESSAGING_SEND_NOT_ENABLED' });

    await db.tenantCapability.updateMany({
      where: { tenantId: seeded.tenantId, capability: 'campaigns' },
      data: { enabled: false, enabledAt: null, enabledBy: null },
    });
    await expect(
      executionService(seeded).execute(seeded.campaignId, randomUUID()),
    ).rejects.toMatchObject({ code: 'TENANT_CAPABILITY_DISABLED' });
    expect(await db.outboxEvent.count({ where: { tenantId: seeded.tenantId } })).toBe(0);
  });

  it('suspended membership or tenant blocks authorization', async () => {
    const suspendedMembership = await seed({ membershipStatus: TenantMembershipStatus.suspended });
    expect(() =>
      executionService(suspendedMembership, {
        context: { membershipStatus: 'suspended' },
      }),
    ).toThrow(/membership is not active/i);

    const suspendedTenant = await seed({ tenantStatus: TenantStatus.suspended });
    expect(() =>
      tenantCampaignScope(
        contextFor(suspendedTenant, [EXECUTE, SEND], { tenantStatus: 'suspended' }),
        'execute',
      ),
    ).toThrow(/tenant is not active/i);
  });

  it('prepares exactly one durable intent per eligible recipient and replays it', async () => {
    const seeded = await seed();
    const service = executionService(seeded);
    const first = await service.execute(seeded.campaignId, randomUUID());
    expect(first.status).toBe('prepared');
    expect(first.preparedRecipients).toBe(1);
    const second = await service.execute(seeded.campaignId, randomUUID());
    expect(second.authorization).toBe('replayed');
    expect(second.executionId).toBe(first.executionId);
    expect(await db.campaignExecution.count({ where: { campaignId: seeded.campaignId } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { campaignRecipientId: seeded.recipientId } })).toBe(1);
    const recipient = await db.campaignRecipient.findUniqueOrThrow({
      where: { id: seeded.recipientId },
    });
    expect(recipient.executionId).toBe(first.executionId);
    expect(recipient.dispatchState).toBe('queued');
    expect(recipient.acceptedAt).toBeNull();
  });

  it('concurrent execution does not duplicate the execution or the intent', async () => {
    const seeded = await seed();
    const results = await Promise.allSettled([
      executionService(seeded).execute(seeded.campaignId, randomUUID()),
      executionService(seeded).execute(seeded.campaignId, randomUUID()),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    expect(await db.campaignExecution.count({ where: { campaignId: seeded.campaignId } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { campaignRecipientId: seeded.recipientId } })).toBe(1);
  });

  it('blocks CSV recipients without individual evidence and revokes an empty execution', async () => {
    const seeded = await seed({ source: 'csv' });
    await expect(
      executionService(seeded).execute(seeded.campaignId, randomUUID()),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_NO_ELIGIBLE_RECIPIENTS' });
    expect(await db.outboxEvent.count({ where: { tenantId: seeded.tenantId } })).toBe(0);
    const execution = await db.campaignExecution.findFirstOrThrow({
      where: { campaignId: seeded.campaignId },
    });
    expect(execution.status).toBe('revoked');
    expect(execution.revokeReason).toBe('NO_ELIGIBLE_RECIPIENTS');
  });

  it('respects tenant-scoped opt-out and never applies it to another tenant', async () => {
    const a = await seed();
    const b = await seed();
    await db.campaignExclusion.create({
      data: {
        tenantId: a.tenantId,
        recipientIdentity: '529611234567',
        source: 'test-opt-out',
      },
    });
    await expect(
      executionService(a).execute(a.campaignId, randomUUID()),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_NO_ELIGIBLE_RECIPIENTS' });
    await expect(executionService(b).execute(b.campaignId, randomUUID())).resolves.toMatchObject({
      status: 'prepared',
    });
  });

  it('worker sends once, records acceptance (not delivery) and honors the fence', async () => {
    const seeded = await seed();
    await executionService(seeded).execute(seeded.campaignId, randomUUID());
    const event = await outboxFor(seeded.recipientId);
    const provider = fakeProvider();
    await processEvent(event.id, provider);
    expect(provider.send).toHaveBeenCalledTimes(1);
    const recipient = await db.campaignRecipient.findUniqueOrThrow({
      where: { id: seeded.recipientId },
    });
    expect(recipient.dispatchState).toBe('accepted');
    expect(recipient.status).toBe('sent');
    expect(recipient.deliveredAt).toBeNull();
    expect(recipient.readAt).toBeNull();
    const final = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(final.status).toBe('sent');
    expect(final.wamid).toBeTruthy();

    // A second delivery of the same task is a noop: no second provider call.
    const again = fakeProvider();
    await processEvent(event.id, again);
    expect(again.send).not.toHaveBeenCalled();
  });

  it('rebuilds the payload and never trusts a tampered outbox row', async () => {
    const seeded = await seed();
    await executionService(seeded).execute(seeded.campaignId, randomUUID());
    const event = await outboxFor(seeded.recipientId);
    await db.outboxEvent.update({
      where: { id: event.id },
      data: {
        payload: {
          waPayload: {
            messaging_product: 'whatsapp',
            to: '5219611234567',
            type: 'template',
            template: { name: 'otra', language: { code: 'es' }, components: [] },
          },
        },
      },
    });
    const provider = fakeProvider();
    await processEvent(event.id, provider);
    expect(provider.send).toHaveBeenCalledTimes(1);
    const payload = provider.send.mock.calls[0][0] as {
      to: string;
      template: { name: string; components: Array<{ parameters: Array<{ text?: string }> }> };
    };
    expect(payload.to).toBe('5219611234567');
    expect(payload.template.name).toBe('promo_exec');
    expect(payload.template.components[0].parameters[0].text).toBe('Ana');
  });

  it('blocks consent withdrawal and opt-out after preparation without sending', async () => {
    const withdrawn = await seed();
    await executionService(withdrawn).execute(withdrawn.campaignId, randomUUID());
    await db.citizen.update({
      where: { id: withdrawn.citizenId },
      data: { consentGiven: false },
    });
    const provider = fakeProvider();
    await processEvent((await outboxFor(withdrawn.recipientId)).id, provider);
    expect(provider.send).not.toHaveBeenCalled();
    expect(
      (await db.campaignRecipient.findUniqueOrThrow({ where: { id: withdrawn.recipientId } }))
        .dispatchState,
    ).toBe('finished');

    const optedOut = await seed();
    await executionService(optedOut).execute(optedOut.campaignId, randomUUID());
    await db.campaignExclusion.create({
      data: {
        tenantId: optedOut.tenantId,
        recipientIdentity: '529611234567',
        source: 'late-opt-out',
      },
    });
    const secondProvider = fakeProvider();
    await processEvent((await outboxFor(optedOut.recipientId)).id, secondProvider);
    expect(secondProvider.send).not.toHaveBeenCalled();
  });

  it('parks intents when the global gate is disabled during processing', async () => {
    const seeded = await seed();
    await executionService(seeded).execute(seeded.campaignId, randomUUID());
    const event = await outboxFor(seeded.recipientId);
    const provider = fakeProvider();
    await processEvent(event.id, provider, { gate: false });
    expect(provider.send).not.toHaveBeenCalled();
    const parked = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(parked.status).toBe('pending');
    expect(
      (await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } }))
        .dispatchState,
    ).toBe('queued');
  });

  it('a recovered lease with an unresolved attempt is quarantined as uncertain', async () => {
    const seeded = await seed();
    await executionService(seeded).execute(seeded.campaignId, randomUUID());
    const event = await outboxFor(seeded.recipientId);
    await db.outboxEvent.update({
      where: { id: event.id },
      data: {
        status: 'sending',
        lockedAt: new Date(Date.now() - 10 * 60_000),
        sendAttemptedAt: new Date(Date.now() - 10 * 60_000),
        sendAttemptToken: randomUUID(),
      },
    });
    const provider = fakeProvider();
    await processEvent(event.id, provider);
    expect(provider.send).not.toHaveBeenCalled();
    const final = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(final.status).toBe('dead_lettered');
    expect(final.lastError).toContain('UNCERTAIN');
    expect(
      (await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } }))
        .dispatchState,
    ).toBe('uncertain');
  });

  it('materializes private media with the owning line and persists the provider id', async () => {
    const seeded = await seed({ media: true });
    const attachmentId = randomUUID();
    const storageKey = `tenants/${seeded.tenantId}/campaigns/${attachmentId}/photo.png`;
    await db.campaignAttachment.create({
      data: {
        id: attachmentId,
        tenantId: seeded.tenantId,
        createdBy: seeded.userId,
        lineId: seeded.lineId,
        templateId: TEMPLATE_ID,
        fileId: storageKey,
        folderId: `tenants/${seeded.tenantId}/campaigns/${attachmentId}`,
        filename: 'photo.png',
        mimeType: 'image/png',
        mediaType: 'IMAGE',
        url: `private://${storageKey}`,
        viewUrl: `private://${storageKey}`,
        campaignId: seeded.campaignId,
      },
    });
    global.fetch = jest.fn(async () =>
      new Response(JSON.stringify({ data: [template(true)] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ) as never;
    await executionService(seeded).execute(seeded.campaignId, randomUUID());
    const event = await outboxFor(seeded.recipientId);
    const provider = fakeProvider();
    const mediaStorage = {
      put: jest.fn(),
      getSignedUrl: jest.fn(),
      delete: jest.fn(),
      download: jest.fn(async () => Buffer.from('fake-image')),
    };
    const mediaStore = new PrivateTenantMediaStore(() => mediaStorage as never, 'test-bucket');
    await processEvent(event.id, provider, { mediaStore });
    expect(mediaStorage.download).toHaveBeenCalledWith(storageKey, undefined);
    expect(provider.uploadMedia).toHaveBeenCalledTimes(1);
    expect(provider.send).toHaveBeenCalledTimes(1);
    const payload = provider.send.mock.calls[0][0] as {
      template: { components: Array<{ parameters: Array<{ image?: { id?: string } }> }> };
    };
    expect(payload.template.components[0].parameters[0].image?.id).toMatch(/^\d+$/);
    const attachment = await db.campaignAttachment.findUniqueOrThrow({
      where: { id: attachmentId },
    });
    expect(attachment.providerMediaId).toMatch(/^\d+$/);
    expect(attachment.providerMediaLineId).toBe(seeded.lineId);

    // A second recipient added later is NOT silently authorized by a replay:
    // the audience is never recalculated behind the actor's back.
    const second = await db.campaignRecipient.create({
      data: {
        campaignId: seeded.campaignId,
        citizenId: seeded.citizenId,
        phone: '5219611234568',
        variables: {},
      },
    });
    await executionService(seeded).execute(seeded.campaignId, randomUUID());
    expect(
      await db.outboxEvent.count({ where: { campaignRecipientId: second.id } }),
    ).toBe(0);
  });
});

/**
 * Phase 2.6H: dedicated pre-send revalidation window test.
 *
 * A controlled barrier holds the template lookup (an external, slow call) open.
 * From a SECOND PostgreSQL connection the authorization/eligibility state is
 * mutated, then the barrier is released. The provider send must not start when
 * the revalidated condition is no longer valid.
 *
 * This proves the final re-read, not the complete elimination of the TOCTOU
 * window: the provider call itself is not transactional.
 */
describe('Phase 2.6H final pre-send revalidation window', () => {
  function deferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  async function runWithBarrier(
    seeded: Seeded,
    mutate: (side: PrismaClient) => Promise<void>,
    gate: { value: boolean } = { value: true },
  ) {
    await executionService(seeded).execute(seeded.campaignId, randomUUID());
    const event = await outboxFor(seeded.recipientId);
    const started = deferred();
    const release = deferred();
    global.fetch = jest.fn(async () => {
      started.resolve();
      await release.promise;
      return new Response(JSON.stringify({ data: [template()] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as never;

    const provider = fakeProvider();
    const caps = capabilities(true);
    const guard = new CampaignExecutionGuard(db as unknown as PrismaService, {
      provider: provider as never,
      capabilities: caps,
      outboundEnabled: () => gate.value,
    });
    const processor = new OutboxProcessorService(
      db as unknown as PrismaService,
      provider as never,
      undefined,
      {
        tenantCapabilities: caps,
        tenantOutboundEnabled: () => gate.value,
        campaignGuard: guard,
      },
    );

    const running = processor.processEventById(event.id);
    await started.promise;

    const side = new PrismaClient({ datasources: { db: { url: dbUrl } } });
    try {
      await mutate(side);
    } finally {
      await side.$disconnect();
    }
    release.resolve();
    await running;
    return provider;
  }

  async function roleIdFor(side: PrismaClient, membershipId: string): Promise<string> {
    const link = await side.tenantMembershipRole.findFirstOrThrow({ where: { membershipId } });
    return link.tenantRoleId;
  }

  async function removePermission(side: PrismaClient, seeded: Seeded, slug: string) {
    const roleId = await roleIdFor(side, seeded.membershipId);
    const permission = await side.permission.findUniqueOrThrow({ where: { slug } });
    await side.tenantRolePermission.deleteMany({
      where: { tenantRoleId: roleId, permissionId: permission.id },
    });
  }

  const cases: Array<{
    name: string;
    mutate: (side: PrismaClient, seeded: Seeded) => Promise<void>;
  }> = [
    {
      name: 'tenant.campaigns.execute permission removed',
      mutate: (side, s) => removePermission(side, s, EXECUTE),
    },
    {
      name: 'tenant.messaging.send permission removed',
      mutate: (side, s) => removePermission(side, s, SEND),
    },
    {
      name: 'membership suspended',
      mutate: async (side, s) => {
        await side.tenantMembership.update({
          where: { id: s.membershipId },
          data: { status: TenantMembershipStatus.suspended },
        });
      },
    },
    {
      name: 'user deactivated',
      mutate: async (side, s) => {
        await side.user.update({ where: { id: s.userId }, data: { isActive: false } });
      },
    },
    {
      name: 'tenant suspended',
      mutate: async (side, s) => {
        await side.tenant.update({
          where: { id: s.tenantId },
          data: { status: TenantStatus.suspended },
        });
      },
    },
    {
      name: 'consent withdrawn',
      mutate: async (side, s) => {
        await side.citizen.update({ where: { id: s.citizenId }, data: { consentGiven: false } });
      },
    },
    {
      name: 'opt-out exclusion added',
      mutate: async (side, s) => {
        await side.campaignExclusion.create({
          data: {
            tenantId: s.tenantId,
            recipientIdentity: '529611234567',
            source: 'barrier-opt-out',
          },
        });
      },
    },
    {
      name: 'communication line deactivated',
      mutate: async (side, s) => {
        await side.communicationLine.update({
          where: { id: s.lineId },
          data: { isActive: false },
        });
      },
    },
    {
      name: 'execution revoked',
      mutate: async (side, s) => {
        await side.campaignExecution.updateMany({
          where: { campaignId: s.campaignId },
          data: { status: 'revoked', revokeReason: 'BARRIER_REVOKED', revokedAt: new Date() },
        });
      },
    },
    {
      name: 'campaigns capability disabled',
      mutate: async (side, s) => {
        await side.tenantCapability.updateMany({
          where: { tenantId: s.tenantId, capability: 'campaigns' },
          data: { enabled: false, enabledAt: null, enabledBy: null },
        });
      },
    },
    {
      name: 'messaging_outbound capability disabled',
      mutate: async (side, s) => {
        await side.tenantCapability.updateMany({
          where: { tenantId: s.tenantId, capability: 'messaging_outbound' },
          data: { enabled: false, enabledAt: null, enabledBy: null },
        });
      },
    },
  ];

  it.each(cases)('does not send when $name during the external window', async ({ mutate }) => {
    const seeded = await seed();
    const provider = await runWithBarrier(seeded, (side) => mutate(side, seeded));
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('does not send when the global gate turns off during the external window', async () => {
    const seeded = await seed();
    const gate = { value: true };
    const provider = await runWithBarrier(
      seeded,
      async () => {
        gate.value = false;
      },
      gate,
    );
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('never finalizes with a stale attempt token when the lease was stolen', async () => {
    const seeded = await seed();
    await executionService(seeded).execute(seeded.campaignId, randomUUID());
    const event = await outboxFor(seeded.recipientId);
    const started = deferred();
    const release = deferred();
    global.fetch = jest.fn(async () => {
      started.resolve();
      await release.promise;
      return new Response(JSON.stringify({ data: [template()] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as never;
    const provider = fakeProvider();
    const caps = capabilities(true);
    const guard = new CampaignExecutionGuard(db as unknown as PrismaService, {
      provider: provider as never,
      capabilities: caps,
      outboundEnabled: () => true,
    });
    const processor = new OutboxProcessorService(
      db as unknown as PrismaService,
      provider as never,
      undefined,
      { tenantCapabilities: caps, tenantOutboundEnabled: () => true, campaignGuard: guard },
    );
    const running = processor.processEventById(event.id);
    await started.promise;
    const stolen = randomUUID();
    const side = new PrismaClient({ datasources: { db: { url: dbUrl } } });
    try {
      await side.outboxEvent.update({
        where: { id: event.id },
        data: { sendAttemptToken: stolen },
      });
    } finally {
      await side.$disconnect();
    }
    release.resolve();
    await running;

    // The provider call may already have happened (the external call is not
    // transactional), but the stale worker must never overwrite the result.
    const finalEvent = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(finalEvent.status).not.toBe('sent');
    expect(finalEvent.sendAttemptToken).toBe(stolen);
    const recipient = await db.campaignRecipient.findUniqueOrThrow({
      where: { id: seeded.recipientId },
    });
    expect(recipient.dispatchState).not.toBe('accepted');
  });

  it('does not send when messaging_media is disabled during the media upload window', async () => {
    const seeded = await seed({ media: true });
    const attachmentId = randomUUID();
    const storageKey = `tenants/${seeded.tenantId}/campaigns/${attachmentId}/photo.png`;
    await db.campaignAttachment.create({
      data: {
        id: attachmentId,
        tenantId: seeded.tenantId,
        createdBy: seeded.userId,
        lineId: seeded.lineId,
        templateId: TEMPLATE_ID,
        fileId: storageKey,
        folderId: `tenants/${seeded.tenantId}/campaigns/${attachmentId}`,
        filename: 'photo.png',
        mimeType: 'image/png',
        mediaType: 'IMAGE',
        url: `private://${storageKey}`,
        viewUrl: `private://${storageKey}`,
        campaignId: seeded.campaignId,
      },
    });
    global.fetch = jest.fn(async () =>
      new Response(JSON.stringify({ data: [template(true)] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ) as never;
    await executionService(seeded).execute(seeded.campaignId, randomUUID());
    const event = await outboxFor(seeded.recipientId);

    const started = deferred();
    const release = deferred();
    const provider = fakeProvider();
    provider.uploadMedia.mockImplementation(async () => {
      started.resolve();
      await release.promise;
      return { id: '123456789' };
    });
    const mediaStorage = { download: jest.fn(async () => Buffer.from('fake-image')) };
    const mediaStore = new PrivateTenantMediaStore(() => mediaStorage as never, 'test-bucket');
    const caps = capabilities(true);
    const guard = new CampaignExecutionGuard(db as unknown as PrismaService, {
      provider: provider as never,
      capabilities: caps,
      outboundEnabled: () => true,
      mediaStore,
    });
    const processor = new OutboxProcessorService(
      db as unknown as PrismaService,
      provider as never,
      undefined,
      { tenantCapabilities: caps, tenantOutboundEnabled: () => true, campaignGuard: guard },
    );
    const running = processor.processEventById(event.id);
    await started.promise;
    const side = new PrismaClient({ datasources: { db: { url: dbUrl } } });
    try {
      await side.tenantCapability.updateMany({
        where: { tenantId: seeded.tenantId, capability: 'messaging_media' },
        data: { enabled: false, enabledAt: null, enabledBy: null },
      });
    } finally {
      await side.$disconnect();
    }
    release.resolve();
    await running;
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('an opt-out registered after budget and slot acquisition produces zero sends and releases the slot', async () => {
    const seeded = await seed();
    await executionService(seeded).execute(seeded.campaignId, randomUUID());
    const event = await outboxFor(seeded.recipientId);

    const rateLimiter = new DistributedRateLimiter(db, [
      outboundMessagePolicy({
        linePerSecond: 100,
        burst: 100,
        tenantPerSecond: 100,
        tenantBurst: 100,
      }),
    ]);
    const slotsAcquired = deferred();
    const releaseSlots = deferred();
    const semaphore = new DistributedSemaphore(db, {
      globalCapacity: 2,
      tenantCapacity: 2,
      lineCapacity: 2,
      leaseSeconds: 30,
    });
    // Deterministic barrier exactly after the real slot acquisition. The
    // campaign budget was already acquired inside guard.prepare().
    const barrierSemaphore = {
      acquire: async (request: Parameters<DistributedSemaphore['acquire']>[0]) => {
        const result = await semaphore.acquire(request);
        slotsAcquired.resolve();
        await releaseSlots.promise;
        return result;
      },
      getPolicy: () => semaphore.getPolicy(),
      areHeld: (leases: Parameters<DistributedSemaphore['areHeld']>[0]) =>
        semaphore.areHeld(leases),
      releaseAll: (leases: Parameters<DistributedSemaphore['releaseAll']>[0]) =>
        semaphore.releaseAll(leases),
    } as unknown as DistributedSemaphore;

    const provider = fakeProvider();
    const caps = capabilities(true);
    const guard = new CampaignExecutionGuard(db as unknown as PrismaService, {
      provider: provider as never,
      capabilities: caps,
      outboundEnabled: () => true,
      distributedRateLimiter: rateLimiter,
    });
    const processor = new OutboxProcessorService(
      db as unknown as PrismaService,
      provider as never,
      undefined,
      {
        tenantCapabilities: caps,
        tenantOutboundEnabled: () => true,
        campaignGuard: guard,
        distributedSemaphore: barrierSemaphore,
      },
    );

    const running = processor.processEventById(event.id);
    await slotsAcquired.promise;

    // Another connection registers the exclusion while this worker holds the
    // campaign budget and the concurrency slots.
    const side = new PrismaClient({ datasources: { db: { url: dbUrl } } });
    try {
      await side.campaignExclusion.create({
        data: {
          tenantId: seeded.tenantId,
          recipientIdentity: '529611234567',
          source: 'barrier-after-slots',
        },
      });
    } finally {
      await side.$disconnect();
    }
    releaseSlots.resolve();
    await running;

    expect(provider.send).not.toHaveBeenCalled();
    const settled = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(settled.status).toBe('dead_lettered');
    expect(settled.lastError).toBe('CAMPAIGN_RECIPIENT_NOT_ELIGIBLE');
    // Fence cleared only by the definitive pre-send denial, never left as an
    // unjustified uncertain attempt.
    expect(settled.sendAttemptedAt).toBeNull();
    expect(settled.sendAttemptToken).toBeNull();
    expect(settled.tenantId).toBe(seeded.tenantId);
    expect(await db.concurrencyLease.count({ where: { jobId: event.id } })).toBe(0);
    const recipient = await db.campaignRecipient.findUniqueOrThrow({
      where: { id: seeded.recipientId },
    });
    expect(recipient.dispatchState).not.toBe('uncertain');
    expect(recipient.dispatchState).not.toBe('accepted');

    // No automatic resend: a terminal event is a noop on the next cycle.
    const secondProvider = fakeProvider();
    await processEvent(event.id, secondProvider);
    expect(secondProvider.send).not.toHaveBeenCalled();
  });
});

describe('2.7D shared outbound budget between campaigns and individual messaging', () => {
  it('exhausts one line/tenant budget end-to-end, defers durably and recovers without duplicates', async () => {
    const seeded = await seed();
    await executionService(seeded).execute(seeded.campaignId, randomUUID());
    const campaignEvent = await outboxFor(seeded.recipientId);

    // One owned individual-message intent on the SAME tenant and line. The
    // campaign preparation already resolved (or created) the citizen's
    // conversation on that line, so it is reused, never duplicated.
    const conversation = await db.conversation.findFirstOrThrow({
      where: {
        citizenId: seeded.citizenId,
        tenantId: seeded.tenantId,
        communicationLineId: seeded.lineId,
      },
    });
    const individualKey = `tenant:${seeded.tenantId}:individual:${randomUUID()}`;
    const individualMessage = await db.message.create({
      data: {
        tenantId: seeded.tenantId,
        conversationId: conversation.id,
        body: 'individual',
        direction: 'outbound',
        idempotencyKey: individualKey,
        sendByUserId: seeded.userId,
        meta: { lineId: seeded.lineId },
      },
    });
    const individualEvent = await db.outboxEvent.create({
      data: {
        tenantId: seeded.tenantId,
        conversationId: conversation.id,
        messageId: individualMessage.id,
        communicationLineId: seeded.lineId,
        actorUserId: seeded.userId,
        correlationId: individualKey,
        phone: '529611234567',
        idempotencyKey: individualKey,
        payload: serializeOutboxPayload(
          {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: '529611234567',
            type: 'text',
            text: { body: 'individual' },
          },
          { lineId: seeded.lineId },
        ) as object,
      },
    });

    const policy = outboundMessagePolicy({
      linePerSecond: 0.01,
      burst: 1,
      tenantPerSecond: 0.01,
      tenantBurst: 1,
    });
    const limiter = new DistributedRateLimiter(db, [policy]);
    await db.rateLimitBucket.deleteMany({
      where: { bucketKey: { in: [seeded.tenantId, seeded.lineId] } },
    });
    // The campaign consumes the only token of the shared line/tenant budget.
    const consumed = await limiter.acquire({
      policy: 'outbound_message',
      dimensions: {
        tenant: seeded.tenantId,
        line: seeded.lineId,
        destination: destinationBucketKey('5219611234567'),
      },
    });
    expect(consumed.admitted).toBe(true);

    const provider = fakeProvider();
    const caps = capabilities(true);
    const guard = new CampaignExecutionGuard(db as unknown as PrismaService, {
      provider: provider as never,
      capabilities: caps,
      outboundEnabled: () => true,
      distributedRateLimiter: limiter,
    });
    const campaignProcessor = new OutboxProcessorService(
      db as unknown as PrismaService,
      provider as never,
      undefined,
      {
        tenantCapabilities: caps,
        tenantOutboundEnabled: () => true,
        campaignGuard: guard,
      },
    );
    const individualProcessor = new OutboxProcessorService(
      db as unknown as PrismaService,
      provider as never,
      undefined,
      {
        tenantCapabilities: caps,
        tenantOutboundEnabled: () => true,
        distributedRateLimiter: limiter,
      },
    );

    await campaignProcessor.processEventById(campaignEvent.id);
    await individualProcessor.processEventById(individualEvent.id);

    // No external request for either class while the shared budget is empty.
    expect(provider.send).not.toHaveBeenCalled();
    const deferredCampaign = await db.outboxEvent.findUniqueOrThrow({
      where: { id: campaignEvent.id },
    });
    const deferredIndividual = await db.outboxEvent.findUniqueOrThrow({
      where: { id: individualEvent.id },
    });
    expect(deferredCampaign.retryCount).toBe(0);
    expect(deferredIndividual.retryCount).toBe(0);
    expect(deferredCampaign.sendAttemptToken).toBeNull();
    expect(deferredIndividual.sendAttemptToken).toBeNull();
    const recipient = await db.campaignRecipient.findUniqueOrThrow({
      where: { id: seeded.recipientId },
    });
    expect(recipient.dispatchState).not.toBe('uncertain');

    // Authorized recovery: the budget refills and the same durable intents run
    // once each, without duplicating messages or intents.
    await db.rateLimitBucket.deleteMany({
      where: {
        bucketKey: {
          in: [
            seeded.tenantId,
            seeded.lineId,
            destinationBucketKey('5219611234567'),
            destinationBucketKey('529611234567'),
          ],
        },
      },
    });
    await campaignProcessor.processEventById(campaignEvent.id);
    // The campaign recovery consumed the refilled token: refill once more so
    // both durable intents can complete. This is the shared budget working,
    // not a separate budget per class.
    await db.rateLimitBucket.deleteMany({
      where: {
        bucketKey: {
          in: [
            seeded.tenantId,
            seeded.lineId,
            destinationBucketKey('5219611234567'),
            destinationBucketKey('529611234567'),
          ],
        },
      },
    });
    await individualProcessor.processEventById(individualEvent.id);
    expect(provider.send).toHaveBeenCalledTimes(2);
    expect(
      await db.outboxEvent.count({ where: { campaignRecipientId: seeded.recipientId } }),
    ).toBe(1);
    expect(await db.outboxEvent.count({ where: { id: individualEvent.id } })).toBe(1);
    expect(
      (await db.campaignRecipient.findUniqueOrThrow({ where: { id: seeded.recipientId } }))
        .dispatchState,
    ).toBe('accepted');
  }, 60_000);

  it('saturation keeps the campaign preparing and resumes without losing or duplicating recipients', async () => {
    const seeded = await seed();
    // Second eligible recipient so the first intent fits the limit and the
    // second is rejected, exercising the resumable path.
    const secondCitizen = await db.citizen.create({
      data: {
        tenantId: seeded.tenantId,
        phone: '529611234568',
        consentGiven: true,
        consentAt: new Date(),
      },
    });
    const secondRecipient = await db.campaignRecipient.create({
      data: {
        campaignId: seeded.campaignId,
        citizenId: secondCitizen.id,
        phone: '5219611234568',
        variables: { 'body.1': 'Beto' },
      },
    });

    await expect(
      executionService(seeded, {
        admission: new OutboxAdmissionService(db, { limit: 1 }),
      }).execute(seeded.campaignId, randomUUID()),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_PREPARATION_BACKPRESSURE' });

    const execution = await db.campaignExecution.findFirstOrThrow({
      where: { tenantId: seeded.tenantId, campaignId: seeded.campaignId },
    });
    expect(execution.status).toBe('preparing');
    expect(await db.outboxEvent.count({ where: { tenantId: seeded.tenantId } })).toBe(1);
    // Preparation processes recipients by ascending id. The first (lowest id)
    // gets the single admitted intent; the next one stays owned by nobody:
    // not lost, not linked. Asserting by id order removes the UUID flake.
    const [preparedId, rejectedId] = [seeded.recipientId, secondRecipient.id].sort();
    expect(
      (await db.campaignRecipient.findUniqueOrThrow({ where: { id: preparedId } })).executionId,
    ).toBe(execution.id);
    expect(
      (await db.campaignRecipient.findUniqueOrThrow({ where: { id: rejectedId } })).executionId,
    ).toBeNull();

    const resumed = await executionService(seeded, {
      admission: new OutboxAdmissionService(db, { limit: 10 }),
    }).execute(seeded.campaignId, randomUUID());
    expect(resumed.preparedRecipients).toBe(2);
    expect(await db.outboxEvent.count({ where: { tenantId: seeded.tenantId } })).toBe(2);
    expect(
      await db.campaignRecipient.count({
        where: { campaignId: seeded.campaignId, executionId: execution.id },
      }),
    ).toBe(2);
    // One intent per recipient: replay of an already prepared recipient never
    // creates a second Message or OutboxEvent.
    const intents = await db.outboxEvent.findMany({
      where: { tenantId: seeded.tenantId },
      select: { campaignRecipientId: true },
    });
    expect(new Set(intents.map((intent) => intent.campaignRecipientId)).size).toBe(2);
    expect(
      (await db.campaignExecution.findUniqueOrThrow({ where: { id: execution.id } })).status,
    ).toBe('prepared');
  }, 60_000);
});
