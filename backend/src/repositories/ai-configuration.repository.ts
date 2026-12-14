/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { PrismaService } from '../services/prisma.service';
import type { Prisma } from '@prisma/client';
import { enqueueAuthorizationInvalidation } from '../services/authorization/authorization-invalidation.service';
import { AppError } from '../utils/app-error';
import {
  assertAiConfigurationScope,
  aiConfigurationOwnerData,
  aiConfigurationOwnerFilter,
  requireAiConfigurationWrite,
  withAiConfigurationOwner,
  type AiConfigurationRepositoryScope,
} from './ai-configuration-scope';

export interface AgentTopicAssignment {
  topicId: string;
  promptId: string;
  priority: number;
  isDefault: boolean;
}

/**
 * Every AI configuration query goes through this repository and requires an
 * explicit owner scope. A raw UUID never selects a row: the owner predicate is
 * merged last and can never be overridden by a caller filter.
 */
export class AiConfigurationRepository {
  constructor(private readonly prisma: PrismaService) {}

  private lineOwnerFilter(
    scope: AiConfigurationRepositoryScope,
  ): { tenantId: string | null } {
    assertAiConfigurationScope(scope);
    if (scope.kind === 'tenant') {
      return { tenantId: scope.context.tenantId };
    }
    if (scope.kind === 'platform-historical') {
      return { tenantId: null };
    }
    throw AppError.forbidden('The platform catalogue does not own communication lines');
  }

  // ── Agents ────────────────────────────────────────────────────────────────

  findAgents(
    scope: AiConfigurationRepositoryScope,
    args: Omit<Prisma.AiAgentFindManyArgs, 'where'> & { where?: Prisma.AiAgentWhereInput },
  ) {
    return this.prisma.aiAgent.findMany({
      ...args,
      where: withAiConfigurationOwner(scope, args.where ?? {}),
    });
  }

  findAgentById(scope: AiConfigurationRepositoryScope, id: string) {
    return this.prisma.aiAgent.findFirst({
      where: withAiConfigurationOwner(scope, { id }),
    });
  }

  findAgentBySlug(scope: AiConfigurationRepositoryScope, slug: string) {
    return this.prisma.aiAgent.findFirst({
      where: withAiConfigurationOwner(scope, { slug }),
    });
  }

  createAgent(scope: AiConfigurationRepositoryScope, data: Record<string, unknown>) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiAgent.create({
      data: { ...data, ...aiConfigurationOwnerData(scope) } as Prisma.AiAgentUncheckedCreateInput,
    });
  }

  updateAgentById(
    scope: AiConfigurationRepositoryScope,
    id: string,
    data: Record<string, unknown>,
  ) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiAgent.update({
      where: { id },
      data: data as Prisma.AiAgentUncheckedUpdateInput,
    });
  }

  deactivateAgent(scope: AiConfigurationRepositoryScope, id: string) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiAgent.update({ where: { id }, data: { isActive: false } });
  }

  findLinesByAgentId(scope: AiConfigurationRepositoryScope, agentId: string) {
    return this.prisma.communicationLine.findMany({
      where: { ...this.lineOwnerFilter(scope), OR: [{ agentId }, { agentId: null, aiAgentId: agentId }] },
      orderBy: { createdAt: 'desc' },
    });
  }

  findAgentTopics(scope: AiConfigurationRepositoryScope, agentId: string) {
    return this.prisma.aiAgentTopic.findMany({
      where: { agentId, isActive: true, agent: aiConfigurationOwnerFilter(scope) },
      include: { topic: { include: { systemPrompt: true } }, prompt: true },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });
  }

  replaceAgentTopics(
    scope: AiConfigurationRepositoryScope,
    agentId: string,
    assignments: AgentTopicAssignment[],
  ) {
    requireAiConfigurationWrite(scope);
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // Serialize complete replacements per agent so concurrent saves cannot leave two defaults.
      const agents = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM ai_agents WHERE id = ${agentId}::uuid FOR UPDATE`;
      if (agents.length === 0) {
        throw AppError.notFound('Agente no encontrado');
      }
      const owner = aiConfigurationOwnerFilter(scope);
      const ownedAgent = await tx.aiAgent.count({ where: { id: agentId, ...owner } });
      if (ownedAgent === 0) throw AppError.notFound('Agente no encontrado');

      // Validate the complete configuration before changing any runtime links.
      for (const assignment of assignments) {
        const topic = await tx.aiTopic.findFirst({
          where: { id: assignment.topicId, ...owner },
        });
        const prompt = await tx.aiPrompt.findFirst({
          where: { id: assignment.promptId, ...owner },
        });
        if (!topic?.isActive) throw AppError.badRequest('El tópico no existe o está inactivo');
        if (!prompt?.isActive) throw AppError.badRequest('El prompt no existe o está inactivo');
        if (prompt.topicId && prompt.topicId !== topic.id) {
          throw AppError.badRequest('El prompt pertenece a otro tópico');
        }
        if (prompt.type === 'tool') {
          throw AppError.badRequest('Selecciona un prompt de conversación, no de herramienta');
        }
      }
      await tx.aiAgentTopic.updateMany({
        where: { agentId, topicId: { notIn: assignments.map((item) => item.topicId) } },
        data: { isActive: false, isDefault: false },
      });
      for (const assignment of assignments) {
        await tx.aiAgentTopic.upsert({
          where: { agentId_topicId: { agentId, topicId: assignment.topicId } },
          create: { agentId, ...assignment, isActive: true },
          update: { ...assignment, isActive: true },
        });
      }
      return tx.aiAgentTopic.findMany({
        where: { agentId, isActive: true },
        include: { topic: { include: { systemPrompt: true } }, prompt: true },
        orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      });
    });
  }

  findActiveTopicsWithToolsAndPrompt(scope: AiConfigurationRepositoryScope) {
    return this.prisma.aiTopic.findMany({
      where: withAiConfigurationOwner(scope, { isActive: true }),
      include: {
        tools: {
          include: { tool: true },
          where: { isActive: true },
          orderBy: { sortOrder: 'asc' },
        },
        systemPrompt: true,
      },
      orderBy: { name: 'asc' },
    });
  }

  findActiveTools(scope: AiConfigurationRepositoryScope) {
    return this.prisma.aiTool.findMany({
      where: withAiConfigurationOwner(scope, { isActive: true }),
      orderBy: { name: 'asc' },
    });
  }

  findActivePromptsWithTopic(scope: AiConfigurationRepositoryScope) {
    return this.prisma.aiPrompt.findMany({
      where: withAiConfigurationOwner(scope, { isActive: true }),
      include: { topic: { select: { id: true, name: true, slug: true } } },
      orderBy: [{ topicId: 'asc' }, { version: 'desc' }],
    });
  }

  // ── Tools ─────────────────────────────────────────────────────────────────

  findTools(
    scope: AiConfigurationRepositoryScope,
    args: Omit<Prisma.AiToolFindManyArgs, 'where'> & { where?: Prisma.AiToolWhereInput },
  ) {
    return this.prisma.aiTool.findMany({
      ...args,
      where: withAiConfigurationOwner(scope, args.where ?? {}),
    });
  }

  findToolById(scope: AiConfigurationRepositoryScope, id: string) {
    return this.prisma.aiTool.findFirst({
      where: withAiConfigurationOwner(scope, { id }),
    });
  }

  /** A tenant topic may reference its own tools or an explicit platform catalogue definition. */
  findBindableTool(scope: AiConfigurationRepositoryScope, id: string) {
    assertAiConfigurationScope(scope);
    const owner = aiConfigurationOwnerFilter(scope);
    const where: Prisma.AiToolWhereInput =
      scope.kind === 'tenant'
        ? { id, OR: [owner, { ownerScope: 'platform_catalog' }] }
        : { id, ...owner };
    return this.prisma.aiTool.findFirst({ where });
  }

  findToolByName(scope: AiConfigurationRepositoryScope, name: string) {
    return this.prisma.aiTool.findFirst({
      where: withAiConfigurationOwner(scope, { name }),
    });
  }

  createTool(scope: AiConfigurationRepositoryScope, data: Record<string, unknown>) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiTool.create({
      data: { ...data, ...aiConfigurationOwnerData(scope) } as Prisma.AiToolUncheckedCreateInput,
    });
  }

  updateToolById(
    scope: AiConfigurationRepositoryScope,
    id: string,
    data: Record<string, unknown>,
  ) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiTool.update({
      where: { id },
      data: data as Prisma.AiToolUncheckedUpdateInput,
    });
  }

  deactivateTool(scope: AiConfigurationRepositoryScope, id: string) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiTool.update({ where: { id }, data: { isActive: false } });
  }

  // ── Topics ────────────────────────────────────────────────────────────────

  findTopics(
    scope: AiConfigurationRepositoryScope,
    args: Omit<Prisma.AiTopicFindManyArgs, 'where'> & { where?: Prisma.AiTopicWhereInput },
  ) {
    return this.prisma.aiTopic.findMany({
      ...args,
      where: withAiConfigurationOwner(scope, args.where ?? {}),
    });
  }

  findTopicByIdWithIncludes(scope: AiConfigurationRepositoryScope, id: string) {
    return this.prisma.aiTopic.findFirst({
      where: withAiConfigurationOwner(scope, { id }),
      include: {
        tools: {
          include: { tool: true },
          where: { isActive: true },
          orderBy: { sortOrder: 'asc' },
        },
        systemPrompt: true,
      },
    });
  }

  findTopicById(scope: AiConfigurationRepositoryScope, id: string) {
    return this.prisma.aiTopic.findFirst({
      where: withAiConfigurationOwner(scope, { id }),
    });
  }

  findTopicBySlug(scope: AiConfigurationRepositoryScope, slug: string) {
    return this.prisma.aiTopic.findFirst({
      where: withAiConfigurationOwner(scope, { slug }),
    });
  }

  createTopic(scope: AiConfigurationRepositoryScope, data: Record<string, unknown>) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiTopic.create({
      data: { ...data, ...aiConfigurationOwnerData(scope) } as Prisma.AiTopicUncheckedCreateInput,
      include: {
        tools: {
          include: { tool: true },
          where: { isActive: true },
          orderBy: { sortOrder: 'asc' },
        },
        systemPrompt: true,
      },
    });
  }

  updateTopicById(
    scope: AiConfigurationRepositoryScope,
    id: string,
    data: Record<string, unknown>,
  ) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiTopic.update({
      where: { id },
      data: data as Prisma.AiTopicUncheckedUpdateInput,
      include: {
        tools: {
          include: { tool: true },
          where: { isActive: true },
          orderBy: { sortOrder: 'asc' },
        },
        systemPrompt: true,
      },
    });
  }

  deactivateTopic(scope: AiConfigurationRepositoryScope, id: string) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiTopic.update({ where: { id }, data: { isActive: false } });
  }

  clearTopicTools(scope: AiConfigurationRepositoryScope, topicId: string) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiTopicTool.deleteMany({ where: { topicId } });
  }

  addTopicTools(
    scope: AiConfigurationRepositoryScope,
    topicId: string,
    toolIds: string[],
  ) {
    requireAiConfigurationWrite(scope);
    if (toolIds.length === 0) {
      return Promise.resolve({ count: 0 });
    }
    return this.prisma.aiTopicTool.createMany({
      data: toolIds.map((toolId, idx) => ({
        topicId,
        toolId,
        sortOrder: (idx + 1) * 10,
      })),
    });
  }

  // ── Prompts ───────────────────────────────────────────────────────────────

  findPrompts(
    scope: AiConfigurationRepositoryScope,
    args: Omit<Prisma.AiPromptFindManyArgs, 'where'> & { where?: Prisma.AiPromptWhereInput },
  ) {
    return this.prisma.aiPrompt.findMany({
      ...args,
      where: withAiConfigurationOwner(scope, args.where ?? {}),
    });
  }

  findPromptByIdWithTopic(scope: AiConfigurationRepositoryScope, id: string) {
    return this.prisma.aiPrompt.findFirst({
      where: withAiConfigurationOwner(scope, { id }),
      include: { topic: { select: { id: true, name: true, slug: true } } },
    });
  }

  findPromptById(scope: AiConfigurationRepositoryScope, id: string) {
    return this.prisma.aiPrompt.findFirst({
      where: withAiConfigurationOwner(scope, { id }),
    });
  }

  findMaxPromptVersion(scope: AiConfigurationRepositoryScope, topicId: string | null) {
    return this.prisma.aiPrompt.findFirst({
      where: withAiConfigurationOwner(scope, { topicId }),
      orderBy: { version: 'desc' },
      select: { version: true },
    });
  }

  createPrompt(scope: AiConfigurationRepositoryScope, data: Record<string, unknown>) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiPrompt.create({
      data: { ...data, ...aiConfigurationOwnerData(scope) } as Prisma.AiPromptUncheckedCreateInput,
      include: { topic: { select: { id: true, name: true, slug: true } } },
    });
  }

  updatePromptById(
    scope: AiConfigurationRepositoryScope,
    id: string,
    data: Record<string, unknown>,
  ) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiPrompt.update({
      where: { id },
      data: data as Prisma.AiPromptUncheckedUpdateInput,
      include: { topic: { select: { id: true, name: true, slug: true } } },
    });
  }

  deactivatePrompt(scope: AiConfigurationRepositoryScope, id: string) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiPrompt.update({ where: { id }, data: { isActive: false } });
  }

  deactivateOtherActivePrompts(
    scope: AiConfigurationRepositoryScope,
    params: { topicId: string; type: string; excludeId: string },
  ) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiPrompt.updateMany({
      where: {
        topicId: params.topicId,
        type: params.type as any,
        isActive: true,
        id: { not: params.excludeId },
      },
      data: { isActive: false },
    });
  }

  activatePromptById(scope: AiConfigurationRepositoryScope, id: string) {
    requireAiConfigurationWrite(scope);
    return this.prisma.aiPrompt.update({
      where: { id },
      data: { isActive: true },
      include: { topic: { select: { id: true, name: true, slug: true } } },
    });
  }

  // ── Lines ─────────────────────────────────────────────────────────────────

  findLines(
    scope: AiConfigurationRepositoryScope,
    args: Omit<Prisma.CommunicationLineFindManyArgs, 'where'> & {
      where?: Prisma.CommunicationLineWhereInput;
    },
  ) {
    return this.prisma.communicationLine.findMany({
      ...args,
      where: { ...(args.where ?? {}), ...this.lineOwnerFilter(scope) },
    });
  }

  findLineByIdWithAgent(scope: AiConfigurationRepositoryScope, id: string) {
    return this.prisma.communicationLine.findFirst({
      where: { id, ...this.lineOwnerFilter(scope) },
      include: { agent: true },
    });
  }

  findLineById(scope: AiConfigurationRepositoryScope, id: string) {
    return this.prisma.communicationLine.findFirst({
      where: { id, ...this.lineOwnerFilter(scope) },
    });
  }

  findLineByChannelAndExternalIdentifier(
    scope: AiConfigurationRepositoryScope,
    channel: string,
    externalIdentifier: string,
  ) {
    return this.prisma.communicationLine.findFirst({
      where: {
        ...this.lineOwnerFilter(scope),
        channel: channel as any,
        externalIdentifier,
      },
    });
  }

  findLineConflictByChannelAndExternalIdentifier(
    scope: AiConfigurationRepositoryScope,
    params: { channel: string; externalIdentifier: string; excludeId: string },
  ) {
    return this.prisma.communicationLine.findFirst({
      where: {
        ...this.lineOwnerFilter(scope),
        channel: params.channel as any,
        externalIdentifier: params.externalIdentifier,
        id: { not: params.excludeId },
      },
    });
  }

  /** Historical platform administration only: it can never create a tenant line. */
  createLine(scope: AiConfigurationRepositoryScope, data: Record<string, unknown>) {
    requireAiConfigurationWrite(scope);
    if (scope.kind !== 'platform-historical') {
      throw AppError.forbidden('Line creation is not part of AI configuration administration');
    }
    return this.prisma.$transaction(async (tx) => {
      const line = await (tx.communicationLine as any).create({
        data: { ...data, tenantId: null },
        include: { agent: true },
      });
      await enqueueAuthorizationInvalidation(tx, {
        subject: 'line',
        subjectId: String(line.id),
        reason: 'line.changed',
      });
      return line;
    });
  }

  updateLineById(
    scope: AiConfigurationRepositoryScope,
    id: string,
    data: Record<string, unknown>,
  ) {
    requireAiConfigurationWrite(scope);
    return this.prisma.$transaction(async (tx) => {
      const line = await (tx.communicationLine as any).update({
        where: { id },
        data,
        include: { agent: true },
      });
      const rotatedCredentials =
        Object.prototype.hasOwnProperty.call(data, 'whatsappAccessToken') ||
        Object.prototype.hasOwnProperty.call(data, 'whatsappAppSecret');
      await enqueueAuthorizationInvalidation(tx, {
        subject: rotatedCredentials ? 'credential' : 'line',
        subjectId: id,
        reason: rotatedCredentials ? 'credential.rotated' : 'line.changed',
      });
      return line;
    });
  }

  /**
   * Tenant line AI binding. Credentials are never accepted here: only the AI
   * enablement flag and the agent reference of a line owned by the tenant.
   */
  updateTenantLineAiBinding(
    scope: AiConfigurationRepositoryScope,
    lineId: string,
    data: { aiEnabled?: boolean; agentId?: string | null },
  ) {
    requireAiConfigurationWrite(scope);
    assertAiConfigurationScope(scope);
    if (scope.kind !== 'tenant') {
      throw AppError.forbidden('Tenant line binding requires a tenant scope');
    }
    return this.prisma.$transaction(async (tx) => {
      const line = await tx.communicationLine.findFirst({
        where: { id: lineId, tenantId: scope.context.tenantId },
      });
      if (!line) throw AppError.notFound('Línea no encontrada');
      if (data.agentId) {
        const agent = await tx.aiAgent.findFirst({
          where: { id: data.agentId, ownerScope: 'tenant', tenantId: scope.context.tenantId },
        });
        if (!agent) throw AppError.badRequest('agentId no pertenece al tenant');
      }
      const updated = await tx.communicationLine.update({
        where: { id: lineId },
        data: {
          ...(data.aiEnabled !== undefined && { aiEnabled: data.aiEnabled }),
          ...(data.agentId !== undefined && { agentId: data.agentId, aiAgentId: data.agentId }),
        },
        include: { agent: true },
      });
      await enqueueAuthorizationInvalidation(tx, {
        subject: 'line',
        subjectId: lineId,
        reason: 'line.changed',
      });
      return updated;
    });
  }
}
