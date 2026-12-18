import { runWithTenant } from '../../../src/database/tenant-context';
import { hashPassword, type SeedPrisma } from '../shared/utils';
import type { SeedTenant } from '../core/tenant.seed';

/**
 * Usuario admin del tenant de pruebas + membresía + rol scoped.
 *
 * El usuario es global (`users` no está aislado), pero `tenant_memberships` y
 * `user_roles` sí: por eso todo el bloque corre dentro de `runWithTenant`.
 */
export async function seedSuperadmin(prisma: SeedPrisma, tenant: SeedTenant): Promise<void> {
  const email = (process.env.SUPERADMIN_EMAIL ?? 'admin@nexocomercial.mx').toLowerCase().trim();
  const password = process.env.SUPERADMIN_PASSWORD;
  const fullName = process.env.SUPERADMIN_FULL_NAME ?? 'Super Administrador';

  if (!password) {
    throw new Error('SUPERADMIN_PASSWORD env var is required to seed the superadmin user.');
  }

  const superadminRole = await prisma.role.findUnique({ where: { slug: 'super-admin' } });
  if (!superadminRole) {
    throw new Error('Role super-admin not found — run seedRoles first');
  }

  const hashedPassword = await hashPassword(password);

  await runWithTenant(tenant.id, async () => {
    const user = await prisma.user.upsert({
      where: { email },
      update: { fullName, isActive: true },
      create: { email, hashedPassword, fullName, isActive: true },
      select: { id: true, email: true },
    });

    await prisma.tenantMembership.upsert({
      where: { tenantId_userId: { tenantId: tenant.id, userId: user.id } },
      update: { roleId: superadminRole.id, isOwner: true, status: 'active' },
      create: {
        tenantId: tenant.id,
        userId: user.id,
        roleId: superadminRole.id,
        isOwner: true,
        status: 'active',
      },
    });

    await prisma.userRole.upsert({
      where: {
        tenantId_userId_roleId: {
          tenantId: tenant.id,
          userId: user.id,
          roleId: superadminRole.id,
        },
      },
      update: {},
      create: { tenantId: tenant.id, userId: user.id, roleId: superadminRole.id },
    });

    // El owner del tenant es el admin principal del seed.
    await prisma.tenant.update({ where: { id: tenant.id }, data: { ownerId: user.id } });

    console.log(`✅ Superadmin ready: ${user.email} (owner of ${tenant.slug})`);
  });
  console.log('   ⚠️  Change the password in production via SUPERADMIN_PASSWORD env var');
}
