import { Prisma } from '@prisma/client';
import { PrismaService } from '../services/prisma.service';
import { AppError } from '../utils/app-error';
import { crmScopeTenantId, withCrmScope, type CrmRepositoryScope } from './crm-scope';
import {
  TENANT_CRM_READ_PERMISSION_SLUG,
  TENANT_CRM_WRITE_PERMISSION_SLUG,
} from './tenant-membership.repository';

const READ = TENANT_CRM_READ_PERMISSION_SLUG;
const WRITE = TENANT_CRM_WRITE_PERMISSION_SLUG;

const tagSelect = {
  id: true,
  name: true,
  description: true,
  color: true,
  createdAt: true,
} as const;

export type TagRecord = Prisma.TagGetPayload<{ select: typeof tagSelect }>;

export class TagRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(params: {
    where: Prisma.TagWhereInput;
    cursor?: string;
    limit: number;
    scope: CrmRepositoryScope;
  }): Promise<TagRecord[]> {
    return this.prisma.tag.findMany({
      where: withCrmScope(params.scope, READ, params.where),
      orderBy: { id: 'asc' },
      take: params.limit + 1,
      ...(params.cursor !== undefined ? { cursor: { id: params.cursor }, skip: 1 } : {}),
      select: tagSelect,
    });
  }

  async findById(id: string, scope: CrmRepositoryScope): Promise<TagRecord | null> {
    return this.prisma.tag.findFirst({
      where: withCrmScope(scope, READ, { id }),
      select: tagSelect,
    });
  }

  async findByIdMinimal(
    id: string,
    scope: CrmRepositoryScope,
  ): Promise<{ id: string } | null> {
    return this.prisma.tag.findFirst({
      where: withCrmScope(scope, READ, { id }),
      select: { id: true },
    });
  }

  async findByNameInsensitive(
    name: string,
    scope: CrmRepositoryScope,
  ): Promise<{ id: string } | null> {
    return this.prisma.tag.findFirst({
      where: withCrmScope(scope, READ, { name: { equals: name, mode: 'insensitive' as const } }),
      select: { id: true },
    });
  }

  async findByNameInsensitiveExcludingId(
    name: string,
    excludedId: string,
    scope: CrmRepositoryScope,
  ): Promise<{ id: string } | null> {
    return this.prisma.tag.findFirst({
      where: withCrmScope(scope, READ, {
        name: { equals: name, mode: 'insensitive' as const },
        NOT: { id: excludedId },
      }),
      select: { id: true },
    });
  }

  async create(
    data: { name: string; description?: string; color?: string },
    scope: CrmRepositoryScope,
  ): Promise<TagRecord> {
    return this.prisma.tag.create({
      data: { ...data, tenantId: crmScopeTenantId(scope, WRITE) },
      select: tagSelect,
    });
  }

  async update(
    id: string,
    data: { name?: string; description?: string; color?: string },
    scope: CrmRepositoryScope,
  ): Promise<TagRecord> {
    const result = await this.prisma.tag.updateMany({
      where: withCrmScope(scope, WRITE, { id }),
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.color !== undefined ? { color: data.color } : {}),
      },
    });
    if (result.count !== 1) throw AppError.notFound('Tag not found');
    const updated = await this.findById(id, scope);
    if (updated === null) throw AppError.notFound('Tag not found');
    return updated;
  }

  async countCitizenTagUsage(tagId: string, scope: CrmRepositoryScope): Promise<number> {
    return this.prisma.citizenTag.count({ where: withCrmScope(scope, READ, { tagId }) });
  }

  async delete(id: string, scope: CrmRepositoryScope): Promise<void> {
    const result = await this.prisma.tag.deleteMany({
      where: withCrmScope(scope, WRITE, { id }),
    });
    if (result.count !== 1) throw AppError.notFound('Tag not found');
  }
}
