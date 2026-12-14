import { Prisma, type WorkflowDefinition, type WorkflowVersion } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import { AppError } from '../../utils/app-error';
import { isInternalAiToolHandlerKey } from '../../ai/tools/internal-tool.catalog';
import {
  declaredInputMatchesStart,
  validateSchemaObject,
  validateWorkflowGraph,
  workflowDigest,
  type WorkflowReferences,
} from './workflow-graph.validator';
import { WorkflowConfigurationRepository } from './workflow-configuration.repository';
import type { TenantWorkflowConfigurationScope } from './workflow-configuration.scope';

/**
 * Phase 2.8D.1C/D — workflow configuration service.
 *
 * It validates configuration and owns publication semantics. It never creates a
 * workflow execution, never resolves a runtime handler and never enables a
 * trigger. A published version is a frozen declaration, not a runnable process.
 */

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;

export interface WorkflowDefinitionDto {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  status: 'active' | 'inactive';
  publishedVersionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowVersionDto {
  id: string;
  definitionId: string;
  version: number;
  status: 'draft' | 'published';
  graph: unknown;
  inputSchema: unknown;
  outputSchema: unknown;
  references: unknown;
  digest: string;
  publishedAt: string | null;
  createdAt: string;
}

function definitionDto(definition: WorkflowDefinition): WorkflowDefinitionDto {
  return {
    id: definition.id,
    name: definition.name,
    slug: definition.slug,
    description: definition.description,
    status: definition.status === 'inactive' ? 'inactive' : 'active',
    publishedVersionId: definition.publishedVersionId,
    createdAt: definition.createdAt.toISOString(),
    updatedAt: definition.updatedAt.toISOString(),
  };
}

function versionDto(version: WorkflowVersion): WorkflowVersionDto {
  return {
    id: version.id,
    definitionId: version.definitionId,
    version: version.version,
    status: version.status === 'published' ? 'published' : 'draft',
    graph: version.graph,
    inputSchema: version.inputSchema,
    outputSchema: version.outputSchema,
    references: version.references,
    digest: version.digest,
    publishedAt: version.publishedAt ? version.publishedAt.toISOString() : null,
    createdAt: version.createdAt.toISOString(),
  };
}

const notFound = (): AppError => new AppError('Workflow not found', 404, 'WORKFLOW_NOT_FOUND');
const versionNotFound = (): AppError =>
  new AppError('Workflow version not found', 404, 'WORKFLOW_VERSION_NOT_FOUND');
const graphInvalid = (issues: string[]): AppError =>
  new AppError('Workflow graph is invalid', 400, 'WORKFLOW_GRAPH_INVALID', { issues });
const referenceInvalid = (issues: string[]): AppError =>
  new AppError('Workflow references are invalid', 400, 'WORKFLOW_REFERENCE_INVALID', { issues });
const versionConflict = (): AppError =>
  new AppError('Workflow version conflicts with an existing publication', 409, 'WORKFLOW_VERSION_CONFLICT');

export interface CreateVersionInput {
  graph: unknown;
  inputSchema: unknown;
  outputSchema: unknown;
}

export class WorkflowConfigurationService {
  private readonly repo: WorkflowConfigurationRepository;

  constructor(prisma: PrismaService) {
    this.repo = new WorkflowConfigurationRepository(prisma);
  }

  async listDefinitions(
    scope: TenantWorkflowConfigurationScope,
    limit = 50,
  ): Promise<WorkflowDefinitionDto[]> {
    const rows = await this.repo.listDefinitions(scope, {
      take: Math.min(Math.max(limit, 1), 100),
    });
    return rows.map(definitionDto);
  }

  async getDefinition(
    scope: TenantWorkflowConfigurationScope,
    id: string,
  ): Promise<WorkflowDefinitionDto> {
    const definition = await this.repo.findDefinition(scope, id);
    if (!definition) throw notFound();
    return definitionDto(definition);
  }

  async createDefinition(
    scope: TenantWorkflowConfigurationScope,
    input: { name: string; slug: string; description?: string | null },
  ): Promise<WorkflowDefinitionDto> {
    const name = input.name.trim();
    if (name.length < 1 || name.length > 150) {
      throw new AppError('Workflow name is invalid', 400, 'WORKFLOW_NAME_INVALID');
    }
    if (!SLUG_RE.test(input.slug)) {
      throw new AppError('Workflow slug is invalid', 400, 'WORKFLOW_SLUG_INVALID');
    }
    const existing = await this.repo.findDefinitionBySlug(scope, input.slug);
    if (existing) {
      throw new AppError('Workflow slug is already used', 409, 'WORKFLOW_SLUG_TAKEN');
    }
    try {
      const created = await this.repo.createDefinition(scope, {
        name,
        slug: input.slug,
        description: input.description?.trim() || null,
      });
      return definitionDto(created);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppError('Workflow slug is already used', 409, 'WORKFLOW_SLUG_TAKEN');
      }
      throw error;
    }
  }

  async updateDefinition(
    scope: TenantWorkflowConfigurationScope,
    id: string,
    input: { name?: string; description?: string | null; status?: 'active' | 'inactive' },
  ): Promise<WorkflowDefinitionDto> {
    if (input.name !== undefined && (input.name.trim().length < 1 || input.name.trim().length > 150)) {
      throw new AppError('Workflow name is invalid', 400, 'WORKFLOW_NAME_INVALID');
    }
    const updated = await this.repo.updateDefinition(scope, id, {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.description !== undefined
        ? { description: input.description?.trim() || null }
        : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    });
    if (!updated) throw notFound();
    return definitionDto(updated);
  }

  async deactivateDefinition(
    scope: TenantWorkflowConfigurationScope,
    id: string,
  ): Promise<WorkflowDefinitionDto> {
    const updated = await this.repo.updateDefinition(scope, id, { status: 'inactive' });
    if (!updated) throw notFound();
    return definitionDto(updated);
  }

  async listVersions(
    scope: TenantWorkflowConfigurationScope,
    definitionId: string,
  ): Promise<WorkflowVersionDto[]> {
    const definition = await this.repo.findDefinition(scope, definitionId);
    if (!definition) throw notFound();
    const rows = await this.repo.listVersions(scope, definitionId);
    return rows.map(versionDto);
  }

  async getVersion(
    scope: TenantWorkflowConfigurationScope,
    definitionId: string,
    versionId: string,
  ): Promise<WorkflowVersionDto> {
    const version = await this.repo.findVersion(scope, definitionId, versionId);
    if (!version) throw versionNotFound();
    return versionDto(version);
  }

  /**
   * Creates a new draft version with the next number, serialized per definition.
   * The draft content is validated at creation; publication revalidates it
   * against live ownership.
   */
  async createVersion(
    scope: TenantWorkflowConfigurationScope,
    definitionId: string,
    input: CreateVersionInput,
  ): Promise<WorkflowVersionDto> {
    const validation = validateWorkflowGraph(input.graph);
    if (!validation.ok) throw graphInvalid(validation.issues);
    if (!declaredInputMatchesStart(validation.graph, input.inputSchema)) {
      throw graphInvalid(['inputSchema must match the entry validate_input step schema']);
    }
    const schemaIssues: string[] = [];
    validateSchemaObject(input.outputSchema, 'outputSchema', schemaIssues);
    if (schemaIssues.length > 0) throw graphInvalid(schemaIssues);

    const references = validation.references;
    const digest = workflowDigest({
      graph: validation.graph,
      inputSchema: input.inputSchema,
      outputSchema: input.outputSchema,
      references,
    });

    const created = await this.repo.withDefinitionLock(scope, definitionId, 'write', async (tx, definition) => {
      if (definition.status !== 'active') {
        throw new AppError('Workflow definition is inactive', 409, 'WORKFLOW_INACTIVE');
      }
      const draftIssues = await this.validateReferences(tx, scope.tenantId, references, false);
      if (draftIssues.length > 0) throw referenceInvalid(draftIssues);
      const version = await this.repo.nextVersionNumber(tx, definitionId);
      return this.repo.createDraftVersion(tx, scope, {
        definitionId,
        version,
        graph: validation.graph as unknown as Prisma.InputJsonValue,
        inputSchema: input.inputSchema as Prisma.InputJsonValue,
        outputSchema: input.outputSchema as Prisma.InputJsonValue,
        references: references as unknown as Prisma.InputJsonValue,
        digest,
      });
    });
    if (!created) throw notFound();
    return versionDto(created);
  }

  /**
   * Publishes a draft. Both the definition row and the version are locked, so
   * two concurrent publications cannot produce inconsistent numbering or a
   * partially published version.
   */
  async publishVersion(
    scope: TenantWorkflowConfigurationScope,
    definitionId: string,
    versionId: string,
  ): Promise<WorkflowVersionDto> {
    const result = await this.repo.withDefinitionLock(scope, definitionId, 'publish', async (tx, definition) => {
      const version = await this.repo.findVersionForUpdate(tx, scope, versionId);
      if (!version || version.definitionId !== definition.id) throw versionNotFound();
      if (version.status === 'published') return { version, replay: true };
      if (definition.status !== 'active') {
        throw new AppError('Workflow definition is inactive', 409, 'WORKFLOW_INACTIVE');
      }

      const validation = validateWorkflowGraph(version.graph);
      if (!validation.ok) throw graphInvalid(validation.issues);
      if (!declaredInputMatchesStart(validation.graph, version.inputSchema)) {
        throw graphInvalid(['inputSchema does not match the entry validate_input step schema']);
      }
      const schemaIssues: string[] = [];
      validateSchemaObject(version.outputSchema, 'outputSchema', schemaIssues);
      if (schemaIssues.length > 0) throw graphInvalid(schemaIssues);

      const references = validation.references;
      const liveIssues = await this.validateReferences(tx, scope.tenantId, references, true);
      if (liveIssues.length > 0) throw referenceInvalid(liveIssues);

      const digest = workflowDigest({
        graph: validation.graph,
        inputSchema: version.inputSchema,
        outputSchema: version.outputSchema,
        references,
      });
      if (digest !== version.digest) throw versionConflict();

      const now = new Date();
      const published = await this.repo.markPublished(
        tx,
        scope,
        versionId,
        definition.id,
        now,
      );
      if (published !== 1) throw versionConflict();
      await this.repo.pointDefinitionAt(tx, scope, definition.id, versionId);
      const stored = await tx.workflowVersion.findUniqueOrThrow({ where: { id: versionId } });
      return { version: stored, replay: false };
    });
    if (!result) throw notFound();
    return versionDto(result.version);
  }

  /**
   * Validates every configured reference against the tenant. At draft time the
   * requirement is ownership and coherence; at publication time it also demands
   * that the resource is currently active and the tool is a known internal
   * handler bound to an active topic of the configured agent.
   *
   * A valid reference is not an execution grant: the runtime revalidates it.
   */
  private async validateReferences(
    tx: Prisma.TransactionClient,
    tenantId: string,
    references: WorkflowReferences,
    requireActive: boolean,
  ): Promise<string[]> {
    const issues: string[] = [];
    const activeAgent = requireActive ? Prisma.sql`AND a.is_active` : Prisma.empty;
    const activeTopic = requireActive ? Prisma.sql`AND t.is_active` : Prisma.empty;
    const activePrompt = requireActive ? Prisma.sql`AND p.is_active` : Prisma.empty;
    const activeTool = requireActive ? Prisma.sql`AND tool.is_active AND b.is_active` : Prisma.empty;

    for (const agentId of references.agentIds) {
      const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT TRUE AS ok
        FROM ai_agents a
        JOIN ai_agent_topics at ON at.agent_id = a.id AND at.is_active
        JOIN ai_topics t ON t.id = at.topic_id AND t.tenant_id = ${tenantId}::uuid
          AND t.owner_scope = 'tenant' ${activeTopic}
        JOIN ai_prompts p ON p.tenant_id = ${tenantId}::uuid AND p.owner_scope = 'tenant'
          ${activePrompt}
          AND (p.id = at.prompt_id OR p.id = t.system_prompt_id)
        WHERE a.id = ${agentId}::uuid AND a.tenant_id = ${tenantId}::uuid
          AND a.owner_scope = 'tenant' ${activeAgent}
        LIMIT 1`;
      if (!row) {
        issues.push(`agent ${agentId} is not an active tenant-owned agent with topics`);
      }
    }

    for (const topicId of references.topicIds) {
      const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT TRUE AS ok FROM ai_topics t
        WHERE t.id = ${topicId}::uuid AND t.tenant_id = ${tenantId}::uuid
          AND t.owner_scope = 'tenant' ${activeTopic}
        LIMIT 1`;
      if (!row) issues.push(`topic ${topicId} is not an active tenant-owned topic`);
    }

    for (const promptId of references.promptIds) {
      const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT TRUE AS ok FROM ai_prompts p
        WHERE p.id = ${promptId}::uuid AND p.tenant_id = ${tenantId}::uuid
          AND p.owner_scope = 'tenant' ${activePrompt}
        LIMIT 1`;
      if (!row) issues.push(`prompt ${promptId} is not an active tenant-owned prompt`);
    }

    for (const toolId of references.toolIds) {
      const [row] = await tx.$queryRaw<
        { internalKey: string | null; kind: string; ownerScope: string; tenantId: string | null }[]
      >`
        SELECT tool.internal_key AS "internalKey", tool.kind::text AS kind,
          tool.owner_scope::text AS "ownerScope", tool.tenant_id AS "tenantId"
        FROM ai_tools tool
        JOIN ai_topic_tools b ON b.tool_id = tool.id
        JOIN ai_agent_topics at ON at.topic_id = b.topic_id AND at.is_active
        JOIN ai_agents a ON a.id = at.agent_id AND a.tenant_id = ${tenantId}::uuid
        WHERE tool.id = ${toolId}::uuid AND tool.tenant_id = ${tenantId}::uuid
          ${activeTool}
        LIMIT 1`;
      if (!row) {
        issues.push(`tool ${toolId} is not bound to an active tenant topic`);
        continue;
      }
      if (row.ownerScope !== 'tenant' || row.tenantId !== tenantId) {
        issues.push(`tool ${toolId} is not tenant-owned`);
        continue;
      }
      if (row.kind !== 'internal') {
        issues.push(`tool ${toolId} is not an internal tool (external tools are blocked)`);
        continue;
      }
      if (!isInternalAiToolHandlerKey(row.internalKey)) {
        issues.push(`tool ${toolId} is not part of the approved internal handler catalogue`);
      }
    }

    return issues;
  }
}
