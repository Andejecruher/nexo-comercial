import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTemplatesRouter } from '../../routes/templates.routes';
import { createTenantTemplatesRouter } from '../../routes/tenant-templates.routes';
import { ensureTenantOwnerAccess } from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../../services/prisma.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.6E — tenant template HTTP authorization and isolation matrix.
 *
 * Real PostgreSQL and Express, fake Meta provider at the network boundary.
 * Template administration is distinct from message sending and the private
 * status stream is explicitly blocked.
 */
const admin = new PrismaClient();
const database = `nexo_template_http_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/templates';
const LEGACY = '/api/v1/templates';
const READ = 'tenant.templates.read';
const MANAGE = 'tenant.templates.manage';

let db: PrismaClient;
let app: Application;
let fetchMock: {
  mock: { calls: unknown[][] };
  mockClear(): void;
  mockRestore(): void;
};

interface Actor {
  id: string;
  token: string;
}
const actors: Record<string, Actor> = {};
const tenants: Record<string, string> = {};
const lines: Record<string, string> = {};
const wabas: Record<string, string> = {};
const remote: Array<{ waba: string; id: string; name: string; language: string }> = [];
let templateAId: string;
let templateBId: string;
let remoteOnlyId: string;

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

async function setTemplates(tenantId: string, enabled: boolean, actor: string): Promise<void> {
  await db.tenantCapability.create({
    data: {
      tenantId,
      capability: 'templates',
      enabled,
      ...(enabled ? { enabledAt: new Date(), enabledBy: actor } : {}),
    },
  });
}

function get(path: string, actor: Actor | undefined, tenantId?: string) {
  const call = request(app).get(path);
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function post(path: string, actor: Actor, tenantId: string, body?: object) {
  return request(app)
    .post(path)
    .set('Authorization', actor.token)
    .set('X-Tenant-ID', tenantId)
    .send(body ?? {});
}

function templateInput(overrides: Record<string, unknown> = {}) {
  return {
    name: 'nueva_plantilla',
    language: 'es',
    category: 'MARKETING',
    parameterFormat: 'POSITIONAL',
    headerType: 'NONE',
    header: '',
    mediaHandle: '',
    body: 'Hola {{1}}',
    footer: '',
    examples: { '1': 'Juan' },
    buttons: [],
    ...overrides,
  };
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const capabilities = new TenantCapabilityService(db as unknown as PrismaService);
  const contexts = new TenantContextService(
    db as unknown as PrismaService,
    { publicUrl: (key: string) => `https://assets.example.test/${key}` },
    capabilities,
  );

  app = createTestApp((_app, router) => {
    router.use(
      '/api/v1/tenant/templates',
      createTenantTemplatesRouter({
        contexts,
        prisma: db as unknown as PrismaService,
        capabilities,
      }),
    );
    router.use('/api/v1/templates', createTemplatesRouter(db as unknown as PrismaService));
  });

  await makeTenant('A', TenantStatus.active);
  await makeTenant('B', TenantStatus.active);
  await makeTenant('C', TenantStatus.suspended);
  await makeTenant('D', TenantStatus.active);
  await makeTenant('E', TenantStatus.active);

  await makeUser('ownerA');
  await db.$transaction((tx) => ensureTenantOwnerAccess(tx, tenants.A, actors.ownerA.id));
  await setTemplates(tenants.A, true, actors.ownerA.id);
  await setTemplates(tenants.B, true, actors.ownerA.id);
  await setTemplates(tenants.C, true, actors.ownerA.id);
  await setTemplates(tenants.E, false, actors.ownerA.id);

  await makeUser('readerA');
  await grant(tenants.A, actors.readerA.id, [READ]);
  await makeUser('managerA');
  await grant(tenants.A, actors.managerA.id, [MANAGE]);
  await makeUser('dual');
  await grant(tenants.A, actors.dual.id, [READ]);
  await grant(tenants.B, actors.dual.id, [MANAGE]);
  await makeUser('readerB');
  await grant(tenants.B, actors.readerB.id, [READ]);
  await makeUser('outsider');
  await makeUser('suspendedA');
  await grant(tenants.A, actors.suspendedA.id, [READ], TenantMembershipStatus.suspended);
  await makeUser('readerC');
  await grant(tenants.C, actors.readerC.id, [READ]);
  await makeUser('readerD');
  await grant(tenants.D, actors.readerD.id, [READ]);
  await makeUser('readerE');
  await grant(tenants.E, actors.readerE.id, [READ]);
  await makeUser('workspaceOnlyA');
  await grant(tenants.A, actors.workspaceOnlyA.id, []);
  await makeUser('platformAdmin', ['SUPER_ADMIN']);
  await makeUser('legacyAdmin', ['OPERADOR_CHAT']);

  const suffix = randomUUID().replace(/\D/g, '').slice(0, 8);
  wabas.A = `60${suffix}1`;
  wabas.B = `60${suffix}2`;
  await makeLine('A1', tenants.A, wabas.A, `61${suffix}1`);
  await makeLine('A2', tenants.A, wabas.A, `61${suffix}2`);
  await makeLine('B', tenants.B, wabas.B, `61${suffix}3`);
  await makeLine('H', null, `60${suffix}3`, `61${suffix}4`);

  templateAId = `7001${suffix}`;
  templateBId = `7002${suffix}`;
  remoteOnlyId = `7003${suffix}`;
  remote.push(
    { waba: wabas.A, id: templateAId, name: 'shared_name', language: 'es' },
    { waba: wabas.A, id: remoteOnlyId, name: 'remote_only', language: 'es' },
    { waba: wabas.B, id: templateBId, name: 'shared_name', language: 'es' },
  );
  await db.managedTemplate.create({
    data: { templateId: templateAId, tenantId: tenants.A, wabaId: wabas.A },
  });
  await db.managedTemplate.create({
    data: { templateId: templateBId, tenantId: tenants.B, wabaId: wabas.B },
  });

  fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const parts = url.pathname.split('/').filter(Boolean);
    const resource = parts[parts.length - 1];
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const authorization = headers.Authorization ?? headers.authorization ?? '';

    if (resource === 'message_templates' && method === 'GET') {
      const waba = parts[1];
      const data = remote
        .filter((template) => template.waba === waba)
        .map((template) => ({
          id: template.id,
          name: template.name,
          language: template.language,
          category: 'MARKETING',
          status: 'APPROVED',
          parameter_format: 'POSITIONAL',
          components: [{ type: 'BODY', text: 'Hola {{1}}' }],
        }));
      return new Response(JSON.stringify({ data }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (resource === 'message_templates' && method === 'POST') {
      return new Response(JSON.stringify({ id: `9000${suffix}`, status: 'PENDING' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (resource === 'message_templates' && method === 'DELETE') {
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (resource === 'template_analytics') {
      return new Response(JSON.stringify({ data: [{ template_id: parts[1] }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (resource === 'uploads' && method === 'POST') {
      return new Response(JSON.stringify({ id: 'upload:c2Vzc2lvbg==?sig=c2ln' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (parts[1]?.startsWith('upload:') && method === 'POST') {
      expect(authorization).toBe('OAuth token-A1');
      return new Response(JSON.stringify({ h: '123456789:AAHhandle' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (parts.length === 2 && /^\d+$/.test(parts[1]) && method === 'POST') {
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`unexpected provider call: ${method} ${url.pathname}`);
  });

  const platformPermission = await db.permission.upsert({
    where: { slug: 'plantillas.view' },
    update: {},
    create: {
      name: 'View templates',
      slug: 'plantillas.view',
      module: 'plantillas',
      isActive: true,
      isSystem: true,
    },
  });
  const platformRole = await db.role.create({
    data: { name: `legacy-${randomUUID().slice(0, 8)}`, slug: `legacy-${randomUUID()}` },
  });
  await db.rolePermission.create({
    data: { roleId: platformRole.id, permissionId: platformPermission.id },
  });
  await db.userRole.create({
    data: { userId: actors.legacyAdmin.id, roleId: platformRole.id },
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
});

describe('template HTTP authorization chain', () => {
  it('rejects a missing JWT and missing or invalid context', async () => {
    await request(app).get(`${BASE}/lines`).expect(401);
    await get(`${BASE}/lines`, actors.readerA).expect(400);
    await get(`${BASE}/lines`, actors.readerA, 'not-a-uuid').expect(400);
  });

  it('rejects no membership, suspended membership and suspended tenant', async () => {
    await get(`${BASE}/lines`, actors.outsider, tenants.A).expect(403);
    await get(`${BASE}/lines`, actors.suspendedA, tenants.A).expect(403);
    await get(`${BASE}/lines`, actors.readerC, tenants.C).expect(403);
  });

  it('rejects absent or disabled capability', async () => {
    await get(`${BASE}/lines`, actors.readerD, tenants.D).expect(403);
    await get(`${BASE}/lines`, actors.readerE, tenants.E).expect(403);
  });

  it('grants an Owner template read by policy but not a platform admin implicit access', async () => {
    await get(`${BASE}/lines`, actors.ownerA, tenants.A).expect(200);
    await get(`${BASE}/lines`, actors.platformAdmin, tenants.A).expect(403);
  });

  it('allows read to consult and denies administration', async () => {
    const response = await get(`${BASE}/lines`, actors.readerA, tenants.A).expect(200);
    expect(response.body).toEqual([
      expect.objectContaining({ id: lines.A1, wabaId: wabas.A }),
      expect.objectContaining({ id: lines.A2, wabaId: wabas.A }),
    ]);
    await post(`${BASE}/${lines.A1}`, actors.readerA, tenants.A, templateInput()).expect(403);
    await request(app)
      .delete(`${BASE}/${lines.A1}?name=shared_name`)
      .set('Authorization', actors.readerA.token)
      .set('X-Tenant-ID', tenants.A)
      .expect(403);
  });
});

describe('template HTTP tenant isolation', () => {
  it('rejects a foreign line without calling the provider', async () => {
    await get(`${BASE}/${lines.B}`, actors.readerA, tenants.A).expect(404);
    expect(fetchMock.mock.calls).toHaveLength(0);
  });

  it('does not mix equal template names across WABAs', async () => {
    const a = await get(`${BASE}/${lines.A1}`, actors.readerA, tenants.A).expect(200);
    expect(a.body.data.map((row: { id: string }) => row.id)).toContain(templateAId);
    expect(a.body.data.map((row: { id: string }) => row.id)).not.toContain(templateBId);
    const b = await get(`${BASE}/${lines.B}`, actors.readerB, tenants.B).expect(200);
    expect(b.body.data.map((row: { id: string }) => row.id)).toContain(templateBId);
    expect(b.body.data.map((row: { id: string }) => row.id)).not.toContain(templateAId);
  });

  it('rejects a foreign template id and preserves the foreign owner', async () => {
    await get(
      `${BASE}/${lines.A1}/${templateBId}/analytics`,
      actors.readerA,
      tenants.A,
    ).expect(404);
    const foreign = await db.managedTemplate.findUniqueOrThrow({
      where: { templateId: templateBId },
    });
    expect(foreign.tenantId).toBe(tenants.B);
  });

  it('limits a dual user to the selected workspace', async () => {
    const a = await get(`${BASE}/lines`, actors.dual, tenants.A).expect(200);
    expect(a.body.map((row: { id: string }) => row.id).sort()).toEqual(
      [lines.A1, lines.A2].sort(),
    );
    const b = await get(`${BASE}/lines`, actors.dual, tenants.B).expect(200);
    expect(b.body.map((row: { id: string }) => row.id)).toEqual([lines.B]);
  });

  it('uses the authorized line credentials', async () => {
    await get(`${BASE}/${lines.A1}`, actors.readerA, tenants.A).expect(200);
    const headers = (fetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(headers.Authorization).toBe('Bearer token-A1');
  });

  it('verifies a remote template without a local row and never trusts the id alone', async () => {
    expect(await db.managedTemplate.count({ where: { templateId: remoteOnlyId } })).toBe(0);
    const page = await get(`${BASE}/${lines.A1}`, actors.readerA, tenants.A).expect(200);
    expect(page.body.data.map((row: { id: string }) => row.id)).toContain(remoteOnlyId);
    // A read scope does not persist ownership as a side effect.
    expect(await db.managedTemplate.count({ where: { templateId: remoteOnlyId } })).toBe(0);
    // A foreign template id is not found even though the provider knows it.
    await get(
      `${BASE}/${lines.A1}/${templateBId}/analytics`,
      actors.readerA,
      tenants.A,
    ).expect(404);
  });

  it('blocks the private status stream explicitly', async () => {
    const response = await get(`${BASE}/stream`, actors.readerA, tenants.A).expect(409);
    expect(response.body.code ?? response.body.error?.code).toBe('TEMPLATE_OPERATION_BLOCKED');
  });

  it('keeps the legacy stream historical and refuses a tenant line', async () => {
    await get(`${LEGACY}/stream?lineId=${lines.A1}`, actors.legacyAdmin).expect(403);
  });
});

describe('template administration', () => {
  it('creates, edits, lists analytics and deletes with manage', async () => {
    const created = await post(
      `${BASE}/${lines.A1}`,
      actors.managerA,
      tenants.A,
      templateInput(),
    ).expect(201);
    expect(created.body.status).toBe('PENDING');
    const persisted = await db.managedTemplate.findUniqueOrThrow({
      where: { templateId: created.body.id },
    });
    expect(persisted.tenantId).toBe(tenants.A);
    expect(persisted.wabaId).toBe(wabas.A);

    await post(
      `${BASE}/${lines.A1}/${templateAId}`,
      actors.managerA,
      tenants.A,
      templateInput({ name: 'shared_name', body: 'Hola {{1}}!' }),
    ).expect(200);

    await get(
      `${BASE}/${lines.A1}/${templateAId}/analytics`,
      actors.readerA,
      tenants.A,
    ).expect(200);

    await request(app)
      .delete(`${BASE}/${lines.A1}?name=shared_name`)
      .set('Authorization', actors.managerA.token)
      .set('X-Tenant-ID', tenants.A)
      .expect(200);
  });

  it('uploads a sample through the authorized line', async () => {
    const png = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      Buffer.alloc(8),
    ]);
    await request(app)
      .post(`${BASE}/${lines.A1}/samples`)
      .set('Authorization', actors.managerA.token)
      .set('X-Tenant-ID', tenants.A)
      .attach('file', png, { filename: 'sample.png', contentType: 'image/png' })
      .expect(200)
      .expect({ handle: '123456789:AAHhandle' });
  });

  it('does not call the provider for denied administration', async () => {
    await post(`${BASE}/${lines.A1}`, actors.readerA, tenants.A, templateInput()).expect(403);
    await post(`${BASE}/${lines.A1}`, actors.managerA, tenants.D, templateInput()).expect(403);
    expect(fetchMock.mock.calls).toHaveLength(0);
  });
});
