import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../utils/app-error';
import {
  CampaignRecipientRepository,
  CampaignRepository,
} from '../../repositories/campaign.repository';
import {
  historicalPlatformCampaignScope,
  isPrivateCampaignScope,
  verifiedTenantCampaignScope,
  withCampaignScope,
} from '../../repositories/campaign-scope';
import { CampaignService } from '../../services/campaigns/campaign.service';
import { createCampaignSchema } from '../../services/campaigns/campaign-contract';
import {
  TemplateManagementService,
  type MetaTemplate,
} from '../../services/templates/template-management.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.6C scoped campaign repositories, services and audiences.
 *
 * Uses a real, disposable PostgreSQL database with two tenants, a dual user and
 * independent lines/WABAs/citizens. Provider and storage boundaries are fakes;
 * no Meta call, no WhatsApp send and no shared database is touched.
 */
describe('Scoped campaign repositories and audiences — real PostgreSQL', () => {
  const database = `campaign_scoped_${randomUUID().replaceAll('-', '')}`;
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
  let campaignA: string;
  let campaignB: string;
  let campaignHist: string;
  let recipientA: string;
  let recipientB: string;
  let attachmentA: string;
  let attachmentB: string;
  let attachmentHist: string;
  const sharedPhone = `5255${randomUUID().replace(/\D/g, '').slice(0, 10)}`;

  const scopeA = () => verifiedTenantCampaignScope(tenantA, 'campaign-scoped.test', 'write');
  const scopeB = () => verifiedTenantCampaignScope(tenantB, 'campaign-scoped.test', 'write');
  const readA = () => verifiedTenantCampaignScope(tenantA, 'campaign-scoped.test', 'read');
  const historical = () => historicalPlatformCampaignScope('campaign-scoped.legacy', 'write');

  const template = (templateId: string, media = false): MetaTemplate =>
    ({
      id: templateId,
      name: `template-${templateId}`,
      language: 'es_MX',
      category: 'UTILITY',
      status: 'APPROVED',
      components: media
        ? [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Hola' }]
        : [{ type: 'BODY', text: 'Hola' }],
    }) as MetaTemplate;

  /** Fake provider boundary: never contacts Meta. */
  function mockTemplateProvider(media = false) {
    return jest
      .spyOn(TemplateManagementService.prototype, 'assertOwnership')
      .mockImplementation(async (_lineId: string, templateId: string) =>
        template(templateId, media),
      );
  }

  function csvInput(lineId: string, phone = '525512345678', name = 'Aviso') {
    return createCampaignSchema.parse({
      name,
      purpose: 'Info',
      lineId,
      templateId: '1001',
      consentConfirmed: true,
      mappings: {},
      audience: { source: 'csv', phoneColumn: 'tel', rows: [{ tel: phone }] },
    });
  }

  function citizenInput(lineId: string, citizenIds: string[]) {
    return createCampaignSchema.parse({
      name: 'Aviso ciudadano',
      purpose: 'Info',
      lineId,
      templateId: '1001',
      consentConfirmed: true,
      mappings: {},
      audience: { source: 'citizen', citizenIds },
    });
  }

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    const makeTenant = (label: string) =>
      prisma.tenant.create({
        data: {
          name: `Scoped ${label} ${suffix}`,
          slug: `scoped-${label}-${suffix}`,
          contactEmail: `scoped-${label}-${suffix}@example.test`,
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
            email: `scoped-${label}-${suffix}@example.test`,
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
    lineA = await makeLine('a', tenantA, '3000000001', '4000000001');
    lineB = await makeLine('b', tenantB, '3000000002', '4000000002');
    lineHist = await makeLine('h', null, '3000000003', '4000000003');

    const makeCitizen = async (tenantId: string | null, phone: string) =>
      (
        await prisma.citizen.create({
          data: { tenantId, phone, name: 'Ana', consentGiven: true, consentAt: new Date() },
        })
      ).id;
    citizenA = await makeCitizen(tenantA, sharedPhone);
    citizenB = await makeCitizen(tenantB, sharedPhone);
    citizenHist = await makeCitizen(null, `5255${randomUUID().replace(/\D/g, '').slice(0, 10)}`);

    const makeCampaign = async (
      tenantId: string | null,
      lineId: string,
      phoneNumberId: string,
      createdBy: string,
    ) =>
      (
        await prisma.campaign.create({
          data: {
            tenantId,
            name: `Campaign ${tenantId ?? 'historical'}`,
            purpose: 'fixture',
            lineId,
            phoneNumberId,
            templateId: '1001',
            templateSnapshot: template('1001') as never,
            mappings: {},
            source: 'csv',
            total: 1,
            createdBy,
            idempotencyKey: randomUUID(),
            requestHash: `hash-${randomUUID()}`,
            consentConfirmedAt: new Date(),
            recipients: {
              create: { phone: `5255${randomUUID().replace(/\D/g, '').slice(0, 10)}`, variables: {} },
            },
          },
          include: { recipients: true },
        })
      ).id;
    campaignA = await makeCampaign(tenantA, lineA, '4000000001', userA);
    campaignB = await makeCampaign(tenantB, lineB, '4000000002', userB);
    campaignHist = await makeCampaign(null, lineHist, '4000000003', userA);
    recipientA = (
      await prisma.campaignRecipient.findFirstOrThrow({ where: { campaignId: campaignA } })
    ).id;
    recipientB = (
      await prisma.campaignRecipient.findFirstOrThrow({ where: { campaignId: campaignB } })
    ).id;

    const makeAttachment = async (
      tenantId: string | null,
      lineId: string,
      templateId: string,
      createdBy: string,
    ) =>
      (
        await prisma.campaignAttachment.create({
          data: {
            tenantId,
            createdBy,
            lineId,
            templateId,
            fileId: `file-${randomUUID()}`,
            folderId: 'campanas/test',
            filename: 'aviso.png',
            mimeType: 'image/png',
            mediaType: 'IMAGE',
            url: `https://storage.example.invalid/${randomUUID()}.png`,
            viewUrl: `https://storage.example.invalid/${randomUUID()}.png`,
          },
        })
      ).id;
    attachmentA = await makeAttachment(tenantA, lineA, '1001', userDual);
    attachmentB = await makeAttachment(tenantB, lineB, '1002', userDual);
    attachmentHist = await makeAttachment(null, lineHist, '1003', userA);
  }, 120000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma?.$disconnect();
    if (admin) {
      await dropIsolatedDatabase(admin, database);
      await admin.$disconnect();
    }
  });

  afterEach(() => jest.restoreAllMocks());

  describe('scoped reads', () => {
    it('lists and counts only the authorized tenant', async () => {
      const a = await new CampaignRepository(prisma as never, readA()).list(1, 25);
      expect(a.rows.map((r) => r.id)).toEqual(expect.arrayContaining([campaignA]));
      expect(a.rows.map((r) => r.id)).not.toContain(campaignB);
      expect(a.rows.map((r) => r.id)).not.toContain(campaignHist);
      expect(a.total).toBe(await new CampaignRepository(prisma as never, readA()).count());
      const b = await new CampaignRepository(prisma as never, scopeB()).list(1, 25);
      expect(b.rows.map((r) => r.id)).toEqual(expect.arrayContaining([campaignB]));
      expect(b.rows.map((r) => r.id)).not.toContain(campaignA);
    });

    it('does not grant access by foreign UUID', async () => {
      const service = new CampaignService(prisma as never, readA());
      await expect(service.detail(campaignB, 1)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.detail(campaignHist, 1)).rejects.toMatchObject({ statusCode: 404 });
      expect(await new CampaignRepository(prisma as never, readA()).findById(campaignB)).toBeNull();
    });

    it('never exposes recipients of another campaign', async () => {
      const detail = await new CampaignService(prisma as never, readA()).detail(campaignA, 1);
      expect(detail.recipients.map((r) => r.id)).toContain(recipientA);
      expect(detail.recipients.map((r) => r.id)).not.toContain(recipientB);
      expect(await new CampaignRecipientRepository(prisma as never, readA()).findById(recipientB)).toBeNull();
    });

    it('keeps counts, pagination and ordering inside the tenant', async () => {
      for (const index of [1, 2]) {
        await prisma.campaign.create({
          data: {
            tenantId: tenantA,
            name: `Paged ${index}`,
            purpose: 'fixture',
            lineId: lineA,
            phoneNumberId: '4000000001',
            templateId: '1001',
            templateSnapshot: template('1001') as never,
            mappings: {},
            source: 'csv',
            total: 0,
            createdBy: userA,
            idempotencyKey: randomUUID(),
            requestHash: `hash-${randomUUID()}`,
            consentConfirmedAt: new Date(),
          },
        });
      }
      const repo = new CampaignRepository(prisma as never, scopeA());
      const first = await repo.list(1, 2);
      const second = await repo.list(2, 2);
      expect(first.rows).toHaveLength(2);
      expect(first.rows.map((r) => r.id)).not.toEqual(second.rows.map((r) => r.id));
      expect([...first.rows, ...second.rows].every((r) => r.id !== campaignB)).toBe(true);
      expect(first.total).toBe(second.total);
    });

    it('cannot widen the scope through caller filters', () => {
      expect(withCampaignScope(readA(), { tenantId: tenantB })).toMatchObject({ tenantId: tenantA });
      expect(withCampaignScope(historicalPlatformCampaignScope('legacy'), {})).toMatchObject({
        tenantId: null,
      });
    });

    it('rejects a read scope used for a write', async () => {
      const read = new CampaignRepository(prisma as never, readA());
      await expect(
        read.createWithAudience({
          campaign: {
            name: 'x',
            purpose: 'x',
            lineId: lineA,
            phoneNumberId: '4000000001',
            templateId: '1001',
            templateSnapshot: template('1001') as never,
            mappings: {},
            source: 'csv',
            total: 0,
            createdBy: userA,
            idempotencyKey: randomUUID(),
            requestHash: 'hash',
            consentConfirmedAt: new Date(),
          },
          recipients: [],
        }),
      ).rejects.toMatchObject({ statusCode: 403 });
    });
  });

  describe('audiences', () => {
    it('creates a private campaign with an own audience and does not dispatch', async () => {
      mockTemplateProvider();
      const dispatchCampaign = jest.fn();
      const service = new CampaignService(prisma as never, scopeA(), { dispatchCampaign } as never);
      const result = await service.create(csvInput(lineA), userA, randomUUID());
      const campaign = await prisma.campaign.findUniqueOrThrow({
        where: { id: result.id },
        include: { recipients: true },
      });
      expect(campaign.tenantId).toBe(tenantA);
      expect(campaign.recipients).toHaveLength(1);
      expect(campaign.recipients[0]).toMatchObject({
        status: 'pending',
        dispatchState: 'queued',
        citizenId: null,
      });
      expect(dispatchCampaign).not.toHaveBeenCalled();
      expect(isPrivateCampaignScope(scopeA())).toBe(true);
    });

    it('rejects a foreign citizen and does not copy its phone', async () => {
      mockTemplateProvider();
      const service = new CampaignService(prisma as never, scopeA());
      const before = await prisma.campaign.count();
      await expect(
        service.create(citizenInput(lineA, [citizenB]), userA, randomUUID()),
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(await prisma.campaign.count()).toBe(before);
    });

    it('rejects a historical citizen from a private context', async () => {
      mockTemplateProvider();
      const service = new CampaignService(prisma as never, scopeA());
      await expect(
        service.create(citizenInput(lineA, [citizenHist]), userA, randomUUID()),
      ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('accepts an own citizen and persists its tenant-derived recipient', async () => {
      mockTemplateProvider();
      const service = new CampaignService(prisma as never, scopeA());
      const result = await service.create(citizenInput(lineA, [citizenA]), userA, randomUUID());
      const recipient = await prisma.campaignRecipient.findFirstOrThrow({
        where: { campaignId: result.id },
      });
      expect(recipient.citizenId).toBe(citizenA);
    });

    it('rejects a foreign or historical line from a private context', async () => {
      mockTemplateProvider();
      const service = new CampaignService(prisma as never, scopeA());
      await expect(
        service.create(csvInput(lineB), userA, randomUUID()),
      ).rejects.toMatchObject({ statusCode: 404 });
      await expect(
        service.create(csvInput(lineHist), userA, randomUUID()),
      ).rejects.toMatchObject({ statusCode: 404 });
    });

    it('rejects a foreign attachment and never reuses it across tenants', async () => {
      mockTemplateProvider(true);
      const serviceA = new CampaignService(prisma as never, scopeA());
      const serviceB = new CampaignService(prisma as never, scopeB());
      const mediaInput = (lineId: string, templateId: string) =>
        createCampaignSchema.parse({
          name: 'Media',
          purpose: 'Info',
          lineId,
          templateId,
          consentConfirmed: true,
          mappings: {},
          attachmentId: attachmentA,
          audience: { source: 'csv', phoneColumn: 'tel', rows: [{ tel: '525512345678' }] },
        });
      // Foreign attachment is invisible and rejected.
      await expect(
        serviceB.create(mediaInput(lineB, '1002'), userDual, randomUUID()),
      ).rejects.toMatchObject({ statusCode: 400 });
      // The dual user claims it in A; a second claim in A also fails.
      await serviceA.create(mediaInput(lineA, '1001'), userDual, randomUUID());
      await expect(
        serviceA.create(mediaInput(lineA, '1001'), userDual, randomUUID()),
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(
        await prisma.campaignAttachment.findUniqueOrThrow({ where: { id: attachmentA } }),
      ).toMatchObject({ campaignId: expect.any(String) });
    });

    it('does not cross resources when two tenants share a phone number', async () => {
      mockTemplateProvider();
      const serviceA = new CampaignService(prisma as never, scopeA());
      await expect(
        serviceA.create(citizenInput(lineA, [citizenB]), userA, randomUUID()),
      ).rejects.toMatchObject({ statusCode: 400 });
      const serviceB = new CampaignService(prisma as never, scopeB());
      const result = await serviceB.create(citizenInput(lineB, [citizenB]), userB, randomUUID());
      const recipient = await prisma.campaignRecipient.findFirstOrThrow({
        where: { campaignId: result.id },
      });
      expect(recipient.citizenId).toBe(citizenB);
    });

    it('lets CSV recipients inherit ownership from the campaign without linking citizens', async () => {
      mockTemplateProvider();
      const service = new CampaignService(prisma as never, scopeA());
      // The phone belongs to B's citizen; it must not be enriched or linked.
      const result = await service.create(
        csvInput(lineA, sharedPhone),
        userA,
        randomUUID(),
      );
      const campaign = await prisma.campaign.findUniqueOrThrow({
        where: { id: result.id },
        include: { recipients: true },
      });
      expect(campaign.tenantId).toBe(tenantA);
      expect(campaign.recipients[0].citizenId).toBeNull();
      expect(campaign.recipients[0].phone).toBe(sharedPhone);
    });

    it('rejects duplicate audience phones before persisting anything', async () => {
      mockTemplateProvider();
      const service = new CampaignService(prisma as never, scopeA());
      const before = await prisma.campaign.count();
      const input = createCampaignSchema.parse({
        name: 'Duplicado',
        purpose: 'Info',
        lineId: lineA,
        templateId: '1001',
        consentConfirmed: true,
        mappings: {},
        audience: {
          source: 'csv',
          phoneColumn: 'tel',
          rows: [{ tel: '525512345678' }, { tel: '5215512345678' }],
        },
      });
      await expect(service.create(input, userA, randomUUID())).rejects.toMatchObject({
        statusCode: 400,
      });
      expect(await prisma.campaign.count()).toBe(before);
    });
  });

  describe('idempotency and transactions', () => {
    it('replays the same tenant, actor, key and content', async () => {
      mockTemplateProvider();
      const service = new CampaignService(prisma as never, scopeA());
      const key = randomUUID();
      const input = csvInput(lineA, '525511111111');
      const first = await service.create(input, userA, key);
      const second = await service.create(input, userA, key);
      expect(second.id).toBe(first.id);
      expect(
        await prisma.campaign.count({ where: { createdBy: userA, idempotencyKey: key } }),
      ).toBe(1);
    });

    it('rejects the same key with different content', async () => {
      mockTemplateProvider();
      const service = new CampaignService(prisma as never, scopeA());
      const key = randomUUID();
      await service.create(csvInput(lineA, '525522222222', 'Uno'), userA, key);
      await expect(
        service.create(csvInput(lineA, '525522222222', 'Dos'), userA, key),
      ).rejects.toMatchObject({ statusCode: 409 });
    });

    it('allows a dual user to reuse the same key in two tenants', async () => {
      mockTemplateProvider();
      const key = randomUUID();
      const a = await new CampaignService(prisma as never, scopeA()).create(
        csvInput(lineA, '525533333333'),
        userDual,
        key,
      );
      const b = await new CampaignService(prisma as never, scopeB()).create(
        csvInput(lineB, '525533333333'),
        userDual,
        key,
      );
      expect(a.id).not.toBe(b.id);
      expect(
        await prisma.campaign.count({ where: { createdBy: userDual, idempotencyKey: key } }),
      ).toBe(2);
    });

    it('does not share replay between the historical and private scopes', async () => {
      mockTemplateProvider();
      const key = randomUUID();
      const historicalService = new CampaignService(prisma as never, historical());
      const privateService = new CampaignService(prisma as never, scopeA());
      const h = await historicalService.create(csvInput(lineHist, '525544444444'), userA, key);
      const p = await privateService.create(csvInput(lineA, '525544444444'), userA, key);
      expect(h.id).not.toBe(p.id);
      expect((await prisma.campaign.findUniqueOrThrow({ where: { id: h.id } })).tenantId).toBeNull();
      expect((await prisma.campaign.findUniqueOrThrow({ where: { id: p.id } })).tenantId).toBe(
        tenantA,
      );
    });

    it('preserves idempotency under two concurrent creations', async () => {
      mockTemplateProvider();
      const service = new CampaignService(prisma as never, scopeA());
      const key = randomUUID();
      const input = csvInput(lineA, '525555555555');
      const results = await Promise.allSettled([
        service.create(input, userA, key),
        service.create(input, userA, key),
      ]);
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
      const ids = new Set(
        results.map((r) => (r.status === 'fulfilled' ? r.value.id : 'rejected')),
      );
      expect(ids.size).toBe(1);
      expect(
        await prisma.campaign.count({ where: { createdBy: userA, idempotencyKey: key } }),
      ).toBe(1);
    });

    it('preserves integrity under a concurrent attachment claim', async () => {
      mockTemplateProvider(true);
      const attachmentC = await prisma.campaignAttachment.create({
        data: {
          tenantId: tenantA,
          createdBy: userDual,
          lineId: lineA,
          templateId: '1001',
          fileId: `file-${randomUUID()}`,
          folderId: 'campanas/test',
          filename: 'concurrente.png',
          mimeType: 'image/png',
          mediaType: 'IMAGE',
          url: `https://storage.example.invalid/${randomUUID()}.png`,
          viewUrl: `https://storage.example.invalid/${randomUUID()}.png`,
        },
      });
      const service = new CampaignService(prisma as never, scopeA());
      const mediaInput = () =>
        createCampaignSchema.parse({
          name: 'Media concurrente',
          purpose: 'Info',
          lineId: lineA,
          templateId: '1001',
          consentConfirmed: true,
          mappings: {},
          attachmentId: attachmentC.id,
          audience: { source: 'csv', phoneColumn: 'tel', rows: [{ tel: '525566666666' }] },
        });
      const results = await Promise.allSettled([
        service.create(mediaInput(), userDual, randomUUID()),
        service.create(mediaInput(), userDual, randomUUID()),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(
        await prisma.campaignAttachment.count({
          where: { id: attachmentC.id, campaignId: { not: null } },
        }),
      ).toBe(1);
    });

    it('rolls back the whole audience when a recipient is invalid', async () => {
      const id = randomUUID();
      const key = randomUUID();
      await expect(
        new CampaignRepository(prisma as never, scopeA()).createWithAudience({
          campaign: {
            id,
            name: 'Rollback',
            purpose: 'Info',
            lineId: lineA,
            phoneNumberId: '4000000001',
            templateId: '1001',
            templateSnapshot: template('1001') as never,
            mappings: {},
            source: 'citizen',
            total: 1,
            createdBy: userA,
            idempotencyKey: key,
            requestHash: 'hash',
            consentConfirmedAt: new Date(),
          },
          recipients: [{ phone: '525577777777', citizenId: citizenB, variables: {} }],
        }),
      ).rejects.toThrow();
      expect(await prisma.campaign.findUnique({ where: { id } })).toBeNull();
      expect(await prisma.campaignRecipient.count({ where: { campaignId: id } })).toBe(0);
    });
  });

  describe('containment', () => {
    it('keeps the legacy service historical-only', async () => {
      const service = new CampaignService(
        prisma as never,
        historicalPlatformCampaignScope('campaign-scoped.legacy'),
      );
      const page = await service.list(1);
      expect(page.rows.map((r) => r.id)).toContain(campaignHist);
      expect(page.rows.map((r) => r.id)).not.toContain(campaignA);
      await expect(service.detail(campaignA, 1)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('never calls the provider while creating a private campaign', async () => {
      mockTemplateProvider();
      const fetchMock = jest.spyOn(global, 'fetch');
      await new CampaignService(prisma as never, scopeA()).create(
        csvInput(lineA, '525588888888'),
        userA,
        randomUUID(),
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refuses private campaign media before touching storage', async () => {
      const { CampaignMediaService } = await import(
        '../../services/campaigns/campaign-media.service'
      );
      const storage = { uploadStream: jest.fn(), delete: jest.fn() };
      const service = new CampaignMediaService(
        prisma as never,
        historicalPlatformCampaignScope('campaign-media.legacy', 'write'),
        storage as never,
        'fake-public-bucket',
      );
      await expect(
        service.upload(
          { name: 'Media', lineId: lineA, templateId: '1001' },
          userA,
          {
            filename: 'aviso.png',
            mimeType: 'image/png',
            buffer: Buffer.from('89504e470d0a1a0a', 'hex'),
          },
        ),
      ).rejects.toBeInstanceOf(AppError);
      expect(storage.uploadStream).not.toHaveBeenCalled();
    });
  });
});
