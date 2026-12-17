import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { createTenantCrmRouter } from '../../routes/tenant-crm.routes';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { ensureTenantOwnerAccess } from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../../services/prisma.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.3.2 — tenant CRM HTTP authorization and isolation matrix.
 *
 * Runs against a real, freshly migrated PostgreSQL database with the real
 * middleware chain (JWT → TenantContext → tenant permission → crm capability →
 * controller → scoped repository). No repository or Prisma call is mocked.
 */
const admin = new PrismaClient();
const database = `nexo_crm_http_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/crm';
const READ = 'tenant.crm.read';
const WRITE = 'tenant.crm.write';

let db: PrismaClient;
let app: Application;

interface Actor {
  id: string;
  token: string;
}
const actors: Record<string, Actor> = {};
const tenants: Record<string, string> = {};

function tokenFor(user: { id: string; email: string; fullName: string | null }) {
  return `Bearer ${signAccessToken({
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    roles: [],
  })}`;
}

async function makeUser(key: string): Promise<Actor> {
  const user = await db.user.create({
    data: {
      email: `${key}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  const actor = { id: user.id, token: tokenFor(user) };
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

async function enableCrm(tenantId: string, enabledBy: string): Promise<void> {
  await db.tenantCapability.create({
    data: { tenantId, capability: 'crm', enabled: true, enabledAt: new Date(), enabledBy },
  });
}

function get(path: string, actor: Actor | undefined, tenantId?: string) {
  const call = request(app).get(path);
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function post(path: string, actor: Actor | undefined, tenantId: string | undefined, body?: object) {
  const call = request(app).post(path).send(body ?? {});
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function patch(path: string, actor: Actor | undefined, tenantId: string | undefined, body?: object) {
  const call = request(app).patch(path).send(body ?? {});
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

const ids = (body: { citizens: Array<{ id: string }> }): string[] =>
  body.citizens.map((item) => item.id);

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const contexts = new TenantContextService(db as PrismaService, {
    publicUrl: (key: string) => `https://assets.example.test/${key}`,
  });
  const capabilities = new TenantCapabilityService(db as PrismaService);
  app = createTestApp((_app, router) => {
    router.use(
      '/api/v1/tenant/crm',
      createTenantCrmRouter({
        contexts,
        prisma: db as PrismaService,
        capabilities,
      }),
    );
  });

  await makeTenant('A', TenantStatus.active);
  await makeTenant('B', TenantStatus.active);
  await makeTenant('C', TenantStatus.suspended);
  await makeTenant('D', TenantStatus.active);
  // D stays without a crm capability row: default deny.

  await makeUser('ownerA');
  // Real provisioning path: the Owner must NOT receive CRM grants.
  await db.$transaction((tx) => ensureTenantOwnerAccess(tx, tenants.A, actors.ownerA.id));
  await enableCrm(tenants.A, actors.ownerA.id);
  await enableCrm(tenants.B, actors.ownerA.id);
  await enableCrm(tenants.C, actors.ownerA.id);
  await makeUser('readerA');
  await grant(tenants.A, actors.readerA.id, [READ]);
  await makeUser('workspaceOnlyA');
  await grant(tenants.A, actors.workspaceOnlyA.id, []);
  await makeUser('writerA');
  await grant(tenants.A, actors.writerA.id, [READ, WRITE]);
  await makeUser('writerB');
  await grant(tenants.B, actors.writerB.id, [READ, WRITE]);
  await makeUser('dual');
  await grant(tenants.A, actors.dual.id, [READ, WRITE]);
  await grant(tenants.B, actors.dual.id, [READ, WRITE]);
  await makeUser('outsider');
  await makeUser('suspendedA');
  await grant(tenants.A, actors.suspendedA.id, [READ, WRITE], TenantMembershipStatus.suspended);
  await makeUser('writerC');
  await grant(tenants.C, actors.writerC.id, [READ, WRITE]);
  await makeUser('writerD');
  await grant(tenants.D, actors.writerD.id, [READ, WRITE]);

  // Same phone in two tenants must be allowed; historical row stays unassigned.
  await db.citizen.create({ data: { phone: '+5215511110001', name: 'SamePhoneA', tenantId: tenants.A } });
  await db.citizen.create({ data: { phone: '+5215511110001', name: 'SamePhoneB', tenantId: tenants.B } });
  await db.citizen.create({ data: { phone: '+5215599990000', name: 'Historical' } });
  await db.citizen.create({ data: { phone: '+5215522220002', name: 'OnlyA', tenantId: tenants.A } });
  await db.tag.create({ data: { name: 'tag-a', tenantId: tenants.A } });
  await db.tag.create({ data: { name: 'tag-b', tenantId: tenants.B } });
  await db.department.create({
    data: { slug: 'dept-a', name: 'Dept A', keywords: [], tenantId: tenants.A },
  });
  await db.department.create({
    data: { slug: 'dept-b', name: 'Dept B', keywords: [], tenantId: tenants.B },
  });
  await db.department.create({
    data: { slug: 'dept-legacy', name: 'Dept Legacy', keywords: [] },
  });
}, 120_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('auth and workspace context', () => {
  it('01. missing bearer token is 401', async () => {
    expect((await get(`${BASE}/contacts`, undefined, tenants.A)).status).toBe(401);
  });

  it('02. missing X-Tenant-ID is 400', async () => {
    expect((await get(`${BASE}/contacts`, actors.readerA)).status).toBe(400);
  });

  it('03. no membership is denied', async () => {
    expect((await get(`${BASE}/contacts`, actors.outsider, tenants.A)).status).toBe(403);
  });

  it('04. suspended membership is denied', async () => {
    expect((await get(`${BASE}/contacts`, actors.suspendedA, tenants.A)).status).toBe(403);
  });

  it('05. suspended tenant is denied', async () => {
    expect((await get(`${BASE}/contacts`, actors.writerC, tenants.C)).status).toBe(403);
  });

  it('06. disabled crm capability is denied even with write permission', async () => {
    expect((await get(`${BASE}/contacts`, actors.writerD, tenants.D)).status).toBe(403);
  });
});

describe('RBAC independence', () => {
  it('07. member without crm permissions is denied', async () => {
    expect((await get(`${BASE}/contacts`, actors.workspaceOnlyA, tenants.A)).status).toBe(403);
    // The approved Owner policy does grant CRM read to the tenant owner.
    expect((await get(`${BASE}/contacts`, actors.ownerA, tenants.A)).status).toBe(200);
  });

  it('08. read permission allows listing but not creation', async () => {
    expect((await get(`${BASE}/contacts`, actors.readerA, tenants.A)).status).toBe(200);
    const created = await post(`${BASE}/contacts`, actors.readerA, tenants.A, {
      phone: '+5215533330003',
    });
    expect(created.status).toBe(403);
  });
});

describe('contact isolation', () => {
  it('09. each tenant lists only its own contacts', async () => {
    const a = await get(`${BASE}/contacts?limit=100`, actors.writerA, tenants.A);
    const b = await get(`${BASE}/contacts?limit=100`, actors.writerB, tenants.B);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(ids(a.body)).not.toContain(ids(b.body)[0]);
    expect(a.body.citizens.every((c: { name: string }) => c.name !== 'SamePhoneB')).toBe(true);
    expect(a.body.citizens.every((c: { name: string }) => c.name !== 'Historical')).toBe(true);
  });

  it('10. a foreign UUID does not grant access', async () => {
    const foreign = await db.citizen.findFirstOrThrow({ where: { tenantId: tenants.B } });
    expect((await get(`${BASE}/contacts/${foreign.id}`, actors.writerA, tenants.A)).status).toBe(404);
  });

  it('11. both tenants can register the same phone, same tenant cannot duplicate', async () => {
    const phone = '+5215544440004';
    const first = await post(`${BASE}/contacts`, actors.writerA, tenants.A, { phone });
    const second = await post(`${BASE}/contacts`, actors.writerB, tenants.B, { phone });
    const duplicate = await post(`${BASE}/contacts`, actors.writerA, tenants.A, { phone });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(duplicate.status).toBe(409);
  });

  it('12. search is tenant-scoped', async () => {
    const result = await get(`${BASE}/contacts?search=OnlyA`, actors.writerB, tenants.B);
    expect(result.status).toBe(200);
    expect(result.body.citizens).toHaveLength(0);
  });

  it('13. pagination and counts are tenant-scoped', async () => {
    const page = await get(`${BASE}/contacts?limit=1`, actors.writerA, tenants.A);
    expect(page.status).toBe(200);
    expect(page.body.citizens).toHaveLength(1);
    expect(page.body.meta.hasNextPage).toBe(true);
    const cursor = page.body.meta.nextCursor as string;
    const next = await get(
      `${BASE}/contacts?limit=1&cursor=${cursor}`,
      actors.writerA,
      tenants.A,
    );
    expect(next.status).toBe(200);
    expect(next.body.citizens[0].id).not.toBe(page.body.citizens[0].id);
  });

  it('14. creation derives ownership from the authorized context', async () => {
    const created = await post(`${BASE}/contacts`, actors.writerA, tenants.A, {
      phone: '+5215555550005',
      tenantId: tenants.B,
    });
    expect(created.status).toBe(201);
    const row = await db.citizen.findUniqueOrThrow({ where: { id: created.body.citizen.id } });
    expect(row.tenantId).toBe(tenants.A);
  });

  it('15. update cannot modify a contact of another tenant', async () => {
    const foreign = await db.citizen.findFirstOrThrow({ where: { tenantId: tenants.B } });
    const result = await patch(`${BASE}/contacts/${foreign.id}`, actors.writerA, tenants.A, {
      name: 'hijacked',
    });
    expect(result.status).toBe(404);
    const unchanged = await db.citizen.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(unchanged.name).not.toBe('hijacked');
  });

  it('16. dual-membership user only sees the selected tenant', async () => {
    const a = await get(`${BASE}/contacts?limit=100`, actors.dual, tenants.A);
    const b = await get(`${BASE}/contacts?limit=100`, actors.dual, tenants.B);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.citizens.every((c: { name: string }) => c.name !== 'SamePhoneB')).toBe(true);
    expect(b.body.citizens.every((c: { name: string }) => c.name !== 'OnlyA')).toBe(true);
  });

  it('17. requesting a foreign tenant header does not grant access', async () => {
    expect((await get(`${BASE}/contacts`, actors.writerA, tenants.B)).status).toBe(403);
  });

  it('18. contact deletion is blocked while dependencies are not isolated', async () => {
    const own = await db.citizen.findFirstOrThrow({ where: { tenantId: tenants.A } });
    const result = await request(app)
      .delete(`${BASE}/contacts/${own.id}`)
      .set('Authorization', actors.writerA.token)
      .set('X-Tenant-ID', tenants.A);
    expect(result.status).toBe(409);
    expect(await db.citizen.findUnique({ where: { id: own.id } })).not.toBeNull();
  });
});

describe('tags, assignments and departments', () => {
  it('19. tags are isolated and names may repeat across tenants', async () => {
    const created = await post(`${BASE}/tags`, actors.writerA, tenants.A, { name: 'shared-name' });
    const other = await post(`${BASE}/tags`, actors.writerB, tenants.B, { name: 'shared-name' });
    expect(created.status).toBe(201);
    expect(other.status).toBe(201);
    const listA = await get(`${BASE}/tags?limit=100`, actors.writerA, tenants.A);
    expect(
      listA.body.items.every((tag: { id: string }) => tag.id !== other.body.tag.id),
    ).toBe(true);
  });

  it('20. cross-tenant tag assignment is rejected', async () => {
    const citizenA = await db.citizen.findFirstOrThrow({ where: { tenantId: tenants.A } });
    const tagB = await db.tag.findFirstOrThrow({ where: { tenantId: tenants.B } });
    const result = await post(
      `${BASE}/contacts/${citizenA.id}/tags/${tagB.id}`,
      actors.writerA,
      tenants.A,
    );
    expect(result.status).toBe(404);
    expect(
      await db.citizenTag.count({ where: { citizenId: citizenA.id, tagId: tagB.id } }),
    ).toBe(0);
  });

  it('21. departments are isolated from each other and from historical rows', async () => {
    const listA = await get(`${BASE}/departments?limit=100`, actors.writerA, tenants.A);
    expect(listA.status).toBe(200);
    expect(listA.body.items.map((d: { slug: string }) => d.slug)).toEqual(['dept-a']);
    const deptB = await db.department.findFirstOrThrow({ where: { tenantId: tenants.B } });
    expect((await get(`${BASE}/departments/${deptB.id}`, actors.writerA, tenants.A)).status).toBe(
      404,
    );
  });

  it('22. creating a department uses the authorized tenant', async () => {
    const created = await post(`${BASE}/departments`, actors.writerA, tenants.A, {
      slug: 'tenant-created',
      name: 'Tenant Created',
    });
    expect(created.status).toBe(201);
    const row = await db.department.findUniqueOrThrow({ where: { id: created.body.department.id } });
    expect(row.tenantId).toBe(tenants.A);
  });

  it('23. neighborhood catalog is readable but not writable from tenant routes', async () => {
    expect((await get(`${BASE}/neighborhoods`, actors.writerA, tenants.A)).status).toBe(200);
    const write = await post(`${BASE}/neighborhoods`, actors.writerA, tenants.A, { name: 'Nope' });
    expect(write.status).toBe(404);
  });
});
