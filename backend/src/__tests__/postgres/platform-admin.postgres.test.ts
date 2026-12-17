import { randomUUID } from 'crypto';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import request from 'supertest';
import { TenantBrandingRepository, TenantRepository, UserRepository } from '../../repositories';
import { createTenantsRouter } from '../../routes/tenants.routes';
import { createPlatformAdminRouter } from '../../routes/platform-admin.routes';
import { AuditService } from '../../services/audit.service';
import { PrismaService } from '../../services/prisma.service';
import { TenantBrandingService } from '../../services/tenants/tenant-branding.service';
import { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import { LocalTenantLogoStorage } from '../../services/tenants/tenant-logo.storage';
import { TenantProvisioningService } from '../../services/tenants/tenant-provisioning.service';
import { TenantService } from '../../services/tenants/tenant.service';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';

/**
 * Phase 3 platform administration: SUPER_ADMIN boundary, dashboard summary,
 * memberships/roles/budgets administration, provider metadata without
 * secret references, and audit queries against real PostgreSQL.
 */

const prisma = new PrismaService();
const prefix = `platform-admin-${randomUUID()}`;
const adminId = randomUUID();
const adminEmail = `${prefix}-admin@example.test`;
const adminToken = `Bearer ${signAccessToken({ id: adminId, email: adminEmail, fullName: 'Platform Test Admin', roles: ['SUPER_ADMIN'] })}`;
let app: ReturnType<typeof createTestApp>;
let root: string;
let tenantId = '';
let ownerToken = '';
let eveMembershipId = '';
let newMemberMembershipId = '';

beforeAll(async () => {
  await prisma.user.create({
    data: { id: adminId, email: adminEmail, hashedPassword: 'unused-test-hash', fullName: 'Platform Test Admin', isActive: true },
  });
  root = await mkdtemp(path.join(tmpdir(), 'platform-admin-'));
  const storage = new LocalTenantLogoStorage(root, 'http://api.test');
  const logo = new TenantLogoService(storage, new TenantBrandingRepository(prisma));
  const tenantService = new TenantService(new TenantRepository(prisma), logo);
  const provisioning = new TenantProvisioningService(new TenantRepository(prisma), new UserRepository(prisma), logo);
  const brandingService = new TenantBrandingService(new TenantBrandingRepository(prisma), logo);
  const audit = new AuditService(prisma);
  const tenantModule = { tenantService, provisioningService: provisioning, brandingService, logoService: logo, audit };
  const capabilities = undefined as never;
  app = createTestApp((_app, router) => {
    router.use('/api/v1/tenants', createTenantsRouter({ ...tenantModule, capabilities }));
    router.use('/api/v1/platform', createPlatformAdminRouter({ prisma }));
  });

  const provisioned = await provisioning.provision({
    slug: `${prefix}-alfa`,
    name: 'Platform Admin Alfa',
    contactEmail: `${prefix}-owner@example.test`,
    ownerFullName: 'Owner Alfa',
  });
  tenantId = provisioned.tenant.id;
  const owner = await prisma.user.findUniqueOrThrow({ where: { email: `${prefix}-owner@example.test` } });
  ownerToken = `Bearer ${signAccessToken({ id: owner.id, email: owner.email, fullName: owner.fullName ?? '', roles: [] })}`;
  await prisma.user.create({
    data: {
      id: randomUUID(), email: `${prefix}-eve@example.test`, hashedPassword: 'unused-test-hash',
      fullName: 'Eve Existing', isActive: true,
    },
  });
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { actorId: adminId } });
  await prisma.providerCredentialVersion.deleteMany({ where: { credential: { is: { providerId: 'openai', createdBy: adminId } } } });
  await prisma.providerCredential.deleteMany({ where: { providerId: 'openai', createdBy: adminId } });
  await prisma.resourceBudgetPolicy.deleteMany({ where: { tenantId } });
  await prisma.tenantMembershipRole.deleteMany({ where: { tenantId } });
  await prisma.tenantMembership.deleteMany({ where: { tenantId } });
  await prisma.tenantRole.deleteMany({ where: { tenantId } });
  await prisma.userInvitation.deleteMany({ where: { user: { is: { email: { startsWith: prefix } } } } });
  await prisma.tenantBranding.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
  if (root) await rm(root, { recursive: true, force: true });
  // Release the pool before the global teardown drops the disposable database;
  // otherwise Prisma logs the forced connection termination after Jest ends.
  await prisma.$disconnect();
});

describe('platform administration (PostgreSQL)', () => {
  test('tenant owner is denied on platform and tenant-admin endpoints; unauthenticated is 401', async () => {
    expect((await request(app).get('/api/v1/platform/summary').set('Authorization', ownerToken)).status).toBe(403);
    expect((await request(app).get(`/api/v1/platform/tenants/${tenantId}/memberships`).set('Authorization', ownerToken)).status).toBe(403);
    expect((await request(app).get('/api/v1/tenants').set('Authorization', ownerToken)).status).toBe(403);
    expect((await request(app).get('/api/v1/platform/summary')).status).toBe(401);
    expect((await request(app).get('/api/v1/platform/usage?tenantId=not-a-uuid').set('Authorization', adminToken)).status).toBe(400);
  });

  test('summary returns persisted aggregates', async () => {
    const res = await request(app).get('/api/v1/platform/summary').set('Authorization', adminToken);
    expect(res.status).toBe(200);
    expect(res.body.tenants.total).toBeGreaterThanOrEqual(1);
    expect(typeof res.body.users).toBe('number');
    expect(Array.isArray(res.body.capabilities)).toBe(true);
    expect(Array.isArray(res.body.usageByUnit)).toBe(true);
    expect(Array.isArray(res.body.recentAudit)).toBe(true);
  });

  test('memberships list exposes owner, never password hashes', async () => {
    const res = await request(app).get(`/api/v1/platform/tenants/${tenantId}/memberships`).set('Authorization', adminToken);
    expect(res.status).toBe(200);
    const owner = res.body.memberships.find((m: { isOwner: boolean }) => m.isOwner);
    expect(owner).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toContain('hashedPassword');
    expect(JSON.stringify(res.body)).not.toContain('unused-test-hash');
  });

  test('owner membership cannot be suspended; regular membership can suspend and reactivate', async () => {
    const list = await request(app).get(`/api/v1/platform/tenants/${tenantId}/memberships`).set('Authorization', adminToken);
    const ownerMembership = list.body.memberships.find((m: { isOwner: boolean }) => m.isOwner);
    const blocked = await request(app)
      .patch(`/api/v1/platform/tenants/${tenantId}/memberships/${ownerMembership.id}/status`)
      .set('Authorization', adminToken)
      .send({ status: 'suspended', reason: 'test must be blocked' });
    expect(blocked.status).toBe(409);

    const invite = await request(app)
      .post(`/api/v1/platform/tenants/${tenantId}/memberships`)
      .set('Authorization', adminToken)
      .send({ email: `${prefix}-eve@example.test` });
    expect(invite.status).toBe(201);
    expect(invite.body.status).toBe('active');
    eveMembershipId = invite.body.membershipId;

    const suspend = await request(app)
      .patch(`/api/v1/platform/tenants/${tenantId}/memberships/${eveMembershipId}/status`)
      .set('Authorization', adminToken)
      .send({ status: 'suspended', reason: 'test suspension' });
    expect(suspend.status).toBe(200);
    const reactivate = await request(app)
      .patch(`/api/v1/platform/tenants/${tenantId}/memberships/${eveMembershipId}/status`)
      .set('Authorization', adminToken)
      .send({ status: 'active' });
    expect(reactivate.status).toBe(200);
  });

  test('inviting a new user creates a pending account server-side and supports resend', async () => {
    const invite = await request(app)
      .post(`/api/v1/platform/tenants/${tenantId}/memberships`)
      .set('Authorization', adminToken)
      .send({ email: `${prefix}-new@example.test`, fullName: 'New Member' });
    expect(invite.status).toBe(201);
    expect(invite.body.userCreated).toBe(true);
    expect(invite.body.status).toBe('pending');
    expect(JSON.stringify(invite.body)).not.toContain('hashedPassword');
    newMemberMembershipId = invite.body.membershipId;

    const user = await prisma.user.findUniqueOrThrow({ where: { email: `${prefix}-new@example.test` } });
    expect(user.isActive).toBe(false);
    expect(user.hashedPassword.length).toBeGreaterThan(20);

    const resend = await request(app)
      .post(`/api/v1/platform/tenants/${tenantId}/memberships/${newMemberMembershipId}/resend-invitation`)
      .set('Authorization', adminToken)
      .send({});
    expect(resend.status).toBe(200);
  });

  test('tenant roles: create, assign, owner role protected', async () => {
    const catalogue = await request(app).get('/api/v1/platform/tenant-permissions').set('Authorization', adminToken);
    expect(catalogue.status).toBe(200);
    expect(catalogue.body.permissions.some((p: { slug: string }) => p.slug === 'tenant.workspace.read')).toBe(true);

    const created = await request(app)
      .post(`/api/v1/platform/tenants/${tenantId}/roles`)
      .set('Authorization', adminToken)
      .send({ name: 'Editor Alfa', permissionSlugs: ['tenant.crm.read'] });
    expect(created.status).toBe(201);
    expect(created.body.slug).toBe('editor-alfa');

    const duplicate = await request(app)
      .post(`/api/v1/platform/tenants/${tenantId}/roles`)
      .set('Authorization', adminToken)
      .send({ name: 'Editor Alfa', permissionSlugs: [] });
    expect(duplicate.status).toBe(409);

    const assign = await request(app)
      .put(`/api/v1/platform/tenants/${tenantId}/memberships/${eveMembershipId}/roles/${created.body.id}`)
      .set('Authorization', adminToken)
      .send({});
    expect(assign.status).toBe(200);

    const roles = await request(app).get(`/api/v1/platform/tenants/${tenantId}/roles`).set('Authorization', adminToken);
    const ownerRole = roles.body.roles.find((r: { slug: string }) => r.slug === 'owner');
    expect(ownerRole).toBeTruthy();
    const editOwner = await request(app)
      .patch(`/api/v1/platform/tenants/${tenantId}/roles/${ownerRole.id}`)
      .set('Authorization', adminToken)
      .send({ name: 'Hacked' });
    expect(editOwner.status).toBe(409);
  });

  test('budget policies: validated creation versions and supersedes, disable lifecycle', async () => {
    const invalidLimit = await request(app)
      .post(`/api/v1/platform/tenants/${tenantId}/budget-policies`)
      .set('Authorization', adminToken)
      .send({ operation: 'ai.generate', unit: 'input_tokens', periodKind: 'monthly', limitAmount: '10.5' });
    expect(invalidLimit.status).toBe(400);
    const invalidOp = await request(app)
      .post(`/api/v1/platform/tenants/${tenantId}/budget-policies`)
      .set('Authorization', adminToken)
      .send({ operation: 'nope.nope', unit: 'input_tokens', periodKind: 'monthly', limitAmount: '100' });
    expect(invalidOp.status).toBe(400);

    const first = await request(app)
      .post(`/api/v1/platform/tenants/${tenantId}/budget-policies`)
      .set('Authorization', adminToken)
      .send({ operation: 'ai.generate', unit: 'input_tokens', periodKind: 'monthly', limitAmount: '1000' });
    expect(first.status).toBe(201);
    expect(first.body.version).toBe(1);

    const second = await request(app)
      .post(`/api/v1/platform/tenants/${tenantId}/budget-policies`)
      .set('Authorization', adminToken)
      .send({ operation: 'ai.generate', unit: 'input_tokens', periodKind: 'monthly', limitAmount: '2000' });
    expect(second.status).toBe(201);
    expect(second.body.version).toBe(2);

    const policies = await request(app).get(`/api/v1/platform/tenants/${tenantId}/budget-policies`).set('Authorization', adminToken);
    expect(policies.body.policies.find((p: { id: string }) => p.id === first.body.id).status).toBe('superseded');
    expect(policies.body.policies.find((p: { id: string }) => p.id === second.body.id).status).toBe('active');

    const disable = await request(app)
      .post(`/api/v1/platform/tenants/${tenantId}/budget-policies/${second.body.id}/disable`)
      .set('Authorization', adminToken)
      .send({});
    expect(disable.status).toBe(200);
    const disableAgain = await request(app)
      .post(`/api/v1/platform/tenants/${tenantId}/budget-policies/${second.body.id}/disable`)
      .set('Authorization', adminToken)
      .send({});
    expect(disableAgain.status).toBe(409);
  });

  test('usage and provider metadata endpoints expose no secret references', async () => {
    const usage = await request(app).get(`/api/v1/platform/usage?tenantId=${tenantId}`).set('Authorization', adminToken);
    expect(usage.status).toBe(200);
    expect(Array.isArray(usage.body.periods)).toBe(true);

    const credential = await prisma.providerCredential.create({
      data: {
        ownerScope: 'platform', providerId: 'openai', purpose: 'llm', credentialKind: 'api_key',
        createdByPrincipalKind: 'user', createdBy: adminId,
        versions: {
          create: {
            version: 1, secretBackend: 'fake', externalReference: 'fake://platform-admin/secret-do-not-leak',
            externalVersion: 1, state: 'active', correlationId: randomUUID(),
            createdByPrincipalKind: 'user', createdBy: adminId,
          },
        },
      },
    });
    const providers = await request(app).get('/api/v1/platform/provider-credentials').set('Authorization', adminToken);
    expect(providers.status).toBe(200);
    const found = providers.body.credentials.find((c: { id: string }) => c.id === credential.id);
    expect(found).toBeTruthy();
    expect(found.latestVersion.state).toBe('active');
    expect(JSON.stringify(providers.body)).not.toContain('secret-do-not-leak');
    expect(JSON.stringify(providers.body)).not.toContain('externalReference');
  });

  test('audit query returns tenant administration actions with sanitized metadata', async () => {
    const res = await request(app).get(`/api/v1/platform/audit-logs?tenantId=${tenantId}&limit=50`).set('Authorization', adminToken);
    expect(res.status).toBe(200);
    const actions = res.body.entries.map((e: { action: string }) => e.action);
    expect(actions).toContain('tenant.membership.invite');
    expect(actions).toContain('tenant.role.create');
    expect(actions).toContain('tenant.budget_policy.create');
    expect(JSON.stringify(res.body)).not.toContain('"ip"');
  });

  test('tenant lifecycle: activation, pending regression forbidden, suspension records reason', async () => {
    const activate = await request(app)
      .patch(`/api/v1/tenants/${tenantId}/status`).set('Authorization', adminToken)
      .send({ status: 'active', reason: 'test activation' });
    expect(activate.status).toBe(200);
    const backToPending = await request(app)
      .patch(`/api/v1/tenants/${tenantId}/status`).set('Authorization', adminToken)
      .send({ status: 'pending' });
    expect(backToPending.status).toBe(409);
    const suspend = await request(app)
      .patch(`/api/v1/tenants/${tenantId}/status`).set('Authorization', adminToken)
      .send({ status: 'suspended', reason: 'test suspension' });
    expect(suspend.status).toBe(200);
    const audit = await prisma.auditLog.findFirst({
      where: { targetId: tenantId, action: 'tenant.status.change' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.metadata).toMatchObject({ to: 'suspended', reason: 'test suspension' });
  });
});
