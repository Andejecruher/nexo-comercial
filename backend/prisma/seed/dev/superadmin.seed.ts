import { runWithTenant } from '../../../src/database/tenant-context';
import { isDefaultCommerceRole } from '../../../src/config/commerce-permissions';
import { hashPassword, type SeedPrisma } from '../shared/utils';
import type { SeedTenant } from '../core/tenant.seed';
import { TENANT_DEFAULT_ROLES } from '../core/roles.seed';
import {
  slugsForGroup,
  slugsForModule,
  slugsForModuleActions,
} from '../core/permissions.seed';

/**
 * Seed de usuarios de plataforma y owner del tenant demo.
 *
 * - admin@nexo-comercial.com: super_admin de plataforma (platform_user_roles), sin tenant.
 * - owner@nexo-comercial.com: owner del tenant demo con rol tenant-admin.
 */
export async function seedSuperadmin(prisma: SeedPrisma, tenant: SeedTenant): Promise<void> {
  const password = process.env.SUPERADMIN_PASSWORD;
  const platformEmail = (process.env.PLATFORM_ADMIN_EMAIL ?? 'admin@nexo-comercial.com').toLowerCase().trim();
  const ownerEmail = (process.env.TENANT_OWNER_EMAIL ?? 'owner@nexo-comercial.com').toLowerCase().trim();
  const fullNamePlatform = process.env.PLATFORM_ADMIN_FULL_NAME ?? 'Administrador de Plataforma';
  const fullNameOwner = process.env.TENANT_OWNER_FULL_NAME ?? 'Owner Demo';

  if (!password) {
    throw new Error('SUPERADMIN_PASSWORD env var is required to seed the superadmin user.');
  }

  const superadminRole = await prisma.role.findFirst({ where: { slug: 'super-admin', tenantId: null } });
  if (!superadminRole) {
    throw new Error('Role super-admin not found — run seedRoles first');
  }

  const hashedPassword = await hashPassword(password);

  // Usuario de plataforma (super_admin) — sin membresía de tenant.
  const platformUser = await prisma.user.upsert({
    where: { email: platformEmail },
    update: { fullName: fullNamePlatform, isActive: true },
    create: { email: platformEmail, hashedPassword, fullName: fullNamePlatform, isActive: true },
    select: { id: true, email: true },
  });

  await prisma.platformUserRole.upsert({
    where: { userId_roleId: { userId: platformUser.id, roleId: superadminRole.id } },
    update: {},
    create: { userId: platformUser.id, roleId: superadminRole.id },
  });

  // Owner del tenant demo.
  await runWithTenant(tenant.id, async () => {
    const ownerUser = await prisma.user.upsert({
      where: { email: ownerEmail },
      update: { fullName: fullNameOwner, isActive: true },
      create: { email: ownerEmail, hashedPassword, fullName: fullNameOwner, isActive: true },
      select: { id: true, email: true },
    });

    // Crear roles base del tenant si no existen
    const existingRoles = await prisma.role.findMany({ where: { tenantId: tenant.id }, select: { id: true, slug: true } });
    const roleBySlug = new Map(existingRoles.map((r) => [r.slug, r.id]));
    for (const def of TENANT_DEFAULT_ROLES) {
      if (!roleBySlug.has(def.slug)) {
        const created = await prisma.role.create({
          data: {
            name: def.name,
            slug: def.slug,
            description: def.description,
            tenantId: tenant.id,
            isSystem: def.isSystem ?? true,
          },
          select: { id: true, slug: true },
        });
        roleBySlug.set(created.slug, created.id);
      }
    }

    // Asignar permisos TENANT/BOTH a tenant-admin y roles base (solo si no tienen)
    const tenantPermissions = await prisma.permission.findMany({
      where: { scope: { in: ['TENANT', 'BOTH'] } },
      select: { id: true, slug: true, module: true },
    });
    const permIdBySlug = new Map(tenantPermissions.map((p) => [p.slug, p.id]));

    const whatsapp = slugsForGroup('whatsapp');
    const commerce = slugsForGroup('comercio');
    const eventosView = slugsForModuleActions('eventos', ['view']);
    const coordinadorConfig = [
      ...slugsForModule('departamentos'),
      ...slugsForModule('etiquetas'),
      ...slugsForModule('analytics'),
    ];

    const matrix: Record<string, string[]> = {
      'coordinador': [...whatsapp, ...eventosView, ...coordinadorConfig, ...commerce],
      'capturista': [...slugsForModule('eventos')],
      'operador-chat': [...whatsapp],
      'lider': [...eventosView],
    };

    for (const def of TENANT_DEFAULT_ROLES) {
      const roleId = roleBySlug.get(def.slug);
      if (!roleId) continue;
      const count = await prisma.rolePermission.count({ where: { roleId } });
      let slugs: string[];
      if (count > 0) {
        // Los roles del demo ya sembrados conservan su matriz y reciben los nuevos permisos.
        slugs = isDefaultCommerceRole(def.slug) ? [...commerce] : [];
      } else if (def.slug === 'tenant-admin') {
        slugs = tenantPermissions.map((p) => p.slug);
      } else {
        slugs = matrix[def.slug] ?? [];
      }
      const rows = slugs
        .map((s) => permIdBySlug.get(s))
        .filter((x): x is string => Boolean(x))
        .map((permissionId) => ({ roleId, permissionId }));
      if (rows.length > 0) {
        await prisma.rolePermission.createMany({ data: rows, skipDuplicates: true });
      }
    }

    const adminRoleId = roleBySlug.get('tenant-admin');
    if (adminRoleId) {
      await prisma.userRole.upsert({
        where: { tenantId_userId_roleId: { tenantId: tenant.id, userId: ownerUser.id, roleId: adminRoleId } },
        update: {},
        create: { tenantId: tenant.id, userId: ownerUser.id, roleId: adminRoleId },
      });
    }

    await prisma.tenantMembership.upsert({
      where: { tenantId_userId: { tenantId: tenant.id, userId: ownerUser.id } },
      update: { isOwner: true, status: 'active', roleId: adminRoleId ?? null },
      create: {
        tenantId: tenant.id,
        userId: ownerUser.id,
        isOwner: true,
        status: 'active',
        roleId: adminRoleId ?? null,
      },
    });

    await prisma.tenant.update({ where: { id: tenant.id }, data: { ownerId: ownerUser.id } });

    console.log(`✅ Tenant owner ready: ${ownerUser.email} (tenant-admin of ${tenant.slug})`);
  });

  console.log(`✅ Platform admin ready: ${platformUser.email} (super-admin)`);
  console.log('   ⚠️  Change the password in production via SUPERADMIN_PASSWORD env var');
}
