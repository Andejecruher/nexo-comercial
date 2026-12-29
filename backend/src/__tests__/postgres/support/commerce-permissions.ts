import type { PrismaClient } from '@prisma/client';
import { COMMERCE_PERMISSION_CATALOG } from '../../../config/commerce-permissions';

export async function grantTestCommercePermissions(
  prisma: PrismaClient,
  tenantId: string,
  userId: string,
  slugs: readonly string[],
): Promise<void> {
  await prisma.permission.createMany({ data: COMMERCE_PERMISSION_CATALOG, skipDuplicates: true });
  const permissions = await prisma.permission.findMany({ where: { slug: { in: [...slugs] } } });
  const role =
    (await prisma.role.findFirst({ where: { tenantId, slug: 'coordinador' } })) ??
    (await prisma.role.create({ data: { name: 'COORDINADOR', slug: 'coordinador', tenantId } }));
  await prisma.rolePermission.createMany({
    data: permissions.map(({ id }) => ({ roleId: role.id, permissionId: id })),
    skipDuplicates: true,
  });
  await prisma.userRole.createMany({
    data: { userId, tenantId, roleId: role.id },
    skipDuplicates: true,
  });
}
