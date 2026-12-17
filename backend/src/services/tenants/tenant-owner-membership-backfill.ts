import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import {
  ensureTenantOwnerAccess,
  TENANT_OWNER_ROLE,
  TENANT_WORKSPACE_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';

const optionsSchema = z.strictObject({
  apply: z.boolean().optional(),
  tenantId: z.string().uuid().optional(),
  expectedOwnerId: z.string().uuid().optional(),
  after: z.string().uuid().optional(),
});

export interface OwnerBackfillOptions {
  apply?: boolean;
  tenantId?: string;
  expectedOwnerId?: string;
  after?: string;
}

interface OwnerBackfillRecord {
  tenantId: string;
  ownerId?: string;
  outcome:
    | 'unresolved_owner'
    | 'missing_membership'
    | 'missing_owner_role'
    | 'preserved'
    | 'created';
}

export interface OwnerBackfillReport {
  mode: 'dry-run' | 'apply';
  records: OwnerBackfillRecord[];
  nextCursor?: string;
}

/**
 * Only backfills the explicit existing Tenant.ownerId relationship.
 * Never assigns operational rows or creates identities. It grants only the
 * fixed tenant Owner role and never reactivates an existing membership.
 */
export class TenantOwnerMembershipBackfill {
  constructor(private readonly prisma: PrismaClient) {}

  async run(input: OwnerBackfillOptions = {}): Promise<OwnerBackfillReport> {
    const options = optionsSchema.parse(input);
    if (options.expectedOwnerId !== undefined && options.tenantId === undefined) {
      throw new Error('An owner binding requires tenantId');
    }
    if (options.apply) {
      if (
        options.tenantId === undefined ||
        options.expectedOwnerId === undefined ||
        options.after !== undefined
      ) {
        throw new Error('Apply requires tenantId and expectedOwnerId, without a cursor');
      }
      const { tenantId, expectedOwnerId } = options;
      return this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR UPDATE`;
        if (locked.length !== 1) throw new Error('Owner binding does not match');
        const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
        if (tenant.ownerId !== expectedOwnerId) throw new Error('Owner binding does not match');
        const existing = await tx.tenantMembership.findUnique({
          where: { tenantId_userId: { tenantId, userId: expectedOwnerId } },
          select: { id: true },
        });
        // Historical owners are not expanded to the Phase 7.3 allowlist by this
        // backfill. It only repairs the missing membership/role and its base
        // workspace permission; applying the policy to an existing tenant is an
        // explicit administrative decision.
        await ensureTenantOwnerAccess(tx, tenantId, expectedOwnerId, [
          TENANT_WORKSPACE_PERMISSION_SLUG,
        ]);
        if (existing !== null) {
          return {
            mode: 'apply',
            records: [{ tenantId, ownerId: expectedOwnerId, outcome: 'preserved' }],
          };
        }
        return {
          mode: 'apply',
          records: [{ tenantId, ownerId: expectedOwnerId, outcome: 'created' }],
        };
      });
    }

    const tenants = await this.prisma.tenant.findMany({
      where: {
        ...(options.tenantId !== undefined ? { id: options.tenantId } : {}),
        ...(options.after !== undefined ? { AND: [{ id: { gt: options.after } }] } : {}),
      },
      select: { id: true, ownerId: true },
      orderBy: { id: 'asc' },
      take: 101,
    });
    if (
      options.expectedOwnerId !== undefined &&
      (tenants.length !== 1 || tenants[0]?.ownerId !== options.expectedOwnerId)
    ) {
      throw new Error('Owner binding does not match');
    }
    const page = tenants.slice(0, 100);
    const records: OwnerBackfillRecord[] = [];
    for (const tenant of page) {
      if (tenant.ownerId === null) {
        records.push({ tenantId: tenant.id, outcome: 'unresolved_owner' });
        continue;
      }
      const membership = await this.prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: tenant.id, userId: tenant.ownerId } },
        select: {
          id: true,
          tenantRoles: {
            where: { tenantRole: { slug: TENANT_OWNER_ROLE.slug } },
            select: {
              tenantRole: {
                select: {
                  permissions: {
                    where: {
                      permission: {
                        slug: TENANT_WORKSPACE_PERMISSION_SLUG,
                        isActive: true,
                      },
                    },
                    select: { permissionId: true },
                  },
                },
              },
            },
          },
        },
      });
      records.push({
        tenantId: tenant.id,
        ownerId: tenant.ownerId,
        outcome:
          membership === null
            ? 'missing_membership'
            : membership.tenantRoles.some(({ tenantRole }) => tenantRole.permissions.length > 0)
              ? 'preserved'
              : 'missing_owner_role',
      });
    }
    return {
      mode: 'dry-run',
      records,
      ...(tenants.length > 100 ? { nextCursor: page[page.length - 1]?.id } : {}),
    };
  }
}
