import { PrismaService } from '../services/prisma.service';
import { AppError } from '../utils/app-error';
import { crmScopeTenantId, withCrmScope, type CrmRepositoryScope } from './crm-scope';
import { TENANT_CRM_WRITE_PERMISSION_SLUG } from './tenant-membership.repository';

export class TaggingRepository {
  constructor(private readonly prisma: PrismaService) {}

  async assignTagsToCitizen(
    scope: CrmRepositoryScope,
    params: { citizenId: string; normalizedTagNames: string[] },
  ): Promise<{ assigned: string[]; skipped: string[] }> {
    return this.prisma.$transaction(async (tx) => {
      const tenantId = crmScopeTenantId(scope, TENANT_CRM_WRITE_PERMISSION_SLUG);
      const citizen = await tx.citizen.findFirst({
        where: withCrmScope(scope, TENANT_CRM_WRITE_PERMISSION_SLUG, {
          id: params.citizenId,
        }),
        select: { id: true },
      });
      if (citizen === null) throw AppError.notFound('Citizen not found');

      const existingTags = await tx.tag.findMany({
        where: withCrmScope(scope, TENANT_CRM_WRITE_PERMISSION_SLUG, {
          name: { in: params.normalizedTagNames, mode: 'insensitive' as const },
        }),
        select: { id: true, name: true },
      });
      const tagByName = new Map<string, string>(
        existingTags.map((tag) => [tag.name.toLowerCase(), tag.id]),
      );
      const missingNames = params.normalizedTagNames.filter((name) => !tagByName.has(name));

      for (const name of missingNames) {
        try {
          const created = await tx.tag.create({
            data: { name, tenantId },
            select: { id: true, name: true },
          });
          tagByName.set(created.name.toLowerCase(), created.id);
        } catch (error) {
          if ((error as { code?: string } | null)?.code !== 'P2002') throw error;
          const concurrent = await tx.tag.findFirst({
            where: withCrmScope(scope, TENANT_CRM_WRITE_PERMISSION_SLUG, {
              name: { equals: name, mode: 'insensitive' as const },
            }),
            select: { id: true, name: true },
          });
          if (concurrent === null) throw error;
          tagByName.set(concurrent.name.toLowerCase(), concurrent.id);
        }
      }

      const resolvedTagIds = params.normalizedTagNames.map((name) => {
        const id = tagByName.get(name);
        if (!id) throw new Error(`Could not resolve tag id for: ${name}`);
        return { name, id };
      });
      const alreadyAssigned = await tx.citizenTag.findMany({
        where: withCrmScope(scope, TENANT_CRM_WRITE_PERMISSION_SLUG, {
          citizenId: params.citizenId,
          tagId: { in: resolvedTagIds.map((tag) => tag.id) },
        }),
        select: { tagId: true },
      });
      const alreadyAssignedIds = new Set(alreadyAssigned.map((row) => row.tagId));
      const toAssign = resolvedTagIds.filter((tag) => !alreadyAssignedIds.has(tag.id));
      const toSkip = resolvedTagIds.filter((tag) => alreadyAssignedIds.has(tag.id));

      if (toAssign.length > 0) {
        await tx.citizenTag.createMany({
          data: toAssign.map((tag) => ({
            citizenId: params.citizenId,
            tagId: tag.id,
            tenantId,
          })),
          skipDuplicates: true,
        });
      }
      return {
        assigned: toAssign.map((tag) => tag.name),
        skipped: toSkip.map((tag) => tag.name),
      };
    });
  }
}
