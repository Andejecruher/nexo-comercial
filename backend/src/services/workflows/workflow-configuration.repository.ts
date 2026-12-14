import { Prisma, type WorkflowDefinition, type WorkflowVersion } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import {
  requireWorkflowAccess,
  assertWorkflowConfigurationScope,
  type TenantWorkflowConfigurationScope,
} from './workflow-configuration.scope';

type Db = PrismaService | Prisma.TransactionClient;

/**
 * Phase 2.8D.1C — tenant-scoped repository for workflow configuration.
 *
 * Every method asserts a branded scope and merges `tenantId` into the predicate
 * LAST. A definition or version UUID is a filter, never an authorization: a
 * foreign UUID simply does not match and returns `null`/`0`.
 */
export class WorkflowConfigurationRepository {
  constructor(private readonly prisma: PrismaService) {}

  listDefinitions(
    scope: TenantWorkflowConfigurationScope,
    args: { take: number; cursor?: string },
  ): Promise<WorkflowDefinition[]> {
    requireWorkflowAccess(scope, 'read');
    return this.prisma.workflowDefinition.findMany({
      where: { tenantId: scope.tenantId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: args.take,
      ...(args.cursor ? { cursor: { id: args.cursor }, skip: 1 } : {}),
    });
  }

  findDefinition(
    scope: TenantWorkflowConfigurationScope,
    id: string,
  ): Promise<WorkflowDefinition | null> {
    requireWorkflowAccess(scope, 'read');
    return this.prisma.workflowDefinition.findFirst({ where: { id, tenantId: scope.tenantId } });
  }

  findDefinitionBySlug(
    scope: TenantWorkflowConfigurationScope,
    slug: string,
  ): Promise<WorkflowDefinition | null> {
    requireWorkflowAccess(scope, 'read');
    return this.prisma.workflowDefinition.findFirst({
      where: { slug, tenantId: scope.tenantId },
    });
  }

  createDefinition(
    scope: TenantWorkflowConfigurationScope,
    data: { name: string; slug: string; description: string | null },
  ): Promise<WorkflowDefinition> {
    requireWorkflowAccess(scope, 'write');
    return this.prisma.workflowDefinition.create({
      data: {
        tenantId: scope.tenantId,
        name: data.name,
        slug: data.slug,
        description: data.description,
        createdByUserId: scope.actorUserId,
      },
    });
  }

  async updateDefinition(
    scope: TenantWorkflowConfigurationScope,
    id: string,
    data: { name?: string; description?: string | null; status?: 'active' | 'inactive' },
  ): Promise<WorkflowDefinition | null> {
    requireWorkflowAccess(scope, 'write');
    const updated = await this.prisma.workflowDefinition.updateMany({
      where: { id, tenantId: scope.tenantId },
      data,
    });
    if (updated.count === 0) return null;
    return this.findDefinition(scope, id);
  }

  listVersions(
    scope: TenantWorkflowConfigurationScope,
    definitionId: string,
  ): Promise<WorkflowVersion[]> {
    requireWorkflowAccess(scope, 'read');
    return this.prisma.workflowVersion.findMany({
      where: { tenantId: scope.tenantId, definitionId },
      orderBy: { version: 'desc' },
    });
  }

  findVersion(
    scope: TenantWorkflowConfigurationScope,
    definitionId: string,
    versionId: string,
  ): Promise<WorkflowVersion | null> {
    requireWorkflowAccess(scope, 'read');
    return this.prisma.workflowVersion.findFirst({
      where: { id: versionId, definitionId, tenantId: scope.tenantId },
    });
  }

  /**
   * Serializes every publication and version allocation per definition with a
   * row lock. `MAX(version) + 1` is only safe inside this lock.
   */
  async withDefinitionLock<T>(
    scope: TenantWorkflowConfigurationScope,
    definitionId: string,
    access: 'write' | 'publish',
    fn: (tx: Prisma.TransactionClient, definition: WorkflowDefinition) => Promise<T>,
  ): Promise<T | null> {
    requireWorkflowAccess(scope, access);
    assertWorkflowConfigurationScope(scope);
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM workflow_definitions
        WHERE id = ${definitionId}::uuid AND tenant_id = ${scope.tenantId}::uuid
        FOR UPDATE`;
      if (rows.length === 0) return null;
      const definition = await tx.workflowDefinition.findUniqueOrThrow({
        where: { id: definitionId },
      });
      return fn(tx, definition);
    });
  }

  nextVersionNumber(tx: Db, definitionId: string): Promise<number> {
    return tx.workflowVersion
      .aggregate({ where: { definitionId }, _max: { version: true } })
      .then((result) => (result._max.version ?? 0) + 1);
  }

  createDraftVersion(
    tx: Prisma.TransactionClient,
    scope: TenantWorkflowConfigurationScope,
    data: {
      definitionId: string;
      version: number;
      graph: Prisma.InputJsonValue;
      inputSchema: Prisma.InputJsonValue;
      outputSchema: Prisma.InputJsonValue;
      references: Prisma.InputJsonValue;
      digest: string;
    },
  ): Promise<WorkflowVersion> {
    return tx.workflowVersion.create({
      data: {
        tenantId: scope.tenantId,
        definitionId: data.definitionId,
        version: data.version,
        graph: data.graph,
        inputSchema: data.inputSchema,
        outputSchema: data.outputSchema,
        references: data.references,
        digest: data.digest,
        createdByUserId: scope.actorUserId,
      },
    });
  }

  findVersionForUpdate(
    tx: Prisma.TransactionClient,
    scope: TenantWorkflowConfigurationScope,
    versionId: string,
  ): Promise<WorkflowVersion | null> {
    return tx.workflowVersion.findFirst({
      where: { id: versionId, tenantId: scope.tenantId },
    });
  }

  markPublished(
    tx: Prisma.TransactionClient,
    scope: TenantWorkflowConfigurationScope,
    versionId: string,
    definitionId: string,
    publishedAt: Date,
  ): Promise<number> {
    return tx.$executeRaw`
      UPDATE workflow_versions
      SET status = 'published', published_by_user_id = ${scope.actorUserId}::uuid,
        published_at = ${publishedAt}, updated_at = ${publishedAt}
      WHERE id = ${versionId}::uuid AND tenant_id = ${scope.tenantId}::uuid
        AND definition_id = ${definitionId}::uuid AND status = 'draft'`;
  }

  pointDefinitionAt(
    tx: Prisma.TransactionClient,
    scope: TenantWorkflowConfigurationScope,
    definitionId: string,
    versionId: string,
  ): Promise<number> {
    return tx.workflowDefinition.updateMany({
      where: { id: definitionId, tenantId: scope.tenantId },
      data: { publishedVersionId: versionId },
    }).then((result) => result.count);
  }
}
