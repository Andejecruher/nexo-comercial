import { runAsSystem } from '../../database/tenant-context';
import type { PrismaService } from '../prisma.service';

/**
 * Tenant resolution for the `/admin` Socket.IO namespace.
 *
 * A socket authenticates with the access JWT and may send `tenantId` in the
 * handshake auth. The requested tenant is accepted only with an active
 * membership; without an explicit tenant a single membership is selected
 * automatically and multiple memberships are rejected as ambiguous.
 *
 * `TenantMembership` is tenant-scoped, so every read runs inside `runAsSystem`
 * (there is no tenant context yet during the handshake).
 */

export interface AdminSocketTenantLookup {
  /** True when the user has an active membership in the tenant. */
  findMembership: (tenantId: string, userId: string) => Promise<boolean>;
  /** Active tenants of the user, ordered deterministically (at most two). */
  listMemberships: (userId: string) => Promise<string[]>;
}

export function createTenantMembershipLookup(
  prisma: Pick<PrismaService, 'tenantMembership'>,
): AdminSocketTenantLookup {
  return {
    findMembership: (tenantId, userId) =>
      runAsSystem(async () => {
        const membership = await prisma.tenantMembership.findFirst({
          where: { tenantId, userId, status: 'active' },
          select: { id: true },
        });
        return membership !== null;
      }, 'realtime:admin-socket-tenant'),
    listMemberships: (userId) =>
      runAsSystem(async () => {
        const memberships = await prisma.tenantMembership.findMany({
          where: { userId, status: 'active' },
          select: { tenantId: true },
          orderBy: { createdAt: 'asc' },
          take: 2,
        });
        return memberships.map((membership) => membership.tenantId);
      }, 'realtime:admin-socket-tenant'),
  };
}

export async function resolveAdminSocketTenant(
  lookup: AdminSocketTenantLookup,
  userId: string,
  requestedTenantId: string | undefined,
): Promise<string | undefined> {
  if (requestedTenantId !== undefined) {
    if (!(await lookup.findMembership(requestedTenantId, userId))) {
      throw new Error('Tenant access denied');
    }
    return requestedTenantId;
  }

  const memberships = await lookup.listMemberships(userId);
  if (memberships.length > 1) {
    throw new Error('Tenant required');
  }
  return memberships[0];
}
