import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { TenantRepository } from '../../repositories/tenant.repository';
import { TENANT_OWNER_PERMISSION_SLUGS } from '../../repositories/tenant-membership.repository';
import { authMiddleware } from '../../middlewares/auth.middleware';
import { requirePanelRole } from '../../middlewares/panel-role.middleware';
import type { PrismaService } from '../../services/prisma.service';
import { TenantOwnerMembershipBackfill } from '../../services/tenants/tenant-owner-membership-backfill';
import { signAccessToken } from '../../utils/token.util';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';
import { createTestApp } from '../setup/test-app';

const admin = new PrismaClient();
const database = `nexo_membership_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let tenants: TenantRepository;

const company = (ownerId?: string) => ({
  id: randomUUID(),
  name: 'Independent company',
  slug: `company-${randomUUID()}`,
  contactEmail: 'contact@example.test',
  timezone: 'UTC',
  currency: 'MXN',
  ownerId,
  branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
});

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  tenants = new TenantRepository(db as PrismaService);
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

test('provisioning atomically creates an active owner membership without platform privileges', async () => {
  const result = await tenants.createProvisionedTenant({
    ...company(),
    owner: {
      email: `owner-${randomUUID()}@example.test`,
      fullName: 'Owner A',
      hashedPassword: 'test-only-hash',
      isActive: true,
    },
  });
  const rows = await db.$queryRaw<Array<{ tenant_id: string; user_id: string; status: string }>>`
    SELECT tenant_id, user_id, status FROM tenant_memberships
    WHERE tenant_id = ${result.tenant.id}::uuid`;
  expect(rows).toEqual([
    { tenant_id: result.tenant.id, user_id: result.owner.id, status: 'active' },
  ]);
  expect(result.tenant.status).toBe('pending');
  expect(await db.user.findUnique({ where: { id: result.owner.id } })).toMatchObject({
    isActive: true,
    isSuperuser: false,
  });
  expect(await db.userRole.count({ where: { userId: result.owner.id } })).toBe(0);
  const ownerRole = await db.tenantRole.findUniqueOrThrow({
    where: { tenantId_slug: { tenantId: result.tenant.id, slug: 'owner' } },
  });
  const membership = await db.tenantMembership.findUniqueOrThrow({
    where: {
      tenantId_userId: { tenantId: result.tenant.id, userId: result.owner.id },
    },
  });
  expect(
    await db.tenantMembershipRole.count({
      where: {
        tenantId: result.tenant.id,
        membershipId: membership.id,
        tenantRoleId: ownerRole.id,
      },
    }),
  ).toBe(1);
  const ownerGrants = await db.tenantRolePermission.findMany({
    where: { tenantId: result.tenant.id, tenantRoleId: ownerRole.id },
    select: { permission: { select: { slug: true } } },
  });
  expect(ownerGrants.map(({ permission }) => permission.slug).sort()).toEqual(
    [...TENANT_OWNER_PERMISSION_SLUGS].sort(),
  );
});

test('one global identity can own two companies but cannot have duplicate memberships', async () => {
  const owner = await db.user.create({
    data: { email: `${randomUUID()}@example.test`, hashedPassword: 'test-only-hash' },
  });
  const a = await tenants.createWithBranding(company(owner.id));
  const b = await tenants.createWithBranding(company(owner.id));
  const rows = await db.$queryRaw<Array<{ tenant_id: string }>>`
    SELECT tenant_id FROM tenant_memberships WHERE user_id = ${owner.id}::uuid`;
  expect(new Set(rows.map((row) => row.tenant_id))).toEqual(new Set([a.id, b.id]));
  expect(
    await db.tenantRole.count({ where: { tenantId: { in: [a.id, b.id] }, slug: 'owner' } }),
  ).toBe(2);
  await expect(db.$executeRaw`
    INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
    VALUES (gen_random_uuid(), ${a.id}::uuid, ${owner.id}::uuid, 'active', now())
  `).rejects.toThrow();
});

test('unknown users cannot become members and membership failure rolls provisioning back', async () => {
  const input = company(randomUUID());
  await expect(tenants.createWithBranding(input)).rejects.toThrow();
  expect(await db.tenant.count({ where: { id: input.id } })).toBe(0);
  expect(await db.tenantBranding.count({ where: { tenantId: input.id } })).toBe(0);
});

test('a branding failure cannot leave an ownerless or partially provisioned company', async () => {
  const input = {
    ...company(),
    branding: { primaryColor: '#too-long', secondaryColor: '#0F172A' },
    owner: {
      email: `${randomUUID()}@example.test`,
      fullName: 'Owner B',
      hashedPassword: 'test-only-hash',
      isActive: true,
    },
  };
  await expect(tenants.createProvisionedTenant(input)).rejects.toThrow();
  expect(await db.tenant.count({ where: { id: input.id } })).toBe(0);
  expect(await db.user.count({ where: { email: input.owner.email } })).toBe(0);
  expect(
    await db.$queryRaw<Array<{ count: bigint }>>`
    SELECT count(*) FROM tenant_memberships WHERE tenant_id = ${input.id}::uuid
  `,
  ).toEqual([{ count: 0n }]);
});

test('owner backfill is dry-run by default, reports missing owners and requires an exact apply binding', async () => {
  const owner = await db.user.create({
    data: { email: `${randomUUID()}@example.test`, hashedPassword: 'test-only-hash' },
  });
  const { branding: _branding, ...historicalData } = company(owner.id);
  const historical = await db.tenant.create({ data: historicalData });
  const { branding: _unownedBranding, ...unownedData } = company();
  const unowned = await db.tenant.create({ data: unownedData });
  const backfill = new TenantOwnerMembershipBackfill(db);
  expect(await backfill.run({ tenantId: historical.id })).toMatchObject({
    mode: 'dry-run',
    records: [{ tenantId: historical.id, outcome: 'missing_membership', ownerId: owner.id }],
  });
  expect(await db.tenantMembership.count({ where: { tenantId: historical.id } })).toBe(0);
  expect(await backfill.run({ tenantId: unowned.id })).toMatchObject({
    records: [{ tenantId: unowned.id, outcome: 'unresolved_owner' }],
  });
  await expect(backfill.run({ apply: true, tenantId: historical.id })).rejects.toThrow();
  await expect(
    backfill.run({ apply: true, tenantId: historical.id, expectedOwnerId: randomUUID() }),
  ).rejects.toThrow();
  expect(await db.tenantMembership.count({ where: { tenantId: historical.id } })).toBe(0);
});

test('explicit owner backfill is idempotent and never reactivates a revoked membership', async () => {
  const owner = await db.user.create({
    data: { email: `${randomUUID()}@example.test`, hashedPassword: 'test-only-hash' },
  });
  const { branding: _branding, ...historicalData } = company(owner.id);
  const historical = await db.tenant.create({ data: historicalData });
  const backfill = new TenantOwnerMembershipBackfill(db);
  const options = { apply: true, tenantId: historical.id, expectedOwnerId: owner.id };
  expect(await backfill.run(options)).toMatchObject({
    mode: 'apply',
    records: [{ outcome: 'created', ownerId: owner.id }],
  });
  await db.tenantMembership.update({
    where: { tenantId_userId: { tenantId: historical.id, userId: owner.id } },
    data: { status: 'suspended' },
  });
  expect(await backfill.run(options)).toMatchObject({
    records: [{ outcome: 'preserved' }],
  });
  expect(
    await db.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId: historical.id, userId: owner.id } },
    }),
  ).toMatchObject({ status: 'suspended' });
  expect(await db.tenantMembership.count({ where: { tenantId: historical.id } })).toBe(1);
  expect(await db.userRole.count({ where: { userId: owner.id } })).toBe(0);
  expect(await db.tenantMembershipRole.count({ where: { tenantId: historical.id } })).toBe(1);
});

test('dry-run validates an explicitly supplied owner binding without changing stored state', async () => {
  const owner = await db.user.create({
    data: { email: `${randomUUID()}@example.test`, hashedPassword: 'test-only-hash' },
  });
  const { branding: _branding, ...data } = company(owner.id);
  const tenant = await db.tenant.create({ data });
  const before = JSON.stringify(await db.tenant.findUnique({ where: { id: tenant.id } }));
  const backfill = new TenantOwnerMembershipBackfill(db);
  await expect(
    backfill.run({
      tenantId: tenant.id,
      expectedOwnerId: randomUUID(),
    }),
  ).rejects.toThrow();
  await expect(backfill.run({ expectedOwnerId: owner.id })).rejects.toThrow();
  expect(await backfill.run({ tenantId: tenant.id, expectedOwnerId: owner.id })).toMatchObject({
    mode: 'dry-run',
    records: [{ ownerId: owner.id, outcome: 'missing_membership' }],
  });
  expect(JSON.stringify(await db.tenant.findUnique({ where: { id: tenant.id } }))).toBe(before);
  expect(await db.tenantMembership.count({ where: { tenantId: tenant.id } })).toBe(0);
});

test('an explicitly supplied full client still provisions within an atomic transaction', async () => {
  const owner = await db.user.create({
    data: { email: `${randomUUID()}@example.test`, hashedPassword: 'test-only-hash' },
  });
  const input = {
    ...company(owner.id),
    branding: {
      primaryColor: '#too-long',
      secondaryColor: '#0F172A',
    },
  };
  await expect(tenants.createWithBranding(input, db as PrismaService)).rejects.toThrow();
  expect(await db.tenant.count({ where: { id: input.id } })).toBe(0);
  expect(await db.tenantMembership.count({ where: { tenantId: input.id } })).toBe(0);
});

test('concurrent owner backfills serialize without duplicates or lost lifecycle state', async () => {
  const owner = await db.user.create({
    data: { email: `${randomUUID()}@example.test`, hashedPassword: 'test-only-hash' },
  });
  const { branding: _branding, ...data } = company(owner.id);
  const tenant = await db.tenant.create({ data });
  const options = { apply: true, tenantId: tenant.id, expectedOwnerId: owner.id };
  const backfill = new TenantOwnerMembershipBackfill(db);
  const result = await Promise.all([backfill.run(options), backfill.run(options)]);
  expect(result.map((report) => report.records[0]?.outcome).sort()).toEqual([
    'created',
    'preserved',
  ]);
  expect(await db.tenantMembership.count({ where: { tenantId: tenant.id } })).toBe(1);
});

test('owner backfill repairs a missing tenant role assignment without changing membership state', async () => {
  const owner = await db.user.create({
    data: { email: `${randomUUID()}@example.test`, hashedPassword: 'test-only-hash' },
  });
  const { branding: _branding, ...tenantData } = company(owner.id);
  const tenant = await db.tenant.create({ data: tenantData });
  const membership = await db.tenantMembership.create({
    data: { tenantId: tenant.id, userId: owner.id, status: 'suspended' },
  });
  const role = await db.tenantRole.create({
    data: { tenantId: tenant.id, name: 'Owner', slug: 'owner' },
  });
  await db.tenantRolePermission.create({
    data: {
      tenantId: tenant.id,
      tenantRoleId: role.id,
      permissionId: (
        await db.permission.findUniqueOrThrow({ where: { slug: 'tenant.workspace.read' } })
      ).id,
    },
  });
  const backfill = new TenantOwnerMembershipBackfill(db);
  const options = { tenantId: tenant.id, expectedOwnerId: owner.id };

  expect(await backfill.run(options)).toMatchObject({
    records: [{ outcome: 'missing_owner_role' }],
  });
  expect(await backfill.run({ ...options, apply: true })).toMatchObject({
    records: [{ outcome: 'preserved' }],
  });
  expect(
    await db.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId: tenant.id, userId: owner.id } },
    }),
  ).toMatchObject({ id: membership.id, status: 'suspended' });
  expect(
    await db.tenantMembershipRole.findUnique({
      where: {
        tenantId_membershipId_tenantRoleId: {
          tenantId: tenant.id,
          membershipId: membership.id,
          tenantRoleId: role.id,
        },
      },
    }),
  ).not.toBeNull();
});

test('active owners remain denied by the existing platform-only route guard', async () => {
  const provisioned = await tenants.createProvisionedTenant({
    ...company(),
    owner: {
      email: `${randomUUID()}@example.test`,
      fullName: 'Tenant Owner',
      hashedPassword: 'test-only-hash',
      isActive: true,
    },
  });
  const token = signAccessToken({
    id: provisioned.owner.id,
    email: provisioned.owner.email,
    fullName: provisioned.owner.fullName,
    roles: [],
  });
  const app = createTestApp((_app, router) => {
    router.get('/platform-only', authMiddleware, requirePanelRole(), (_req, res) => {
      res.sendStatus(204);
    });
  });

  const response = await request(app).get('/platform-only').set('Authorization', `Bearer ${token}`);

  expect(response.status).toBe(403);
  expect(await db.userRole.count({ where: { userId: provisioned.owner.id } })).toBe(0);
  expect(provisioned.tenant.status).toBe('pending');
});

test('memberships restrict user deletion and cascade with their tenant', async () => {
  const owner = await db.user.create({
    data: { email: `${randomUUID()}@example.test`, hashedPassword: 'test-only-hash' },
  });
  const tenant = await tenants.createWithBranding(company(owner.id));

  await expect(db.user.delete({ where: { id: owner.id } })).rejects.toThrow();
  expect(
    await db.tenantMembership.count({ where: { tenantId: tenant.id, userId: owner.id } }),
  ).toBe(1);
  expect((await db.tenant.findUnique({ where: { id: tenant.id } }))?.ownerId).toBe(owner.id);

  await db.tenant.delete({ where: { id: tenant.id } });
  expect(await db.tenantMembership.count({ where: { tenantId: tenant.id } })).toBe(0);
  await db.user.delete({ where: { id: owner.id } });
});
