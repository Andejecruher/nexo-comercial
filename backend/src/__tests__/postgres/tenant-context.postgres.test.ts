import { randomUUID } from 'node:crypto';
import { PrismaClient, TenantStatus } from '@prisma/client';
import request from 'supertest';
import { TenantRepository } from '../../repositories/tenant.repository';
import { TENANT_OWNER_PERMISSION_SLUGS } from '../../repositories/tenant-membership.repository';
import { authMiddleware } from '../../middlewares/auth.middleware';
import type { PrismaService } from '../../services/prisma.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { createTenantContextRouter } from '../../routes/tenant-context.routes';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

const admin = new PrismaClient();
const database = `nexo_context_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let tenants: TenantRepository;
let contexts: TenantContextService;
let app: ReturnType<typeof createTestApp>;

const company = (ownerId?: string) => ({
  id: randomUUID(),
  name: 'Context Company',
  slug: `context-${randomUUID()}`,
  contactEmail: `${randomUUID()}@example.test`,
  timezone: 'UTC',
  currency: 'MXN',
  ...(ownerId !== undefined ? { ownerId } : {}),
  branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
});

function ownerToken(user: { id: string; email: string; fullName: string | null }): string {
  return `Bearer ${signAccessToken({
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    roles: [],
  })}`;
}

async function provisionOwner() {
  return tenants.createProvisionedTenant({
    ...company(),
    owner: {
      email: `${randomUUID()}@example.test`,
      fullName: 'Workspace Owner',
      hashedPassword: 'test-only-hash',
      isActive: true,
    },
  });
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  tenants = new TenantRepository(db as PrismaService);
  contexts = new TenantContextService(db as PrismaService, {
    publicUrl: (key: string) => `https://assets.example.test/${key}`,
  });
  app = createTestApp((_app, router) => {
    router.use('/api/v1/auth', createTenantContextRouter(contexts));
  });
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

test('lists only memberships of the authenticated identity and returns safe workspace metadata', async () => {
  const ownerA = await provisionOwner();
  const ownerB = await provisionOwner();
  const response = await request(app)
    .get('/api/v1/auth/tenants')
    .set('Authorization', ownerToken(ownerA.owner));

  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.body.tenants).toHaveLength(1);
  expect(response.body.tenants[0]).toMatchObject({
    id: ownerA.tenant.id,
    slug: ownerA.tenant.slug,
    status: 'pending',
    membershipStatus: 'active',
    roles: [{ slug: 'owner' }],
    branding: {
      primaryColor: '#2563EB',
      secondaryColor: '#0F172A',
    },
  });
  expect(response.body.tenants[0].branding.logoStorageKey).toBeUndefined();
  expect(JSON.stringify(response.body)).not.toContain(ownerB.tenant.id);
  expect(response.body.tenants[0].operationalModulesEnabled).toBe(false);
});

test('selects an active member using a client selector only after database validation', async () => {
  const owner = await provisionOwner();
  await db.tenant.update({
    where: { id: owner.tenant.id },
    data: { status: TenantStatus.active },
  });
  const response = await request(app)
    .post('/api/v1/auth/tenant/select')
    .set('Authorization', ownerToken(owner.owner))
    .send({ tenantId: owner.tenant.id });

  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.body).toMatchObject({
    kind: 'tenant',
    actorType: 'user',
    userId: owner.owner.id,
    tenantId: owner.tenant.id,
    tenantSlug: owner.tenant.slug,
    membershipStatus: 'active',
    tenantStatus: 'active',
    roles: [{ slug: 'owner' }],
    permissions: [...TENANT_OWNER_PERMISSION_SLUGS].sort(),
    operationalModulesEnabled: false,
  });
  expect(response.body.requestId).toEqual(expect.any(String));
});

test('keeps pending tenants in onboarding context and never enables operations', async () => {
  const owner = await provisionOwner();
  const response = await request(app)
    .post('/api/v1/auth/tenant/select')
    .set('Authorization', ownerToken(owner.owner))
    .send({ tenantId: owner.tenant.id });

  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({
    kind: 'onboarding',
    tenantStatus: 'pending',
    operationalModulesEnabled: false,
  });
});

test.each(['pending', 'inactive', 'suspended'] as const)(
  'denies a %s membership without exposing tenant existence',
  async (status) => {
    const owner = await provisionOwner();
    await db.tenantMembership.update({
      where: {
        tenantId_userId: { tenantId: owner.tenant.id, userId: owner.owner.id },
      },
      data: { status },
    });
    const response = await request(app)
      .post('/api/v1/auth/tenant/select')
      .set('Authorization', ownerToken(owner.owner))
      .send({ tenantId: owner.tenant.id });

    expect(response.status).toBe(403);
    expect(response.body.error).not.toContain(owner.tenant.id);
  },
);

test.each([TenantStatus.suspended, TenantStatus.inactive] as const)(
  'denies a tenant with state %s',
  async (status) => {
    const owner = await provisionOwner();
    await db.tenant.update({ where: { id: owner.tenant.id }, data: { status } });
    await expect(contexts.resolveForUser(owner.owner.id, owner.tenant.id)).rejects.toMatchObject({
      statusCode: 403,
    });
  },
);

test('rejects selecting another tenant, a disabled identity, and mass-assigned context fields', async () => {
  const ownerA = await provisionOwner();
  const ownerB = await provisionOwner();
  const foreign = await request(app)
    .post('/api/v1/auth/tenant/select')
    .set('Authorization', ownerToken(ownerA.owner))
    .send({ tenantId: ownerB.tenant.id });
  const massAssigned = await request(app)
    .post('/api/v1/auth/tenant/select')
    .set('Authorization', ownerToken(ownerA.owner))
    .send({ tenantId: ownerA.tenant.id, roles: ['SUPER_ADMIN'], permissions: ['users.delete'] });

  expect(foreign.status).toBe(403);
  expect(foreign.body.error).not.toContain(ownerB.tenant.id);
  expect(massAssigned.status).toBe(400);

  await db.user.update({ where: { id: ownerA.owner.id }, data: { isActive: false } });
  const inactive = await request(app)
    .get('/api/v1/auth/tenants')
    .set('Authorization', ownerToken(ownerA.owner));
  expect(inactive.status).toBe(401);
});

test('membership context is re-resolved after revocation and concurrent tenant switches do not bleed', async () => {
  const owner = await db.user.create({
    data: {
      email: `${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: 'Multi-tenant User',
    },
  });
  const first = await tenants.createWithBranding(company(owner.id));
  const second = await tenants.createWithBranding(company(owner.id));
  const [contextA, contextB] = await Promise.all([
    contexts.resolveForUser(owner.id, first.id),
    contexts.resolveForUser(owner.id, second.id),
  ]);
  expect(contextA.tenantId).toBe(first.id);
  expect(contextB.tenantId).toBe(second.id);
  expect(contextA.tenantId).not.toBe(contextB.tenantId);

  await db.tenantMembership.update({
    where: { tenantId_userId: { tenantId: first.id, userId: owner.id } },
    data: { status: 'suspended' },
  });
  await expect(contexts.resolveForUser(owner.id, first.id)).rejects.toMatchObject({
    statusCode: 403,
  });
  expect((await contexts.resolveForUser(owner.id, second.id)).tenantId).toBe(second.id);
});

test('tenant role slugs are unique per company and composite foreign keys reject cross-tenant assignment', async () => {
  const owner = await db.user.create({
    data: {
      email: `${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      isActive: true,
    },
  });
  const first = await tenants.createWithBranding(company(owner.id));
  const second = await tenants.createWithBranding(company(owner.id));
  const firstMembership = await db.tenantMembership.findUniqueOrThrow({
    where: { tenantId_userId: { tenantId: first.id, userId: owner.id } },
  });
  const secondMembership = await db.tenantMembership.findUniqueOrThrow({
    where: { tenantId_userId: { tenantId: second.id, userId: owner.id } },
  });
  const firstRole = await db.tenantRole.findUniqueOrThrow({
    where: { tenantId_slug: { tenantId: first.id, slug: 'owner' } },
  });
  const secondRole = await db.tenantRole.findUniqueOrThrow({
    where: { tenantId_slug: { tenantId: second.id, slug: 'owner' } },
  });
  expect(firstRole.id).not.toBe(secondRole.id);
  expect(firstRole.slug).toBe(secondRole.slug);
  await expect(
    db.tenantMembershipRole.create({
      data: {
        tenantId: second.id,
        membershipId: secondMembership.id,
        tenantRoleId: firstRole.id,
      },
    }),
  ).rejects.toThrow();
  const tenantPermission = await db.permission.findUniqueOrThrow({
    where: { slug: 'tenant.workspace.read' },
  });
  await expect(
    db.tenantRolePermission.create({
      data: {
        tenantId: second.id,
        tenantRoleId: firstRole.id,
        permissionId: tenantPermission.id,
      },
    }),
  ).rejects.toThrow();
  expect(firstMembership.tenantId).not.toBe(secondMembership.tenantId);
});

test('tenant role permissions never expose platform permissions in workspace context', async () => {
  const owner = await provisionOwner();
  const platformPermission = await db.permission.create({
    data: {
      name: 'Delete users',
      slug: `users.delete.${randomUUID()}`,
      module: 'users',
      isSystem: true,
    },
  });
  const tenantRole = await db.tenantRole.findUniqueOrThrow({
    where: { tenantId_slug: { tenantId: owner.tenant.id, slug: 'owner' } },
  });
  await db.tenantRolePermission.create({
    data: {
      tenantId: owner.tenant.id,
      tenantRoleId: tenantRole.id,
      permissionId: platformPermission.id,
    },
  });
  const platformRole = await db.role.create({
    data: { name: 'SUPER_ADMIN', slug: `platform-${randomUUID()}` },
  });
  await db.userRole.create({ data: { userId: owner.owner.id, roleId: platformRole.id } });
  const context = await contexts.resolveForUser(owner.owner.id, owner.tenant.id);

  expect(context.roles.map((role) => role.slug)).toEqual(['owner']);
  expect([...context.permissions].sort()).toEqual([...TENANT_OWNER_PERMISSION_SLUGS].sort());
  expect(context.roles).not.toContain('SUPER_ADMIN');
  expect(context.permissions).not.toContain('users.delete');
});

test('the X-Tenant-ID header is a request to resolve context, not an authorization grant', async () => {
  const ownerA = await provisionOwner();
  const ownerB = await provisionOwner();
  const valid = await request(app)
    .get('/api/v1/auth/tenant/context')
    .set('Authorization', ownerToken(ownerA.owner))
    .set('X-Tenant-ID', ownerA.tenant.id);
  const foreign = await request(app)
    .get('/api/v1/auth/tenant/context')
    .set('Authorization', ownerToken(ownerA.owner))
    .set('X-Tenant-ID', ownerB.tenant.id);
  const missing = await request(app)
    .get('/api/v1/auth/tenant/context')
    .set('Authorization', ownerToken(ownerA.owner));

  expect(valid.status).toBe(200);
  expect(valid.headers['cache-control']).toBe('private, no-store');
  expect(valid.body.tenantId).toBe(ownerA.tenant.id);
  expect(foreign.status).toBe(403);
  expect(foreign.body.error).not.toContain(ownerB.tenant.id);
  expect(missing.status).toBe(400);
});
