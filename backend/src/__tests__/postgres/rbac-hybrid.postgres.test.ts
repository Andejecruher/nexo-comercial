import { randomUUID } from 'crypto';
import request from 'supertest';
import { PrismaService } from '../../services/prisma.service';
import { TenantRepository } from '../../repositories/tenant.repository';
import { UserRepository } from '../../repositories/user.repository';
import { TenantProvisioningService } from '../../services/tenants/tenant-provisioning.service';
import { TenantBrandingRepository } from '../../repositories/tenant-branding.repository';
import { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import { TenantBrandingService } from '../../services/tenants/tenant-branding.service';
import { TenantService } from '../../services/tenants/tenant.service';
import { AuditService } from '../../services/audit.service';
import { createTestApp } from '../setup/test-app';
import { createRolesPermissionsRouter } from '../../routes/roles-permissions.routes';
import { RolesPermissionsService } from '../../services/roles-permissions.service';
import { AuthorizationRepository } from '../../repositories/authorization.repository';
import { signAccessToken } from '../../utils/token.util';
import { runAsSystem } from '../../database/tenant-context';

const prisma = new PrismaService();
const prefix = `rbac-${randomUUID()}`;

describe('RBAC hybrid multi-tenant (postgres)', () => {
  it('permite dos tenants crear rol vendedor sin colision y bloquea duplicado', async () => {
    const t1 = await prisma.tenant.create({
      data: { name: 'T1', slug: `${prefix}-t1`, contactEmail: 'a@test', timezone: 'UTC', currency: 'MXN', status: 'active' },
    });
    const t2 = await prisma.tenant.create({
      data: { name: 'T2', slug: `${prefix}-t2`, contactEmail: 'b@test', timezone: 'UTC', currency: 'MXN', status: 'active' },
    });
    await prisma.role.create({ data: { name: 'Vendedor', slug: 'vendedor', tenantId: t1.id, isSystem: false } });
    await prisma.role.create({ data: { name: 'Vendedor', slug: 'vendedor', tenantId: t2.id, isSystem: false } });
    await expect(
      prisma.role.create({ data: { name: 'Vendedor', slug: 'vendedor', tenantId: t1.id, isSystem: false } }),
    ).rejects.toThrow();
    await prisma.role.deleteMany({ where: { tenantId: { in: [t1.id, t2.id] } } });
    await prisma.tenant.deleteMany({ where: { id: { in: [t1.id, t2.id] } } });
  });

  it('provisioning crea roles base y owner tenant-admin', async () => {
    const repo = new TenantRepository(prisma);
    const userRepo = new UserRepository(prisma);
    const storage = { read: async () => undefined, put: async () => {}, delete: async () => {}, publicUrl: (k: string) => k, keys: () => [] } as any;
    const brandingRepo = new TenantBrandingRepository(prisma);
    const logo = new TenantLogoService(storage, brandingRepo);
    const provisioning = new TenantProvisioningService(repo, userRepo, logo);
    const result = await provisioning.provision({
      name: 'Prov Tenant',
      slug: `${prefix}-prov`,
      contactEmail: `${prefix}@test.com`,
      contactPhone: '1234567890',
      timezone: 'UTC',
      currency: 'MXN',
      ownerFullName: 'Owner',
      password: 'DemoPass123!',
      primaryColor: '#111111',
      secondaryColor: '#222222',
    });
    const tenantId = result.tenant.id;
    const ownerId = result.tenant.ownerId!;
    const roles = await prisma.role.findMany({ where: { tenantId } });
    expect(roles.map((r) => r.slug).sort()).toContain('tenant-admin');
    expect(roles.every((r) => r.tenantId === tenantId)).toBe(true);
    const userRoles = await runAsSystem(async () => prisma.userRole.findMany({ where: { tenantId, userId: ownerId } }));
    expect(userRoles.length).toBeGreaterThan(0);
    const adminRole = roles.find((r) => r.slug === 'tenant-admin')!;
    expect(userRoles.some((ur) => ur.roleId === adminRole.id)).toBe(true);
    const platformAdmin = await prisma.platformUserRole.findFirst({ where: { userId: ownerId } });
    expect(platformAdmin).toBeNull();
    await runAsSystem(async () => {
      await prisma.tenant.delete({ where: { id: tenantId } });
    });
  });

  it('platform admin puede listar roles con scope=platform sin X-Tenant-Id', async () => {
    const platformUserId = randomUUID();
    const platformEmail = `${prefix}-pa@test`;
    await prisma.user.create({ data: { id: platformUserId, email: platformEmail, hashedPassword: 'x', fullName: 'PA', isActive: true } });
    const superRole = await prisma.role.findFirst({ where: { slug: 'super-admin', tenantId: null } });
    await prisma.platformUserRole.create({ data: { userId: platformUserId, roleId: superRole!.id } });
    const token = signAccessToken({ id: platformUserId, email: platformEmail, fullName: 'PA', roles: ['SUPER_ADMIN'], isPlatformAdmin: true });

    const audit = new AuditService(prisma);
    const service = new RolesPermissionsService(new AuthorizationRepository(prisma) as any);
    const app = createTestApp((a, r) => {
      r.use('/api/v1/admin', createRolesPermissionsRouter(prisma, service as any, audit));
    });

    const res = await request(app).get('/api/v1/admin/roles?scope=platform').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.roles)).toBe(true);

    await prisma.platformUserRole.deleteMany({ where: { userId: platformUserId } });
    await prisma.user.delete({ where: { id: platformUserId } });
  });
});
