import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { CampaignMediaService } from '../../services/campaigns/campaign-media.service';
import { CampaignMessageService } from '../../services/campaigns/campaign-message.service';
import { CampaignStatusService } from '../../services/campaigns/campaign-status.service';
import { CampaignWorkerService } from '../../services/campaigns/campaign-worker.service';
import { CampaignService } from '../../services/campaigns/campaign.service';
import { historicalPlatformCampaignScope } from '../../repositories/campaign-scope';
import { historicalPlatformTemplateScope } from '../../repositories/template-scope';
import { createCampaignSchema } from '../../services/campaigns/campaign-contract';
import { TemplateManagementService } from '../../services/templates/template-management.service';
import { TemplateStatusService } from '../../services/templates/template-status.service';
import { WhatsAppLineConfigResolver } from '../../services/whatsapp/whatsapp-line-config.resolver';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.6B campaign data ownership and PostgreSQL integrity.
 *
 * Every rejection in the first block is produced by PostgreSQL itself (FK,
 * unique index or trigger), not by a Prisma/repository mock. The second block
 * proves the legacy/async containment with the real database and a fake
 * provider/storage boundary.
 */
describe('Campaign tenant integrity and containment — real PostgreSQL', () => {
  const database = `campaign_integrity_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let prisma: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let userA: string;
  let userB: string;
  let userDual: string;
  let lineA: string;
  let lineB: string;
  let lineHist: string;
  let citizenA: string;
  let citizenB: string;
  let citizenHist: string;
  let conversationA: string;
  let conversationB: string;
  let conversationHist: string;
  let messageA: string;
  let messageB: string;
  let messageHist: string;
  let templateA: string;
  let templateB: string;
  let templateHist: string;
  let campaignA: string;
  let campaignB: string;
  let campaignHist: string;
  let attachmentA: string;
  let attachmentHist: string;
  let recipientA: string;
  let eventA: string;
  let eventHist: string;

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    const makeTenant = (label: string) =>
      prisma.tenant.create({
        data: {
          name: `Campaign ${label} ${suffix}`,
          slug: `campaign-${label}-${suffix}`,
          contactEmail: `campaign-${label}-${suffix}@example.test`,
          timezone: 'UTC',
          currency: 'MXN',
          status: 'active',
        },
      });
    tenantA = (await makeTenant('a')).id;
    tenantB = (await makeTenant('b')).id;

    const makeUser = async (label: string) =>
      (
        await prisma.user.create({
          data: {
            email: `campaign-${label}-${suffix}@example.test`,
            hashedPassword: 'not-a-real-hash',
          },
        })
      ).id;
    userA = await makeUser('a');
    userB = await makeUser('b');
    userDual = await makeUser('dual');
    for (const [tenantId, userId] of [
      [tenantA, userA],
      [tenantB, userB],
      [tenantA, userDual],
      [tenantB, userDual],
    ] as const)
      await prisma.tenantMembership.create({ data: { tenantId, userId, status: 'active' } });

    const makeLine = async (
      label: string,
      tenantId: string | null,
      waba: string,
      phoneNumberId: string,
    ) =>
      (
        await prisma.communicationLine.create({
          data: {
            tenantId,
            externalIdentifier: `ext-${label}-${suffix}`,
            displayName: `Line ${label}`,
            whatsappBusinessAccountId: waba,
            whatsappPhoneNumberId: phoneNumberId,
            whatsappAccessToken: 'fake-token',
            whatsappAppSecret: 'fake-secret',
          },
        })
      ).id;
    lineA = await makeLine('a', tenantA, '1000000001', '2000000001');
    lineB = await makeLine('b', tenantB, '1000000002', '2000000002');
    lineHist = await makeLine('h', null, '1000000003', '2000000003');

    const phone = () => `+5255${randomUUID().replace(/\D/g, '').slice(0, 10)}`;
    const makeCitizen = async (tenantId: string | null, phoneValue = phone()) =>
      (await prisma.citizen.create({ data: { tenantId, phone: phoneValue } })).id;
    citizenA = await makeCitizen(tenantA);
    citizenB = await makeCitizen(tenantB);
    citizenHist = await makeCitizen(null);

    const makeConversation = async (citizenId: string, tenantId: string | null) =>
      (
        await prisma.conversation.create({
          data: { citizenId, tenantId, isCanonical: true },
        })
      ).id;
    conversationA = await makeConversation(citizenA, tenantA);
    conversationB = await makeConversation(citizenB, tenantB);
    conversationHist = await makeConversation(citizenHist, null);

    const makeMessage = async (
      conversationId: string,
      tenantId: string | null,
      externalMessageId: string,
    ) =>
      (
        await prisma.message.create({
          data: {
            conversationId,
            tenantId,
            body: 'hola',
            direction: 'inbound',
            externalMessageId,
          },
        })
      ).id;
    messageA = await makeMessage(conversationA, tenantA, `wamid-a-${suffix}`);
    messageB = await makeMessage(conversationB, tenantB, `wamid-b-${suffix}`);
    messageHist = await makeMessage(conversationHist, null, `wamid-h-${suffix}`);

    templateA = `tpl-a-${suffix}`;
    templateB = `tpl-b-${suffix}`;
    templateHist = `tpl-h-${suffix}`;
    await prisma.managedTemplate.create({
      data: { templateId: templateA, tenantId: tenantA, wabaId: '1000000001' },
    });
    await prisma.managedTemplate.create({
      data: { templateId: templateB, tenantId: tenantB, wabaId: '1000000002' },
    });
    await prisma.managedTemplate.create({
      data: { templateId: templateHist, tenantId: null, wabaId: '1000000003' },
    });

    const snapshot = { id: '1', name: 'saludo', language: 'es_MX', components: [] };
    const newCampaign = async (options: {
      tenantId: string | null;
      lineId: string;
      phoneNumberId: string;
      templateId: string;
      createdBy: string;
      idempotencyKey?: string;
    }) =>
      (
        await prisma.campaign.create({
          data: {
            tenantId: options.tenantId,
            name: `Campaign ${options.templateId}`,
            purpose: 'test',
            lineId: options.lineId,
            phoneNumberId: options.phoneNumberId,
            templateId: options.templateId,
            templateSnapshot: snapshot,
            mappings: {},
            source: 'csv',
            total: 0,
            createdBy: options.createdBy,
            idempotencyKey: options.idempotencyKey ?? randomUUID(),
            requestHash: 'hash',
            consentConfirmedAt: new Date(),
          },
        })
      ).id;
    campaignA = await newCampaign({
      tenantId: tenantA,
      lineId: lineA,
      phoneNumberId: '2000000001',
      templateId: templateA,
      createdBy: userDual,
      idempotencyKey: randomUUID(),
    });
    campaignB = await newCampaign({
      tenantId: tenantB,
      lineId: lineB,
      phoneNumberId: '2000000002',
      templateId: templateB,
      createdBy: userB,
    });
    campaignHist = await newCampaign({
      tenantId: null,
      lineId: lineHist,
      phoneNumberId: '2000000003',
      templateId: templateHist,
      createdBy: userA,
    });

    attachmentA = (
      await prisma.campaignAttachment.create({
        data: {
          tenantId: tenantA,
          createdBy: userDual,
          lineId: lineA,
          templateId: templateA,
          fileId: randomUUID(),
          folderId: 'folder-a',
          filename: 'a.pdf',
          mimeType: 'application/pdf',
          mediaType: 'DOCUMENT',
          url: 'https://example.invalid/a.pdf',
          viewUrl: 'https://example.invalid/a.pdf',
        },
      })
    ).id;
    attachmentHist = (
      await prisma.campaignAttachment.create({
        data: {
          tenantId: null,
          createdBy: userA,
          lineId: lineHist,
          templateId: templateHist,
          fileId: randomUUID(),
          folderId: 'folder-h',
          filename: 'h.pdf',
          mimeType: 'application/pdf',
          mediaType: 'DOCUMENT',
          url: 'https://example.invalid/h.pdf',
          viewUrl: 'https://example.invalid/h.pdf',
        },
      })
    ).id;

    recipientA = (
      await prisma.campaignRecipient.create({
        data: {
          campaignId: campaignA,
          citizenId: citizenA,
          phone: `52155${suffix.slice(0, 6)}1`,
          variables: {},
        },
      })
    ).id;

    eventA = String(
      (
        await prisma.templateStatusEvent.create({
          data: {
            dedupeKey: `dedupe-a-${suffix}`,
            tenantId: tenantA,
            wabaId: '1000000001',
            templateId: templateA,
            templateName: 'saludo',
            status: 'APPROVED',
            occurredAt: new Date(),
          },
        })
      ).id,
    );
    eventHist = String(
      (
        await prisma.templateStatusEvent.create({
          data: {
            dedupeKey: `dedupe-h-${suffix}`,
            tenantId: null,
            wabaId: '1000000003',
            templateId: templateHist,
            templateName: 'saludo',
            status: 'APPROVED',
            occurredAt: new Date(),
          },
        })
      ).id,
    );
  }, 180000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await dropIsolatedDatabase(admin, database);
      await admin.$disconnect();
    }
  });

  async function newCampaign(overrides: Record<string, unknown> = {}) {
    return prisma.campaign.create({
      data: {
        name: 'extra',
        purpose: 'test',
        lineId: lineHist,
        phoneNumberId: '2000000003',
        templateId: templateHist,
        templateSnapshot: {},
        mappings: {},
        source: 'csv',
        total: 0,
        createdBy: userA,
        idempotencyKey: randomUUID(),
        requestHash: 'hash',
        consentConfirmedAt: new Date(),
        ...overrides,
      },
    });
  }

  describe('ownership integrity (PostgreSQL)', () => {
    it('persists valid private campaigns for A and B and a historical one', async () => {
      const [a, b, h] = await Promise.all([
        prisma.campaign.findUniqueOrThrow({ where: { id: campaignA } }),
        prisma.campaign.findUniqueOrThrow({ where: { id: campaignB } }),
        prisma.campaign.findUniqueOrThrow({ where: { id: campaignHist } }),
      ]);
      expect(a.tenantId).toBe(tenantA);
      expect(b.tenantId).toBe(tenantB);
      expect(h.tenantId).toBeNull();
    });

    it('rejects a campaign whose line belongs to another tenant', async () => {
      await expect(
        newCampaign({
          tenantId: tenantA,
          lineId: lineB,
          phoneNumberId: '2000000002',
          templateId: templateB,
        }),
      ).rejects.toThrow();
    });

    it('rejects a private campaign on a historical line', async () => {
      await expect(
        newCampaign({ tenantId: tenantA, lineId: lineHist, phoneNumberId: '2000000003' }),
      ).rejects.toThrow();
    });

    it('rejects a historical campaign on a private line (MATCH SIMPLE gap)', async () => {
      await expect(
        newCampaign({ tenantId: null, lineId: lineA, phoneNumberId: '2000000001' }),
      ).rejects.toThrow(/historical campaign cannot reference a tenant-owned line/);
    });

    it('rejects a phone-number snapshot that does not match the line', async () => {
      await expect(
        newCampaign({ tenantId: tenantA, lineId: lineA, phoneNumberId: '999999' }),
      ).rejects.toThrow(/phone number snapshot does not match/);
    });

    it('never clears or reassigns an owner, nor swaps the owned line', async () => {
      await expect(
        prisma.campaign.update({ where: { id: campaignA }, data: { tenantId: tenantB } }),
      ).rejects.toThrow(/cross-tenant campaign line|immutable/);
      await expect(
        prisma.campaign.update({ where: { id: campaignA }, data: { tenantId: null } }),
      ).rejects.toThrow(/immutable/);
      await expect(
        prisma.campaign.update({ where: { id: campaignA }, data: { lineId: lineB } }),
      ).rejects.toThrow(/immutable/);
    });

    it('keeps a tenant while deleting the owner (RESTRICT) and its line', async () => {
      await expect(prisma.tenant.delete({ where: { id: tenantA } })).rejects.toThrow();
      await expect(
        prisma.communicationLine.delete({ where: { id: lineA } }),
      ).rejects.toThrow();
      expect(await prisma.campaign.count({ where: { id: campaignA } })).toBe(1);
    });

    it('rejects a line owner or provider identity change under a campaign', async () => {
      await expect(
        prisma.communicationLine.update({ where: { id: lineA }, data: { tenantId: tenantB } }),
      ).rejects.toThrow();
      await expect(
        prisma.communicationLine.update({
          where: { id: lineA },
          data: { whatsappPhoneNumberId: 'rotated-phone' },
        }),
      ).rejects.toThrow(/cannot change the provider phone number id/);
    });

    it('rejects a recipient whose Citizen is outside the campaign scope', async () => {
      await expect(
        prisma.campaignRecipient.create({
          data: { campaignId: campaignA, citizenId: citizenB, phone: '5215500000002', variables: {} },
        }),
      ).rejects.toThrow(/outside the campaign scope/);
      await expect(
        prisma.campaignRecipient.create({
          data: { campaignId: campaignHist, citizenId: citizenA, phone: '5215500000003', variables: {} },
        }),
      ).rejects.toThrow(/outside the campaign scope/);
      await expect(
        prisma.campaignRecipient.create({
          data: { campaignId: campaignA, citizenId: citizenHist, phone: '5215500000004', variables: {} },
        }),
      ).rejects.toThrow(/outside the campaign scope/);
    });

    it('rejects a recipient provider message projected for another tenant', async () => {
      await expect(
        prisma.campaignRecipient.create({
          data: {
            campaignId: campaignA,
            phone: '5215500000005',
            variables: {},
            messageId: `wamid-b-${suffix}`,
          },
        }),
      ).rejects.toThrow(/provider message belongs to another tenant scope/);
    });

    it('keeps CSV recipients (no Citizen) owned through their campaign', async () => {
      const row = await prisma.campaignRecipient.create({
        data: { campaignId: campaignA, phone: '5215500000006', variables: {} },
      });
      const owner = await prisma.campaign.findUniqueOrThrow({ where: { id: row.campaignId } });
      expect(row.citizenId).toBeNull();
      expect(owner.tenantId).toBe(tenantA);
    });

    it('keeps the same phone in two companies without crossing ownership', async () => {
      const sharedPhone = `+5255${suffix.replace(/\D/g, '').slice(0, 8)}99`;
      const [a, b] = await Promise.all([
        prisma.citizen.create({ data: { tenantId: tenantA, phone: sharedPhone } }),
        prisma.citizen.create({ data: { tenantId: tenantB, phone: sharedPhone } }),
      ]);
      const ra = await prisma.campaignRecipient.create({
        data: { campaignId: campaignA, citizenId: a.id, phone: '5215500000007', variables: {} },
      });
      const rb = await prisma.campaignRecipient.create({
        data: { campaignId: campaignB, citizenId: b.id, phone: '5215500000007', variables: {} },
      });
      const [ca, cb] = await Promise.all([
        prisma.campaign.findUniqueOrThrow({ where: { id: ra.campaignId } }),
        prisma.campaign.findUniqueOrThrow({ where: { id: rb.campaignId } }),
      ]);
      expect(ca.tenantId).toBe(tenantA);
      expect(cb.tenantId).toBe(tenantB);
      expect((await prisma.citizen.findUniqueOrThrow({ where: { id: ra.citizenId! } })).tenantId).toBe(
        tenantA,
      );
      expect((await prisma.citizen.findUniqueOrThrow({ where: { id: rb.citizenId! } })).tenantId).toBe(
        tenantB,
      );
    });

    it('rejects attachment line/campaign/template disagreements', async () => {
      const base = {
        createdBy: userA,
        templateId: templateA,
        fileId: randomUUID(),
        folderId: 'f',
        filename: 'x.pdf',
        mimeType: 'application/pdf',
        mediaType: 'DOCUMENT',
        url: 'https://example.invalid/x.pdf',
        viewUrl: 'https://example.invalid/x.pdf',
      };
      await expect(
        prisma.campaignAttachment.create({
          data: { ...base, tenantId: tenantA, lineId: lineB },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.campaignAttachment.create({
          data: { ...base, fileId: randomUUID(), tenantId: tenantA, lineId: lineA, campaignId: campaignB },
        }),
      ).rejects.toThrow(/owners differ/);
      await expect(
        prisma.campaignAttachment.create({
          data: {
            ...base,
            fileId: randomUUID(),
            tenantId: tenantB,
            lineId: lineB,
            templateId: templateA,
          },
        }),
      ).rejects.toThrow(/managed template owners differ/);
    });

    it('rejects cross-tenant attachment reuse by a dual user and historical conversion', async () => {
      // attachmentA was uploaded by the dual user; it still belongs to A.
      await expect(
        prisma.campaignAttachment.update({
          where: { id: attachmentA },
          data: { campaignId: campaignB },
        }),
      ).rejects.toThrow(/owners differ/);
      await expect(
        prisma.campaignAttachment.update({
          where: { id: attachmentA },
          data: { tenantId: tenantB },
        }),
      ).rejects.toThrow(/cross-tenant campaign attachment line|immutable/);
      await expect(
        prisma.campaignAttachment.update({
          where: { id: attachmentHist },
          data: { campaignId: campaignA },
        }),
      ).rejects.toThrow(/owners differ/);
    });

    it('rejects managed-template owner/WABA disagreements and reassignment', async () => {
      await expect(
        prisma.managedTemplate.create({
          data: { templateId: `tpl-x-${suffix}`, tenantId: tenantA, wabaId: '1000000002' },
        }),
      ).rejects.toThrow(/another tenant/);
      await expect(
        prisma.managedTemplate.update({
          where: { templateId: templateA },
          data: { tenantId: tenantB },
        }),
      ).rejects.toThrow(/another tenant|immutable/);
    });

    it('rejects a template status event with an incompatible owner or WABA', async () => {
      const base = {
        templateName: 'saludo',
        status: 'APPROVED',
        occurredAt: new Date(),
      };
      await expect(
        prisma.templateStatusEvent.create({
          data: {
            ...base,
            dedupeKey: `bad-owner-${suffix}`,
            tenantId: tenantB,
            wabaId: '1000000001',
            templateId: templateA,
          },
        }),
      ).rejects.toThrow(/owner does not match/);
      await expect(
        prisma.templateStatusEvent.create({
          data: {
            ...base,
            dedupeKey: `bad-waba-${suffix}`,
            tenantId: tenantA,
            wabaId: '1000000002',
            templateId: templateA,
          },
        }),
      ).rejects.toThrow(/WABA does not match/);
      await expect(
        prisma.templateStatusEvent.create({
          data: {
            ...base,
            dedupeKey: `no-proof-${suffix}`,
            tenantId: tenantA,
            wabaId: '1000000002',
            templateId: `unknown-${suffix}`,
          },
        }),
      ).rejects.toThrow(/no local proof/);
    });

    it('preserves recipient uniqueness per campaign and phone', async () => {
      await expect(
        prisma.campaignRecipient.create({
          data: {
            campaignId: campaignA,
            phone: (await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: recipientA } }))
              .phone,
            variables: {},
          },
        }),
      ).rejects.toThrow();
    });

    it('partitions idempotency by tenant while preserving historical uniqueness', async () => {
      const key = randomUUID();
      await prisma.campaign.update({ where: { id: campaignB }, data: { createdBy: userDual } });
      const first = await newCampaign({
        tenantId: tenantA,
        lineId: lineA,
        phoneNumberId: '2000000001',
        templateId: templateA,
        createdBy: userDual,
        idempotencyKey: key,
      });
      // Phase 2.6C: the global index is gone, so the same actor/key in another
      // tenant is an independent campaign.
      const second = await newCampaign({
        tenantId: tenantB,
        lineId: lineB,
        phoneNumberId: '2000000002',
        templateId: templateB,
        createdBy: userDual,
        idempotencyKey: key,
      });
      expect(second.id).not.toBe(first.id);
      const inA = await prisma.campaign.findFirst({
        where: { createdBy: userDual, idempotencyKey: key, tenantId: tenantA },
      });
      const inB = await prisma.campaign.findFirst({
        where: { createdBy: userDual, idempotencyKey: key, tenantId: tenantB },
      });
      expect(inA?.id).toBe(first.id);
      expect(inB?.id).toBe(second.id);
      // The historical partition keeps its own uniqueness.
      const historicalKey = randomUUID();
      const historical = await newCampaign({
        tenantId: null,
        lineId: lineHist,
        phoneNumberId: '2000000003',
        templateId: templateHist,
        createdBy: userDual,
        idempotencyKey: historicalKey,
      });
      await expect(
        newCampaign({
          tenantId: null,
          lineId: lineHist,
          phoneNumberId: '2000000003',
          templateId: templateHist,
          createdBy: userDual,
          idempotencyKey: historicalKey,
        }),
      ).rejects.toThrow();
      expect(
        await prisma.campaign.findFirst({
          where: { createdBy: userDual, idempotencyKey: historicalKey, tenantId: null },
        }),
      ).toMatchObject({ id: historical.id });
      const indexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
        SELECT indexname FROM pg_indexes
        WHERE tablename = 'campaigns' AND indexname IN (
          'campaigns_created_by_idempotency_key_key',
          'uq_campaigns_tenant_creator_idempotency',
          'uq_campaigns_creator_idempotency_historical'
        ) ORDER BY indexname`;
      expect(indexes.map((i) => i.indexname)).toEqual([
        'uq_campaigns_creator_idempotency_historical',
        'uq_campaigns_tenant_creator_idempotency',
      ]);
    });
  });

  describe('legacy and asynchronous containment', () => {
    afterEach(() => jest.restoreAllMocks());

    it('legacy list/detail never expose a private campaign', async () => {
      const service = new CampaignService(
        prisma as never,
        historicalPlatformCampaignScope('campaign-integrity.legacy'),
      );
      const page = await service.list(1);
      const ids = page.rows.map((r) => r.id);
      expect(ids).toContain(campaignHist);
      expect(ids).not.toContain(campaignA);
      expect(ids).not.toContain(campaignB);
      await expect(service.detail(campaignA, 1)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.detail(campaignHist, 1)).resolves.toMatchObject({ id: campaignHist });
    });

    it('legacy creation refuses a tenant-owned line', async () => {
      const input = createCampaignSchema.parse({
        name: 'Aviso',
        purpose: 'Info',
        lineId: lineA,
        templateId: '123',
        consentConfirmed: true,
        mappings: {},
        audience: { source: 'csv', phoneColumn: 'tel', rows: [{ tel: '525512345678' }] },
      });
      await expect(
        new CampaignService(
          prisma as never,
          historicalPlatformCampaignScope('campaign-integrity.legacy', 'write'),
        ).create(input, userA, randomUUID()),
      ).rejects.toMatchObject({ statusCode: 403 });
    });

    it('legacy citizen audience cannot pull a private contact', async () => {
      jest
        .spyOn(TemplateManagementService.prototype, 'config')
        .mockResolvedValue({ phoneNumberId: '2000000003', tenantId: null } as never);
      jest.spyOn(TemplateManagementService.prototype, 'assertOwnership').mockResolvedValue({
        id: '1',
        name: 'saludo',
        language: 'es_MX',
        category: 'UTILITY',
        status: 'APPROVED',
        components: [{ type: 'BODY', text: 'Hola' }],
      });
      const input = createCampaignSchema.parse({
        name: 'Aviso',
        purpose: 'Info',
        lineId: lineHist,
        templateId: '1',
        consentConfirmed: true,
        mappings: {},
        audience: { source: 'citizen', citizenIds: [citizenA] },
      });
      await expect(
        new CampaignService(
          prisma as never,
          historicalPlatformCampaignScope('campaign-integrity.legacy', 'write'),
        ).create(input, userA, randomUUID()),
      ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('template routes only list and resolve historical lines', async () => {
      const service = new TemplateManagementService(prisma as never, historicalPlatformTemplateScope('templates.legacy'));
      const lines = await service.lines();
      expect(lines.map((l) => l.id)).toEqual([lineHist]);
      await expect(service.config(lineA)).rejects.toMatchObject({ statusCode: 403 });
      await expect(service.config(lineHist)).resolves.toMatchObject({ tenantId: null });
    });

    it('template status stream reads only historical events', async () => {
      const service = new TemplateStatusService(prisma as never);
      expect(await service.since('1000000001', '0')).toEqual([]);
      const history = await service.since('1000000003', '0');
      expect(history.map((e) => e.id)).toContain(eventHist);
      expect(await service.cursor('1000000001')).toBe('0');
    });

    it('campaign worker does not claim, resolve credentials or call the provider for a private campaign', async () => {
      const resolve = jest.spyOn(WhatsAppLineConfigResolver.prototype, 'resolve');
      const send = jest.spyOn(global, 'fetch');
      const before = await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: recipientA } });
      const result = await new CampaignWorkerService(prisma as never).processBatch(campaignA);
      expect(result).toBe('noop');
      expect(resolve).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      const after = await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: recipientA } });
      expect(after.dispatchState).toBe(before.dispatchState);
      expect(after.status).toBe(before.status);
      expect((await prisma.campaign.findUniqueOrThrow({ where: { id: campaignA } })).status).toBe(
        'queued',
      );
    });

    it('campaign message sync does not project a private campaign into chat history', async () => {
      const wamid = `wamid-private-${suffix}`;
      await prisma.campaignRecipient.update({
        where: { id: recipientA },
        data: { messageId: wamid, dispatchState: 'accepted', acceptedAt: new Date() },
      });
      await new CampaignMessageService(prisma as never).sync(recipientA);
      const projection = await prisma.message.findUnique({
        where: { idempotencyKey: `campaign:${recipientA}` },
      });
      expect(projection).toBeNull();
    });

    it('campaign status webhook cannot modify a private campaign by wamid/phone', async () => {
      const wamid = `wamid-webhook-${suffix}`;
      const recipient = await prisma.campaignRecipient.findUniqueOrThrow({
        where: { id: recipientA },
      });
      await prisma.campaignRecipient.update({
        where: { id: recipientA },
        data: { messageId: wamid, dispatchState: 'sending', status: 'pending' },
      });
      await new CampaignStatusService(prisma as never).ingest({
        object: 'whatsapp_business_account',
        entry: [
          {
            id: '1000000001',
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: '2000000001' },
                  statuses: [
                    {
                      id: wamid,
                      status: 'read',
                      recipient_id: recipient.phone,
                      timestamp: '1700000000',
                    },
                  ],
                },
              },
            ],
          },
        ],
      } as never);
      const after = await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: recipientA } });
      expect(after.status).toBe('pending');
      expect(after.dispatchState).toBe('sending');
    });

    it('campaign media refuses a private line before touching storage', async () => {
      const storage = {
        uploadStream: jest.fn(),
        delete: jest.fn(),
      };
      const service = new CampaignMediaService(
        prisma as never,
        historicalPlatformCampaignScope('campaign-media.legacy', 'write'),
        storage as never,
        'fake-public-bucket',
      );
      await expect(
        service.upload(
          { name: 'Aviso', lineId: lineA, templateId: templateA },
          userA,
          {
            filename: 'a.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from('%PDF-1.7'),
          },
        ),
      ).rejects.toMatchObject({ statusCode: 403 });
      expect(storage.uploadStream).not.toHaveBeenCalled();
    });
  });
});
