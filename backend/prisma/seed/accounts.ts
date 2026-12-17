import type { Prisma, PrismaClient } from '@prisma/client';
import { hashPassword } from '../../src/utils/password.util';
import { demoMemberships, roles, seedId, tenantSlug, tenants, userEmail } from './dataset';
import type { TenantKey } from './dataset';
import { SeedError } from './policy';

export type Counts = { created: number; reused: number; skipped: number };
export const counts = (): Counts => ({ created: 0, reused: 0, skipped: 0 });

export function seedPassword(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value || value.length < 12 || Buffer.byteLength(value) > 72) {
    throw new SeedError(`${name} must be a local password of at least 12 characters and at most 72 bytes.`);
  }
  return value;
}

export async function seedAdmin(prisma: PrismaClient, env: NodeJS.ProcessEnv) {
  const email = env.NEXO_SEED_ADMIN_EMAIL?.toLowerCase().trim();
  if (!email || !/^[a-z0-9._+-]+@[a-z0-9.-]+\.test$/.test(email)) {
    throw new SeedError('NEXO_SEED_ADMIN_EMAIL must be a synthetic address under .test.');
  }
  const role = await prisma.role.findUnique({ where: { slug: 'super-admin' } });
  if (role?.name !== 'SUPER_ADMIN') throw new SeedError('Run the core seed before demo or scenarios.');
  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, isActive: true, userRoles: { select: { roleId: true } } },
  });
  if (existing) {
    if (
      !existing.isActive ||
      existing.userRoles.length !== 1 ||
      existing.userRoles[0]?.roleId !== role.id
    ) {
      throw new SeedError('The configured account exists but is not an active SUPER_ADMIN; it was left intact.');
    }
    return { id: existing.id, created: false };
  }
  const user = await prisma.user.create({
    data: {
      id: seedId('admin', email),
      email,
      fullName: 'Local Platform Administrator',
      hashedPassword: await hashPassword(seedPassword(env, 'NEXO_SEED_ADMIN_PASSWORD')),
      userRoles: { create: { roleId: role.id } },
    },
    select: { id: true },
  });
  return { id: user.id, created: true };
}

export async function prepareTenant(prisma: PrismaClient, key: TenantKey, env: NodeJS.ProcessEnv) {
  const tenantId = seedId('tenant', key);
  const existing = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (existing) return { tenant: existing, created: false };
  const base = tenantSlug(key);
  const slug = await prisma.tenant.findUnique({ where: { slug: base } }) ? `${base}-local` : base;
  if (await prisma.tenant.findUnique({ where: { slug } })) {
    throw new SeedError(`Both reserved slugs are in use for ${key}; existing tenants were left intact.`);
  }
  const users = await Promise.all(demoMemberships(key).map(async (member) => {
    const id = seedId('user', member.user);
    const email = userEmail(member.user);
    const existing = await prisma.user.findUnique({ where: { id } });
    if (existing) return { ...member, id, email, password: undefined };
    const variable = member.role === 'owner' ? 'NEXO_SEED_OWNER_PASSWORD' : 'NEXO_SEED_MEMBER_PASSWORD';
    return { ...member, id, email, password: await hashPassword(seedPassword(env, variable)) };
  }));
  const permissions = await prisma.permission.findMany({
    where: { module: 'tenant', isSystem: true, isActive: true },
    select: { id: true, slug: true },
  });
  const permissionIds = new Map(permissions.map(({ slug, id }) => [slug, id]));

  const tenant = await prisma.$transaction(async (tx) => {
    for (const user of users) {
      if (user.password) {
        await tx.user.create({
          data: { id: user.id, email: user.email, fullName: `Demo ${user.user}`, hashedPassword: user.password },
        });
      }
    }
    const owner = users.find((user) => user.role === 'owner')!;
    const result = await tx.tenant.create({
      data: {
        id: tenantId,
        name: tenants[key].name,
        slug,
        ownerId: owner.id,
        contactEmail: owner.email,
        timezone: 'America/Mexico_City',
        currency: 'MXN',
        legacyCommercialExempt: false,
        status: key === 'delta' ? 'suspended' : 'active',
        branding: { create: { primaryColor: tenants[key].color, secondaryColor: '#0F172A' } },
      },
    });
    for (const role of new Set(users.map((user) => user.role))) {
      await tx.tenantRole.create({
        data: { id: seedId('role', key, role), tenantId, slug: role, name: role },
      });
      await tx.tenantRolePermission.createMany({
        data: roles[role].map((permission) => {
          const permissionId = permissionIds.get(permission);
          if (!permissionId) throw new SeedError(`Missing active system permission ${permission}; run core.`);
          return { tenantId, tenantRoleId: seedId('role', key, role), permissionId };
        }),
      });
    }
    for (const user of users) {
      await createMembership(tx, key, user);
    }
    return result;
  });
  return { tenant, created: true };
}

async function createMembership(
  tx: Prisma.TransactionClient,
  key: TenantKey,
  user: ReturnType<typeof demoMemberships>[number] & { id: string },
) {
  const tenantId = seedId('tenant', key);
  const membershipId = seedId('membership', key, user.user);
  await tx.tenantMembership.create({
    data: {
      id: membershipId, tenantId, userId: user.id,
      status: user.suspended ? 'suspended' : 'active',
      joinedAt: new Date(),
    },
  });
  await tx.tenantMembershipRole.create({
    data: { tenantId, membershipId, tenantRoleId: seedId('role', key, user.role) },
  });
}
