import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';

import { SaasError } from './errors';
import type { Principal } from './identity';

export interface TenantContext extends Principal {
  readonly tenantId: string;
  readonly membershipId: string;
  readonly requestId: string;
}

export function runInTenant<T>(
  prisma: PrismaClient,
  principal: Principal,
  header: string | undefined,
  requestId: string,
  permission: string | undefined,
  work: (transaction: Prisma.TransactionClient, context: TenantContext) => Promise<T>,
): Promise<T> {
  const tenantId = z.uuid().parse(header);
  return prisma.$transaction(async (transaction) => {
    const [membership] = await transaction.$queryRaw<{ id: string }[]>`
      SELECT id FROM saas.resolve_membership(${principal.userId}::uuid, ${principal.sessionId}::uuid, ${tenantId}::uuid)
      AS membership(id) WHERE id IS NOT NULL
    `;
    if (!membership) throw new SaasError(403, 'tenant_access_denied');
    await transaction.$queryRaw`
      SELECT set_config('nexo.tenant_id', ${tenantId}, true), set_config('nexo.user_id', ${principal.userId}, true),
        set_config('nexo.session_id', ${principal.sessionId}, true), set_config('nexo.membership_id', ${membership.id}, true),
        set_config('nexo.request_id', ${requestId}, true)
    `;
    if (permission) {
      const [check] = await transaction.$queryRaw<{ allowed: boolean }[]>`
        SELECT saas.authorized(${tenantId}::uuid, ${permission}) AS allowed
      `;
      if (!check?.allowed) throw new SaasError(403, 'permission_or_module_unavailable');
    }
    return work(
      transaction,
      Object.freeze({ ...principal, tenantId, membershipId: membership.id, requestId }),
    );
  });
}
