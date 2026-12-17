import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createCampaignsRouter } from '../../routes/campaigns.routes';
import { createTenantCampaignsRouter } from '../../routes/tenant-campaigns.routes';
import { ensureTenantOwnerAccess } from '../../repositories/tenant-membership.repository';
import type { PrivateMediaStorage } from '../../services/media/private-tenant-media.store';
import type { PrismaService } from '../../services/prisma.service';
import { TENANT_CAPABILITY } from '../../services/tenants/tenant-capability.catalog';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import type { TenantOutboundMessagingGate } from '../../services/tenants/tenant-messaging-availability';
import { AppError } from '../../utils/app-error';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.6E — tenant campaign HTTP authorization and isolation matrix.
 *
 * Real PostgreSQL, real Express middleware chain (JWT → TenantContext →
 * campaigns capability → campaign RBAC → controller → CampaignService →
 * scoped repositories), fake WhatsApp provider at the network boundary and
 * fake private storage. Private campaign creation must never dispatch.
 */
const admin = new PrismaClient();
const database = `nexo_campaign_http_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/campaigns';
const LEGACY = '/api/v1/campaigns';
const READ = 'tenant.campaigns.read';
const MANAGE = 'tenant.campaigns.manage';
const EXECUTE = 'tenant.campaigns.execute';

let db: PrismaClient;
let app: Application;
let capabilities: TenantCapabilityService;
let fetchMock: {
  mock: { calls: unknown[][] };
  mockClear(): void;
  mockRestore(): void;
};
let persistFailure = false;
/** Mutable test gate: production reads the real server configuration. */
let outboundEnabled = true;
const outboundGate = {
  isEnabled: () => outboundEnabled,
  assertEnabled: () => {
    if (!outboundEnabled) {
      throw new AppError(
        'Tenant messaging send is not enabled',
        403,
        'TENANT_MESSAGING_SEND_NOT_ENABLED',
      );
    }
  },
} as unknown as TenantOutboundMessagingGate;

interface Actor {
  id: string;
  token: string;
}
const actors: Record<string, Actor> = {};
const tenants: Record<string, string> = {};
const lines: Record<string, string> = {};
const wabas: Record<string, string> = {};
const templates: Array<{ waba: string; id: string; name: string; components: unknown[] }> = [];

const storagePut = jest.fn(async ({ key }: { key: string }) => ({
  storageKey: key,
  fileSizeBytes: 4n,
  checksumSha256: 'sha',
}));
const storageGetSignedUrl = jest.fn(async (objectName: string) => ({
  url: `https://signed.example.test/${encodeURIComponent(objectName)}`,
  expiresAt: new Date(Date.now() + 900_000).toISOString(),
}));
const storageDelete = jest.fn(async () => undefined);

const storage: PrivateMediaStorage = {
  put: storagePut,
  getSignedUrl: storageGetSignedUrl,
  delete: storageDelete,
};

function tokenFor(
  user: { id: string; email: string; fullName: string | null },
  roles: Parameters<typeof signAccessToken>[0]['roles'] = [],
) {
  return `Bearer ${signAccessToken({
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    roles,
  })}`;
}

async function makeUser(
  key: string,
  roles: Parameters<typeof signAccessToken>[0]['roles'] = [],
): Promise<Actor> {
  const user = await db.user.create({
    data: {
      email: `${key}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  const actor = { id: user.id, token: tokenFor(user, roles) };
  actors[key] = actor;
  return actor;
}

async function grant(
  tenantId: string,
  userId: string,
  slugs: string[],
  status: TenantMembershipStatus = TenantMembershipStatus.active,
): Promise<void> {
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId, status, joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: `role-${randomUUID().slice(0, 8)}`, slug: `role-${randomUUID()}` },
  });
  for (const slug of new Set(['tenant.workspace.read', ...slugs])) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
}

async function makeTenant(key: string, status: TenantStatus): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name: key,
      slug: `${key}-${randomUUID()}`,
      contactEmail: `${key}-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status,
    },
  });
  await db.tenantBranding.create({
    data: { tenantId: tenant.id, primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  });
  tenants[key] = tenant.id;
  return tenant.id;
}

async function makeLine(
  key: string,
  tenantId: string | null,
  waba: string,
  phone: string,
): Promise<string> {
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      channel: 'whatsapp',
      externalIdentifier: `ext-${key}-${randomUUID()}`,
      displayName: `Line ${key}`,
      whatsappBusinessAccountId: waba,
      whatsappPhoneNumberId: phone,
      whatsappAccessToken: `token-${key}`,
      whatsappAppSecret: `secret-${key}`,
      whatsappAppId: '123456789',
    },
  });
  lines[key] = line.id;
  return line.id;
}

async function setCampaigns(tenantId: string, enabled: boolean, actor: string): Promise<void> {
  await db.tenantCapability.create({
    data: {
      tenantId,
      capability: 'campaigns',
      enabled,
      ...(enabled ? { enabledAt: new Date(), enabledBy: actor } : {}),
    },
  });
}

async function setCapability(
  tenantId: string,
  capability: 'crm' | 'templates' | 'messaging_outbound',
  enabled: boolean,
  actor: string,
): Promise<void> {
  await db.tenantCapability.create({
    data: {
      tenantId,
      capability,
      enabled,
      ...(enabled ? { enabledAt: new Date(), enabledBy: actor } : {}),
    },
  });
}

async function makeCampaign(
  tenantId: string | null,
  lineId: string,
  phoneNumberId: string,
  templateId: string,
  createdBy: string,
  label: string,
  source = 'csv',
) {
  return db.campaign.create({
    data: {
      tenantId,
      name: `${label}-${randomUUID().slice(0, 6)}`,
      purpose: 'test',
      lineId,
      phoneNumberId,
      templateId,
      templateSnapshot: { id: templateId, name: 'promo', language: 'es', components: [] },
      mappings: {},
      source,
      total: 0,
      createdBy,
      idempotencyKey: randomUUID(),
      requestHash: randomUUID().replace(/-/g, ''),
      consentConfirmedAt: new Date(),
    },
  });
}

function get(path: string, actor: Actor | undefined, tenantId?: string) {
  const call = request(app).get(path);
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function post(
  path: string,
  actor: Actor | undefined,
  tenantId: string | undefined,
  body?: object,
  idempotencyKey?: string,
) {
  const call = request(app).post(path).send(body ?? {});
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  if (idempotencyKey) call.set('Idempotency-Key', idempotencyKey);
  return call;
}

let templateAId: string;
let mediaTemplateAId: string;
let templateBId: string;
let campaignAId: string;
let campaignBId: string;
let historicalCampaignId: string;
let execCampaignId: string;
let execCampaign2Id: string;
let execCampaign3Id: string;
let csvExecCampaignId: string;
let citizenAId: string;
let citizenBId: string;
let attachmentBId: string;

function csvCampaign(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Campaña privada',
    purpose: 'Matriz HTTP',
    lineId: lines.A,
    templateId: templateAId,
    consentConfirmed: true,
    mappings: { 'body.1': { mode: 'static', value: 'Hola' } },
    audience: {
      source: 'csv',
      phoneColumn: 'phone',
      rows: [{ phone: '+5215512345678' }],
    },
    ...overrides,
  };
}

beforeAll(async () => {
  process.env.GCS_PRIVATE_MEDIA_BUCKET = 'private-test-bucket';
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  capabilities = new TenantCapabilityService(db as unknown as PrismaService, {
    // Isolated test configuration: the global kill switch is exercised
    // explicitly through the injected outbound gate, never through env here.
    messaging_outbound: () => true,
  });
  const contexts = new TenantContextService(
    db as unknown as PrismaService,
    { publicUrl: (key: string) => `https://assets.example.test/${key}` },
    capabilities,
  );

  app = createTestApp((_app, router) => {
    router.use(
      '/api/v1/tenant/campaigns',
      createTenantCampaignsRouter({
        contexts,
        prisma: db as unknown as PrismaService,
        capabilities,
        mediaStorage: storage,
        persistAttachment: async (data) => {
          if (persistFailure) throw new Error('injected persistence failure');
          return db.campaignAttachment.create({
            data,
            select: { id: true, filename: true, mediaType: true },
          });
        },
        outboundGate,
      }),
    );
    router.use('/api/v1/campaigns', createCampaignsRouter(db as unknown as PrismaService));
  });

  await makeTenant('A', TenantStatus.active);
  await makeTenant('B', TenantStatus.active);
  await makeTenant('C', TenantStatus.suspended);
  await makeTenant('D', TenantStatus.active);
  await makeTenant('E', TenantStatus.active);

  await makeUser('ownerA');
  await db.$transaction((tx) => ensureTenantOwnerAccess(tx, tenants.A, actors.ownerA.id));
  await setCampaigns(tenants.A, true, actors.ownerA.id);
  await setCampaigns(tenants.B, true, actors.ownerA.id);
  await setCampaigns(tenants.C, true, actors.ownerA.id);
  await setCampaigns(tenants.E, false, actors.ownerA.id);
  await setCapability(tenants.A, 'messaging_outbound', true, actors.ownerA.id);

  await makeUser('readerA');
  await grant(tenants.A, actors.readerA.id, [READ]);
  await makeUser('managerA');
  await grant(tenants.A, actors.managerA.id, [MANAGE]);
  await makeUser('managerA2');
  await grant(tenants.A, actors.managerA2.id, [MANAGE]);
  await makeUser('executorA');
  await grant(tenants.A, actors.executorA.id, [EXECUTE]);
  await makeUser('senderA');
  await grant(tenants.A, actors.senderA.id, [EXECUTE, 'tenant.messaging.send']);
  await makeUser('senderB');
  await grant(tenants.B, actors.senderB.id, [EXECUTE, 'tenant.messaging.send']);
  await makeUser('senderE');
  await grant(tenants.E, actors.senderE.id, [EXECUTE, 'tenant.messaging.send']);
  await makeUser('suspendedSender');
  await grant(
    tenants.A,
    actors.suspendedSender.id,
    [EXECUTE, 'tenant.messaging.send'],
    TenantMembershipStatus.suspended,
  );
  await makeUser('crmReaderA');
  await grant(tenants.A, actors.crmReaderA.id, [MANAGE, 'tenant.crm.read']);
  await makeUser('dual');
  await grant(tenants.A, actors.dual.id, [READ, MANAGE]);
  await grant(tenants.B, actors.dual.id, [READ]);
  await makeUser('readerB');
  await grant(tenants.B, actors.readerB.id, [READ]);
  await makeUser('outsider');
  await makeUser('suspendedA');
  await grant(tenants.A, actors.suspendedA.id, [READ, MANAGE], TenantMembershipStatus.suspended);
  await makeUser('readerC');
  await grant(tenants.C, actors.readerC.id, [READ, MANAGE]);
  await makeUser('readerD');
  await grant(tenants.D, actors.readerD.id, [READ, MANAGE]);
  await makeUser('readerE');
  await grant(tenants.E, actors.readerE.id, [READ, MANAGE]);
  await makeUser('workspaceOnlyA');
  await grant(tenants.A, actors.workspaceOnlyA.id, []);
  await makeUser('platformAdmin', ['SUPER_ADMIN']);
  await makeUser('legacyAdmin', ['OPERADOR_CHAT']);

  const suffix = randomUUID().replace(/\D/g, '').slice(0, 8);
  wabas.A = `70${suffix}1`;
  wabas.B = `70${suffix}2`;
  await makeLine('A', tenants.A, wabas.A, `71${suffix}1`);
  await makeLine('B', tenants.B, wabas.B, `71${suffix}2`);
  await makeLine('H', null, `70${suffix}3`, `71${suffix}3`);

  templateAId = `8001${suffix}`;
  mediaTemplateAId = `8002${suffix}`;
  templateBId = `8003${suffix}`;
  templates.push(
    {
      waba: wabas.A,
      id: templateAId,
      name: 'promo_a',
      components: [{ type: 'BODY', text: 'Hola {{1}}' }],
    },
    {
      waba: wabas.A,
      id: mediaTemplateAId,
      name: 'media_a',
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Adjunto' },
      ],
    },
    {
      waba: wabas.B,
      id: templateBId,
      name: 'promo_b',
      components: [{ type: 'BODY', text: 'Hola {{1}}' }],
    },
  );
  for (const template of templates) {
    const owner =
      template.waba === wabas.A ? tenants.A : tenants.B;
    await db.managedTemplate.create({
      data: { templateId: template.id, tenantId: owner, wabaId: template.waba },
    });
  }

  fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url);
    const [, , waba, resource] = url.pathname.split('/');
    if (resource !== 'message_templates') {
      throw new Error(`unexpected provider call: ${url.pathname}`);
    }
    const data = templates
      .filter((template) => template.waba === waba)
      .map((template) => ({
        id: template.id,
        name: template.name,
        language: 'es',
        category: 'MARKETING',
        status: 'APPROVED',
        parameter_format: 'POSITIONAL',
        components: template.components,
      }));
    return new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  const campaignA = await makeCampaign(
    tenants.A,
    lines.A,
    `71${suffix}1`,
    templateAId,
    actors.managerA.id,
    'A',
  );
  campaignAId = campaignA.id;
  const campaignB = await makeCampaign(
    tenants.B,
    lines.B,
    `71${suffix}2`,
    templateBId,
    actors.readerB.id,
    'B',
  );
  campaignBId = campaignB.id;
  const historical = await makeCampaign(
    null,
    lines.H,
    `71${suffix}3`,
    '8999',
    actors.legacyAdmin.id,
    'H',
  );
  historicalCampaignId = historical.id;

  const citizenA = await db.citizen.create({
    data: { tenantId: tenants.A, name: 'Citizen A', phone: `+52155${suffix}1`, consentGiven: true },
  });
  citizenAId = citizenA.id;
  const citizenB = await db.citizen.create({
    data: { tenantId: tenants.B, name: 'Citizen B', phone: `+52155${suffix}2`, consentGiven: true },
  });
  citizenBId = citizenB.id;

  // Execution fixtures: a citizen audience is the only executable source
  // (CSV has no individual consent evidence).
  const snapshot = {
    id: templateAId,
    name: 'promo_a',
    language: 'es',
    status: 'APPROVED',
    components: [{ type: 'BODY', text: 'Hola {{1}}' }],
  };
  const execCampaign = await makeCampaign(
    tenants.A,
    lines.A,
    `71${suffix}1`,
    templateAId,
    actors.senderA.id,
    'EXEC',
    'citizen',
  );
  execCampaignId = execCampaign.id;
  await db.campaign.update({
    where: { id: execCampaignId },
    data: { templateSnapshot: snapshot, total: 1 },
  });
  await db.campaignRecipient.create({
    data: {
      campaignId: execCampaignId,
      citizenId: citizenAId,
      phone: citizenA.phone!,
      variables: { 'body.1': 'Hola' },
      status: 'pending',
      dispatchState: 'queued',
    },
  });
  const execCampaign2 = await makeCampaign(
    tenants.A,
    lines.A,
    `71${suffix}1`,
    templateAId,
    actors.senderA.id,
    'EXEC2',
    'citizen',
  );
  execCampaign2Id = execCampaign2.id;
  await db.campaign.update({
    where: { id: execCampaign2Id },
    data: { templateSnapshot: snapshot, total: 1 },
  });
  await db.campaignRecipient.create({
    data: {
      campaignId: execCampaign2Id,
      citizenId: citizenAId,
      phone: citizenA.phone!,
      variables: { 'body.1': 'Hola' },
      status: 'pending',
      dispatchState: 'queued',
    },
  });
  const csvExecCampaign = await makeCampaign(
    tenants.A,
    lines.A,
    `71${suffix}1`,
    templateAId,
    actors.senderA.id,
    'CSVEXEC',
  );
  csvExecCampaignId = csvExecCampaign.id;
  await db.campaign.update({
    where: { id: csvExecCampaignId },
    data: { templateSnapshot: snapshot, total: 1 },
  });
  await db.campaignRecipient.create({
    data: {
      campaignId: csvExecCampaignId,
      phone: `+52155${suffix}9`,
      variables: { 'body.1': 'Hola' },
      status: 'pending',
      dispatchState: 'queued',
    },
  });

  const execCampaign3 = await makeCampaign(
    tenants.A,
    lines.A,
    `71${suffix}1`,
    templateAId,
    actors.senderA.id,
    'EXEC3',
    'citizen',
  );
  execCampaign3Id = execCampaign3.id;
  await db.campaign.update({
    where: { id: execCampaign3Id },
    data: { templateSnapshot: snapshot, total: 1 },
  });
  await db.campaignRecipient.create({
    data: {
      campaignId: execCampaign3Id,
      citizenId: citizenAId,
      phone: citizenA.phone!,
      variables: { 'body.1': 'Hola' },
      status: 'pending',
      dispatchState: 'queued',
    },
  });

  const attachmentB = await db.campaignAttachment.create({
    data: {
      tenantId: tenants.B,
      createdBy: actors.readerB.id,
      lineId: lines.B,
      templateId: templateBId,
      fileId: `tenants/${tenants.B}/campaigns/${randomUUID()}/b.png`,
      folderId: `tenants/${tenants.B}/campaigns/${randomUUID()}`,
      filename: 'b.png',
      mimeType: 'image/png',
      mediaType: 'IMAGE',
      url: 'private://b',
      viewUrl: 'private://b',
    },
  });
  attachmentBId = attachmentB.id;

  const legacyPermission = await db.permission.upsert({
    where: { slug: 'campanas_whatsapp.view' },
    update: {},
    create: {
      name: 'View campaigns',
      slug: 'campanas_whatsapp.view',
      module: 'campanas_whatsapp',
      isActive: true,
      isSystem: true,
    },
  });
  const legacyRole = await db.role.create({
    data: { name: `legacy-${randomUUID().slice(0, 8)}`, slug: `legacy-${randomUUID()}` },
  });
  await db.rolePermission.create({
    data: { roleId: legacyRole.id, permissionId: legacyPermission.id },
  });
  await db.userRole.create({
    data: { userId: actors.legacyAdmin.id, roleId: legacyRole.id },
  });
});

afterAll(async () => {
  fetchMock?.mockRestore();
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

beforeEach(() => {
  fetchMock?.mockClear();
  storagePut.mockClear();
  storageDelete.mockClear();
  persistFailure = false;
});

describe('campaign HTTP authorization chain', () => {
  it('rejects a missing JWT', async () => {
    await request(app).get(BASE).expect(401);
  });

  it('rejects a missing or invalid tenant context', async () => {
    await get(BASE, actors.readerA).expect(400);
    await get(BASE, actors.readerA, 'not-a-uuid').expect(400);
  });

  it('rejects a user without membership and a suspended membership', async () => {
    await get(BASE, actors.outsider, tenants.A).expect(403);
    await get(BASE, actors.suspendedA, tenants.A).expect(403);
  });

  it('rejects a suspended tenant even with a membership', async () => {
    await get(BASE, actors.readerC, tenants.C).expect(403);
  });

  it('rejects an absent or disabled capability', async () => {
    await get(BASE, actors.readerD, tenants.D).expect(403);
    await get(BASE, actors.readerE, tenants.E).expect(403);
  });

  it('does not grant access to a member without explicit permissions', async () => {
    await get(BASE, actors.workspaceOnlyA, tenants.A).expect(403);
  });

  it('does not grant a platform administrator access without membership', async () => {
    await get(BASE, actors.platformAdmin, tenants.A).expect(403);
  });

  it('allows read to list and denies creation', async () => {
    await get(BASE, actors.readerA, tenants.A).expect(200);
    await post(BASE, actors.readerA, tenants.A, csvCampaign(), randomUUID()).expect(403);
  });

  it('does not let manage or execute alone enable a launch', async () => {
    // The execution route exists in 2.6F, but it stays closed: manage is not
    // execute, and execute without tenant.messaging.send is denied too.
    await post(`${BASE}/${campaignAId}/execute`, actors.managerA, tenants.A).expect(403);
    await post(
      `${BASE}/${campaignAId}/execute`,
      actors.executorA,
      tenants.A,
      undefined,
      randomUUID(),
    ).expect(403);
    await post(BASE, actors.executorA, tenants.A, csvCampaign(), randomUUID()).expect(403);
    await get(BASE, actors.executorA, tenants.A).expect(403);
  });
});

describe('campaign HTTP execution matrix (2.6G.0)', () => {
  let execIdempotencyKey: string;

  it('returns 202 with a durable execution, never provider acceptance', async () => {
    fetchMock.mockClear();
    execIdempotencyKey = randomUUID();
    const response = await post(
      `${BASE}/${execCampaignId}/execute`,
      actors.senderA,
      tenants.A,
      undefined,
      execIdempotencyKey,
    ).expect(202);
    expect(response.body).toMatchObject({
      campaignId: execCampaignId,
      status: 'prepared',
      authorization: 'created',
      preparedRecipients: 1,
    });
    const execution = await db.campaignExecution.findFirstOrThrow({
      where: { campaignId: execCampaignId, tenantId: tenants.A },
    });
    expect(execution.status).toBe('prepared');
    const recipient = await db.campaignRecipient.findFirstOrThrow({
      where: { campaignId: execCampaignId },
    });
    // 202 is authorization/preparation: the provider has not accepted anything.
    expect(recipient.dispatchState).toBe('queued');
    expect(recipient.acceptedAt).toBeNull();
    expect(recipient.status).toBe('pending');
    const intents = await db.outboxEvent.findMany({
      where: { campaignRecipientId: recipient.id },
    });
    expect(intents).toHaveLength(1);
    expect(intents[0].status).toBe('pending');
    expect(intents[0].wamid).toBeNull();
    // The preparation request performed no provider send.
    expect(fetchMock.mock.calls).toHaveLength(0);
  });

  it('replays the same key without duplicating execution or intents', async () => {
    const replay = await post(
      `${BASE}/${execCampaignId}/execute`,
      actors.senderA,
      tenants.A,
      undefined,
      execIdempotencyKey,
    ).expect(202);
    expect(replay.body.authorization).toBe('replayed');
    expect(
      await db.campaignExecution.count({
        where: { campaignId: execCampaignId, tenantId: tenants.A },
      }),
    ).toBe(1);
    expect(
      await db.outboxEvent.count({
        where: { campaignRecipient: { is: { campaignId: execCampaignId } } },
      }),
    ).toBe(1);
  });

  it('rejects a key already used for another campaign', async () => {
    const response = await post(
      `${BASE}/${execCampaign2Id}/execute`,
      actors.senderA,
      tenants.A,
      undefined,
      execIdempotencyKey,
    ).expect(409);
    expect(response.body.error.code ?? response.body.code).toBe('CONFLICT');
  });

  it('keeps one intent per recipient under two concurrent requests', async () => {
    const [first, second] = await Promise.all([
      post(`${BASE}/${execCampaign3Id}/execute`, actors.senderA, tenants.A, undefined, randomUUID()),
      post(`${BASE}/${execCampaign3Id}/execute`, actors.senderA, tenants.A, undefined, randomUUID()),
    ]);
    expect([202, 503]).toContain(first.status);
    expect([202, 503]).toContain(second.status);
    expect(
      await db.campaignExecution.count({
        where: { campaignId: execCampaign3Id, tenantId: tenants.A },
      }),
    ).toBe(1);
    expect(
      await db.outboxEvent.count({
        where: { campaignRecipient: { is: { campaignId: execCampaign3Id } } },
      }),
    ).toBe(1);
    // A retry after the race completes the preparation deterministically.
    const retry = await post(
      `${BASE}/${execCampaign3Id}/execute`,
      actors.senderA,
      tenants.A,
      undefined,
      randomUUID(),
    ).expect(202);
    expect(retry.body.status).toBe('prepared');
  });

  it('blocks execution when the global gate is disabled', async () => {
    outboundEnabled = false;
    try {
      await post(`${BASE}/${execCampaign2Id}/execute`, actors.senderA, tenants.A, undefined, randomUUID()).expect(403);
    } finally {
      outboundEnabled = true;
    }
  });

  it('blocks execution without messaging_outbound capability', async () => {
    await post(`${BASE}/${campaignBId}/execute`, actors.senderB, tenants.B, undefined, randomUUID()).expect(403);
  });

  it('blocks execution when campaigns capability is disabled', async () => {
    await post(`${BASE}/${execCampaignId}/execute`, actors.senderE, tenants.E, undefined, randomUUID()).expect(403);
  });

  it('blocks a suspended membership even with execute and send permissions', async () => {
    await post(`${BASE}/${execCampaignId}/execute`, actors.suspendedSender, tenants.A, undefined, randomUUID()).expect(403);
  });

  it('returns an opaque 404 for a foreign campaign UUID', async () => {
    const response = await post(
      `${BASE}/${campaignBId}/execute`,
      actors.senderA,
      tenants.A,
      undefined,
      randomUUID(),
    ).expect(404);
    expect(response.body.error.code ?? response.body.code).toBe('CAMPAIGN_NOT_FOUND');
  });

  it('blocks CSV execution without individual consent evidence', async () => {
    const response = await post(
      `${BASE}/${csvExecCampaignId}/execute`,
      actors.senderA,
      tenants.A,
      undefined,
      randomUUID(),
    ).expect(409);
    expect(response.body.error.code ?? response.body.code).toBe(
      'CAMPAIGN_NO_ELIGIBLE_RECIPIENTS',
    );
    const execution = await db.campaignExecution.findFirstOrThrow({
      where: { campaignId: csvExecCampaignId, tenantId: tenants.A },
    });
    expect(execution.status).toBe('revoked');
    expect(execution.revokeReason).toBe('NO_ELIGIBLE_RECIPIENTS');
    expect(
      await db.outboxEvent.count({
        where: { campaignRecipient: { is: { campaignId: csvExecCampaignId } } },
      }),
    ).toBe(0);
  });
});

describe('campaign results HTTP (2.6G.3)', () => {
  it('returns contextualized metrics with documented denominators', async () => {
    const response = await get(`${BASE}/${execCampaignId}/results`, actors.readerA, tenants.A).expect(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body).toMatchObject({
      campaignId: execCampaignId,
      tenantId: tenants.A,
      audience: { total: 1, authorized: 1 },
      buckets: { queued: 1 },
      evidence: { accepted: 0, delivered: 0, read: 0, failed: 0 },
    });
    // No delivery evidence yet: rates with a zero denominator are null, never 0%.
    expect(response.body.rates.delivery).toBeNull();
    expect(response.body.denominators.delivery).toBe(0);
    expect(response.body.processing.state).toBe('dispatching');
    expect(response.body.processing.complete).toBe(false);
    expect(JSON.stringify(response.body)).not.toContain('+52155');
  });

  it('does not expose results of another tenant or to a foreign UUID', async () => {
    await get(`${BASE}/${campaignBId}/results`, actors.readerA, tenants.A).expect(404);
    await get(`${BASE}/${execCampaignId}/results`, actors.readerB, tenants.B).expect(404);
    await get(`${BASE}/${randomUUID()}/results`, actors.readerA, tenants.A).expect(404);
  });

  it('requires the campaign read permission', async () => {
    await get(`${BASE}/${execCampaignId}/results`, actors.executorA, tenants.A).expect(403);
    await get(`${BASE}/${execCampaignId}/results`, actors.workspaceOnlyA, tenants.A).expect(403);
  });
});

describe('campaign HTTP tenant isolation', () => {


  it('lists only the campaigns of the selected tenant', async () => {
    const a = await get(BASE, actors.readerA, tenants.A).expect(200);
    expect(a.body.rows.map((row: { id: string }) => row.id)).toContain(campaignAId);
    expect(a.body.rows.map((row: { id: string }) => row.id)).not.toContain(campaignBId);
    expect(a.body.rows.map((row: { id: string }) => row.id)).not.toContain(historicalCampaignId);
    expect(a.body.total).toBeGreaterThanOrEqual(1);

    const b = await get(BASE, actors.readerB, tenants.B).expect(200);
    expect(b.body.rows.map((row: { id: string }) => row.id)).toContain(campaignBId);
    expect(b.body.rows.map((row: { id: string }) => row.id)).not.toContain(campaignAId);
  });

  it('makes a dual user respect the selected context', async () => {
    const a = await get(BASE, actors.dual, tenants.A).expect(200);
    expect(a.body.rows.map((row: { id: string }) => row.id)).toContain(campaignAId);
    expect(a.body.rows.map((row: { id: string }) => row.id)).not.toContain(campaignBId);
    const b = await get(BASE, actors.dual, tenants.B).expect(200);
    expect(b.body.rows.map((row: { id: string }) => row.id)).toContain(campaignBId);
    expect(b.body.rows.map((row: { id: string }) => row.id)).not.toContain(campaignAId);
  });

  it('returns an opaque 404 for a foreign campaign UUID', async () => {
    const response = await get(`${BASE}/${campaignBId}`, actors.readerA, tenants.A).expect(404);
    expect(response.body.error.code ?? response.body.code).toBe('CAMPAIGN_NOT_FOUND');
    await get(`${BASE}/${historicalCampaignId}`, actors.readerA, tenants.A).expect(404);
    await get(`${BASE}/${randomUUID()}`, actors.readerA, tenants.A).expect(404);
  });

  it('does not widen scope through query filters', async () => {
    const plain = await get(BASE, actors.readerA, tenants.A).expect(200);
    const manipulated = await get(
      `${BASE}?tenantId=${tenants.B}&page=1&status=sent`,
      actors.readerA,
      tenants.A,
    ).expect(200);
    expect(manipulated.body.rows.map((row: { id: string }) => row.id)).toEqual(
      plain.body.rows.map((row: { id: string }) => row.id),
    );
  });

  it('keeps the legacy campaign surface historical', async () => {
    const legacy = await get(LEGACY, actors.legacyAdmin).expect(200);
    const ids = legacy.body.rows.map((row: { id: string }) => row.id);
    expect(ids).toContain(historicalCampaignId);
    expect(ids).not.toContain(campaignAId);
    expect(ids).not.toContain(campaignBId);
    await get(`${LEGACY}/${campaignAId}`, actors.legacyAdmin).expect(404);
  });
});

describe('private campaign creation', () => {
  it('creates a private campaign without any execution effect', async () => {
    fetchMock.mockClear();
    const outboxBefore = await db.outboxEvent.count({ where: { tenantId: tenants.A } });
    const response = await post(
      BASE,
      actors.managerA,
      tenants.A,
      csvCampaign(),
      randomUUID(),
    ).expect(202);
    const row = await db.campaign.findUniqueOrThrow({ where: { id: response.body.id } });
    expect(row.tenantId).toBe(tenants.A);
    expect(row.status).toBe('queued');
    const recipients = await db.campaignRecipient.findMany({ where: { campaignId: row.id } });
    expect(recipients).toHaveLength(1);
    expect(recipients.every((recipient) => recipient.messageId === null)).toBe(true);
    expect(await db.outboxEvent.count({ where: { tenantId: tenants.A } })).toBe(outboxBefore);
    // The provider only answered the template catalogue read, never a send.
    expect(
      fetchMock.mock.calls.every(([input]) =>
        String(input).includes('/message_templates'),
      ),
    ).toBe(true);
  });

  it('rejects a foreign line, template, attachment and citizen', async () => {
    await post(
      BASE,
      actors.managerA,
      tenants.A,
      csvCampaign({ lineId: lines.B }),
      randomUUID(),
    ).expect(404);
    await post(
      BASE,
      actors.managerA,
      tenants.A,
      csvCampaign({ templateId: templateBId }),
      randomUUID(),
    ).expect(404);
    await post(
      BASE,
      actors.managerA,
      tenants.A,
      csvCampaign({ attachmentId: attachmentBId }),
      randomUUID(),
    ).expect(400);
    await setCapability(tenants.A, 'crm', true, actors.ownerA.id);
    await post(
      BASE,
      actors.crmReaderA,
      tenants.A,
      csvCampaign({
        audience: { source: 'citizen', citizenIds: [citizenBId] },
        mappings: { 'body.1': { mode: 'static', value: 'Hola' } },
      }),
      randomUUID(),
    ).expect(400);
  });

  it('requires CRM capability and permission to select Citizen', async () => {
    await db.tenantCapability.deleteMany({ where: { tenantId: tenants.A, capability: 'crm' } });
    const citizenBody = csvCampaign({
      audience: { source: 'citizen', citizenIds: [citizenAId] },
      mappings: { 'body.1': { mode: 'static', value: 'Hola' } },
    });
    await post(BASE, actors.managerA, tenants.A, citizenBody, randomUUID()).expect(403);

    await setCapability(tenants.A, 'crm', true, actors.ownerA.id);
    await post(BASE, actors.managerA, tenants.A, citizenBody, randomUUID()).expect(403);

    await post(BASE, actors.crmReaderA, tenants.A, citizenBody, randomUUID()).expect(202);
  });

  it('rejects mass assignment of ownership fields', async () => {
    await post(
      BASE,
      actors.managerA,
      tenants.A,
      csvCampaign({ tenantId: tenants.B, createdBy: actors.readerB.id }),
      randomUUID(),
    ).expect(400);
  });

  it('is idempotent per tenant and rejects a different request hash', async () => {
    const key = randomUUID();
    const first = await post(BASE, actors.managerA, tenants.A, csvCampaign(), key).expect(202);
    const replay = await post(BASE, actors.managerA, tenants.A, csvCampaign(), key).expect(202);
    expect(replay.body.id).toBe(first.body.id);
    await post(
      BASE,
      actors.managerA,
      tenants.A,
      csvCampaign({ name: 'Otro nombre' }),
      key,
    ).expect(409);
  });

  it('does not duplicate a campaign under concurrent creation', async () => {
    const key = randomUUID();
    const results = await Promise.all([
      post(BASE, actors.managerA, tenants.A, csvCampaign(), key),
      post(BASE, actors.managerA, tenants.A, csvCampaign(), key),
    ]);
    const successes = results.filter((result) => result.status === 202);
    expect(successes.length).toBeGreaterThanOrEqual(1);
    const ids = new Set(successes.map((result) => result.body.id));
    expect(ids.size).toBe(1);
    const total = await db.campaign.count({
      where: { tenantId: tenants.A, idempotencyKey: key },
    });
    expect(total).toBe(1);
  });
});

describe('private campaign media', () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex');

  it('uploads to the private tenant namespace without calling Meta', async () => {
    fetchMock.mockClear();
    const response = await request(app)
      .post(`${BASE}/media`)
      .set('Authorization', actors.managerA.token)
      .set('X-Tenant-ID', tenants.A)
      .field('lineId', lines.A)
      .field('templateId', mediaTemplateAId)
      .attach('file', png, { filename: 'campaign.png', contentType: 'image/png' })
      .expect(201);
    const row = await db.campaignAttachment.findUniqueOrThrow({
      where: { id: response.body.id },
    });
    expect(row.tenantId).toBe(tenants.A);
    expect(row.createdBy).toBe(actors.managerA.id);
    expect(row.fileId).toMatch(
      new RegExp(`^tenants/${tenants.A}/campaigns/${row.id}/campaign\\.png$`),
    );
    expect(row.url).toBe(`private://${row.fileId}`);
    expect(storagePut).toHaveBeenCalledTimes(1);
    expect(
      fetchMock.mock.calls.every(([input]) => String(input).includes('/message_templates')),
    ).toBe(true);
  });

  it('rejects a foreign line before touching storage', async () => {
    await request(app)
      .post(`${BASE}/media`)
      .set('Authorization', actors.managerA.token)
      .set('X-Tenant-ID', tenants.A)
      .field('lineId', lines.B)
      .field('templateId', templateBId)
      .attach('file', png, { filename: 'campaign.png', contentType: 'image/png' })
      .expect(404);
    expect(storagePut).not.toHaveBeenCalled();
  });

  it('signs only owned attachments', async () => {
    const own = await db.campaignAttachment.create({
      data: {
        tenantId: tenants.A,
        createdBy: actors.managerA.id,
        lineId: lines.A,
        templateId: mediaTemplateAId,
        fileId: `tenants/${tenants.A}/campaigns/${randomUUID()}/own.png`,
        folderId: 'own',
        filename: 'own.png',
        mimeType: 'image/png',
        mediaType: 'IMAGE',
        url: 'private://own',
        viewUrl: 'private://own',
      },
    });
    const signed = await get(`${BASE}/media/${own.id}`, actors.readerA, tenants.A).expect(200);
    expect(signed.body.url).toContain('signed.example.test');
    await get(`${BASE}/media/${attachmentBId}`, actors.readerA, tenants.A).expect(404);
    const historical = await db.campaignAttachment.create({
      data: {
        createdBy: actors.managerA.id,
        lineId: lines.H,
        templateId: '8999',
        fileId: `tenants/${tenants.A}/campaigns/${randomUUID()}/hist.png`,
        folderId: 'hist',
        filename: 'hist.png',
        mimeType: 'image/png',
        mediaType: 'IMAGE',
        url: 'private://hist',
        viewUrl: 'private://hist',
      },
    });
    await get(`${BASE}/media/${historical.id}`, actors.readerA, tenants.A).expect(404);
  });

  it('compensates only the exact object when persistence fails', async () => {
    persistFailure = true;
    await request(app)
      .post(`${BASE}/media`)
      .set('Authorization', actors.managerA.token)
      .set('X-Tenant-ID', tenants.A)
      .field('lineId', lines.A)
      .field('templateId', mediaTemplateAId)
      .attach('file', png, { filename: 'campaign.png', contentType: 'image/png' })
      .expect(502);
    expect(storagePut).toHaveBeenCalledTimes(1);
    expect(storageDelete).toHaveBeenCalledTimes(1);
    const putKey = (storagePut.mock.calls[0][0] as { key: string })
      .key;
    expect(storageDelete).toHaveBeenCalledWith(putKey);
  });

  it('denies upload to read-only members and without the capability', async () => {
    await request(app)
      .post(`${BASE}/media`)
      .set('Authorization', actors.readerA.token)
      .set('X-Tenant-ID', tenants.A)
      .field('lineId', lines.A)
      .field('templateId', mediaTemplateAId)
      .attach('file', png, { filename: 'campaign.png', contentType: 'image/png' })
      .expect(403);
    await request(app)
      .post(`${BASE}/media`)
      .set('Authorization', actors.readerE.token)
      .set('X-Tenant-ID', tenants.E)
      .field('lineId', lines.A)
      .field('templateId', mediaTemplateAId)
      .attach('file', png, { filename: 'campaign.png', contentType: 'image/png' })
      .expect(403);
    expect(storagePut).not.toHaveBeenCalled();
  });
});
