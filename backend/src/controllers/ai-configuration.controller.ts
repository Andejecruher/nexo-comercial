/**
 * AI configuration administration (Phase 2.8B).
 *
 * The same controller serves two explicit surfaces:
 *  - the legacy platform surface, always scoped to the historical partition;
 *  - the tenant surface, scoped by an authorized TenantContext.
 *
 * A scope is never inferred from the presence of a header. The router that
 * mounts the controller decides which factory is used.
 */
import { Prisma, type AiTool, type AiPrompt } from '@prisma/client';
import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AI_AGENT_METADATA_GUIDE, validateAiAgentMetadata } from '../ai/config/agent-metadata';
import {
  isInternalAiToolHandlerKey,
} from '../ai/tools/internal-tool.catalog';
import {
  assertExternalToolHeaders,
  isCataloguedExternalCredential,
} from '../ai/security/tool-credentials';
import { assertSafeExternalUrl } from '../ai/security/http-safety';
import { safeToolInputSchema } from '../ai/security/tool-input-schema';
import {
  AiConfigurationRepository,
  type AgentTopicAssignment,
} from '../repositories/ai-configuration.repository';
import {
  platformHistoricalAiConfigurationScope,
  tenantAiConfigurationScope,
  type AiConfigurationAccess,
  type AiConfigurationRepositoryScope,
} from '../repositories/ai-configuration-scope';
import type { PrismaService } from '../services/prisma.service';
import { AppError } from '../utils/app-error';
import { encrypt } from '../utils/crypto';

// ── Validation schemas ───────────────────────────────────────────────────────

export const ListQuerySchema = z.object({
  search: z.string().optional(),
  isActive: z
    .string()
    .optional()
    .transform((v) => (v === 'true' ? true : v === 'false' ? false : undefined)),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  topicId: z.string().uuid().optional(),
});

export const CreateAgentSchema = z.object({
  slug: z.string().min(1).max(100),
  name: z.string().min(1).max(255),
  description: z.string().optional(),
  provider: z.enum(['openai', 'anthropic']),
  model: z.string().min(1).max(255),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().min(1).optional(),
  isActive: z.boolean().default(true),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

export const UpdateAgentSchema = CreateAgentSchema.partial();

export const AssignAgentTopicsSchema = z
  .object({
    assignments: z
      .array(
        z.object({
          topicId: z.string().uuid(),
          promptId: z.string().uuid(),
          priority: z.number().int().min(0).max(2147483647).default(100),
          isDefault: z.boolean().default(false),
        }),
      )
      .max(100),
  })
  .superRefine(({ assignments }, ctx) => {
    if (new Set(assignments.map((item) => item.topicId)).size !== assignments.length) {
      ctx.addIssue({ code: 'custom', path: ['assignments'], message: 'No repitas un tópico' });
    }
    if (assignments.length > 0 && assignments.filter((item) => item.isDefault).length !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['assignments'],
        message: 'Selecciona un único tópico predeterminado',
      });
    }
  });

const validateToolShape = (
  data: {
    kind?: 'internal' | 'external';
    internalKey?: string;
    externalUrl?: string;
    externalHeaders?: Record<string, string>;
    externalAuthEnvKey?: string;
    allowlistDomains?: string[];
  },
  ctx: z.RefinementCtx,
): void => {
  if (data.kind === 'external') {
    if (!data.externalUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['externalUrl'],
        message: 'externalUrl es requerido para tools de tipo external',
      });
    } else {
      try {
        const url = assertSafeExternalUrl(data.externalUrl);
        if (url.protocol !== 'https:') throw new Error('HTTPS is required');
        if (url.username || url.password) throw new Error('URL must not embed credentials');
      } catch (error) {
        ctx.addIssue({
          code: 'custom',
          path: ['externalUrl'],
          message: error instanceof Error ? error.message : 'URL no permitida',
        });
      }
    }
    if (!data.allowlistDomains || data.allowlistDomains.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['allowlistDomains'],
        message: 'Una tool externa requiere allowlist explícita',
      });
    }
    if (data.internalKey) {
      ctx.addIssue({
        code: 'custom',
        path: ['internalKey'],
        message: 'Una tool externa no puede declarar internalKey',
      });
    }
  }

  if (data.kind === 'internal') {
    if (!data.internalKey || !isInternalAiToolHandlerKey(data.internalKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['internalKey'],
        message: 'internalKey no pertenece al catálogo cerrado de handlers',
      });
    }
    if (data.externalUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['externalUrl'],
        message: 'Una tool interna no puede declarar externalUrl',
      });
    }
  }

  if (data.externalAuthEnvKey && !isCataloguedExternalCredential(data.externalAuthEnvKey)) {
    ctx.addIssue({
      code: 'custom',
      path: ['externalAuthEnvKey'],
      message: 'La referencia de credencial no pertenece al catálogo cerrado',
    });
  }

  if (data.externalHeaders) {
    try {
      assertExternalToolHeaders(data.externalHeaders);
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        path: ['externalHeaders'],
        message: error instanceof Error ? error.message : 'Headers no permitidos',
      });
    }
  }
};

export const CreateToolSchema = z
  .object({
    name: z.string().min(1).max(120),
    description: z.string().min(1),
    kind: z.enum(['internal', 'external']),
    internalKey: z.string().max(120).optional(),
    externalUrl: z.string().url().optional(),
    externalMethod: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
    externalHeaders: z.record(z.string(), z.string()).optional(),
    externalAuthEnvKey: z.string().max(120).optional(),
    timeoutMs: z.number().int().min(100).default(8000),
    allowlistDomains: z.array(z.string()).default([]),
    inputSchema: z.record(z.string(), z.unknown()).optional(),
    outputSchema: z.record(z.string(), z.unknown()).optional(),
    isActive: z.boolean().default(true),
  })
  .superRefine(validateToolShape);

export const UpdateToolSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    description: z.string().min(1).optional(),
    kind: z.enum(['internal', 'external']).optional(),
    internalKey: z.string().max(120).optional(),
    externalUrl: z.string().url().optional(),
    externalMethod: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
    externalHeaders: z.record(z.string(), z.string()).optional(),
    externalAuthEnvKey: z.string().max(120).optional(),
    timeoutMs: z.number().int().min(100).optional(),
    allowlistDomains: z.array(z.string()).optional(),
    inputSchema: z.record(z.string(), z.unknown()).optional(),
    outputSchema: z.record(z.string(), z.unknown()).optional(),
    isActive: z.boolean().optional(),
  })
  .superRefine((data, ctx) => validateToolShape(
    data.kind === 'external' && data.externalUrl === undefined ? { ...data, kind: undefined } : data,
    ctx,
  ));

export const CreateTopicSchema = z.object({
  slug: z.string().min(1).max(100),
  name: z.string().min(1).max(255),
  description: z.string().optional(),
  systemPromptId: z.string().uuid().optional(),
  matcherKeywords: z.array(z.string()).default([]),
  isActive: z.boolean().default(true),
  toolIds: z.array(z.string().uuid()).optional(),
});

export const UpdateTopicSchema = CreateTopicSchema.partial();

export const AssignTopicToolsSchema = z.object({
  toolIds: z.array(z.string().uuid()),
});

export const CreatePromptSchema = z.object({
  topicId: z.string().uuid().optional(),
  name: z.string().min(1).max(255),
  type: z.enum(['topic', 'system', 'fallback', 'tool']),
  content: z.string().min(1),
  isActive: z.boolean().default(true),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

export const UpdatePromptSchema = CreatePromptSchema.partial();

export const CreateLineSchema = z
  .object({
    displayName: z.string().min(1).max(255),
    phoneNumber: z.string().min(1).max(30).optional(),
    channel: z.enum(['whatsapp', 'web_chat', 'email']).default('whatsapp'),
    provider: z.enum(['meta', 'twilio']).default('meta'),
    whatsappPhoneNumberId: z.string().max(100).optional(),
    whatsappBusinessAccountId: z.string().max(100).optional(),
    whatsappAppId: z.string().max(100).optional(),
    whatsappAppSecret: z.string().max(1024).optional(),
    whatsappAccessToken: z.string().max(4096).optional(),
    isActive: z.boolean().default(true),
    isDefault: z.boolean().default(false),
    aiEnabled: z.boolean().default(false),
    agentId: z.string().uuid().optional(),
    departmentIds: z.array(z.string().uuid()).default([]),
    metadata: z.record(z.string(), z.unknown()).default({}),
  })
  .superRefine((data, ctx) => {
    if (data.aiEnabled && !data.agentId) {
      ctx.addIssue({
        code: 'custom',
        path: ['agentId'],
        message: 'agentId es requerido cuando aiEnabled es true',
      });
    }
    if (data.channel === 'whatsapp') {
      if (!data.whatsappPhoneNumberId?.trim()) {
        ctx.addIssue({ code: 'custom', path: ['whatsappPhoneNumberId'], message: 'Requerido' });
      }
      if (!data.whatsappAccessToken?.trim()) {
        ctx.addIssue({ code: 'custom', path: ['whatsappAccessToken'], message: 'Requerido' });
      }
      if (!data.whatsappAppSecret?.trim()) {
        ctx.addIssue({ code: 'custom', path: ['whatsappAppSecret'], message: 'Requerido' });
      }
    }
  });

export const UpdateLineSchema = z
  .object({
    displayName: z.string().min(1).max(255).optional(),
    phoneNumber: z.string().min(1).max(30).optional(),
    provider: z.string().max(100).optional(),
    externalIdentifier: z.string().min(1).max(255).optional(),
    businessAccountId: z.string().max(100).optional(),
    whatsappBusinessAccountId: z.string().max(100).optional(),
    whatsappAppId: z.string().max(100).optional(),
    whatsappPhoneNumberId: z.string().max(100).optional(),
    whatsappAccessToken: z.string().max(4096).optional(),
    whatsappAppSecret: z.string().max(1024).optional(),
    verifyToken: z.string().max(500).optional(),
    webhookSecret: z.string().max(500).optional(),
    isActive: z.boolean().optional(),
    isDefault: z.boolean().optional(),
    aiEnabled: z.boolean().optional(),
    agentId: z.string().uuid().nullable().optional(),
    departmentIds: z.array(z.string().uuid()).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.aiEnabled === true && data.agentId === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['agentId'],
        message: 'agentId es requerido cuando aiEnabled es true',
      });
    }
  });

export const BindLineAgentSchema = z.object({
  aiEnabled: z.boolean().optional(),
  agentId: z.string().uuid().nullable().optional(),
});

function parseInput<T>(
  schema: {
    safeParse(value: unknown): { success: true; data: T } | { success: false; error: z.ZodError };
  },
  value: unknown,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw AppError.badRequest(
      parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '),
    );
  }
  return parsed.data;
}

// ── Safe DTOs ───────────────────────────────────────────────────────────────

const SECRET_METADATA_KEYS = new Set([
  'verifytoken',
  'webhooksecret',
  'accesstoken',
  'appsecret',
  'token',
  'secret',
  'apikey',
  'authorization',
  'headers',
  'externalheaders',
  'credentials',
  'password',
]);

function sanitizeMetadata(metadata: unknown): Record<string, unknown> {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
  return Object.fromEntries(Object.entries(metadata).flatMap(([key, value]) => {
    const normalized = key.toLowerCase().replace(/[_-]/g, '');
    if (SECRET_METADATA_KEYS.has(normalized) || /(?:secret|password|token|credential|apikey)$/.test(normalized)) {
      return [];
    }
    return [[key, sanitizeMetadataValue(value)]];
  }));
}

function sanitizeMetadataValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeMetadataValue);
  return value && typeof value === 'object' ? sanitizeMetadata(value) : value;
}

function redactExternalUrl(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.origin;
  } catch {
    return undefined;
  }
}

export function mapToolDto(tool: {
  id: string;
  name: string;
  description: string;
  kind: string;
  type: string;
  internalKey: string | null;
  externalUrl: string | null;
  externalMethod: string | null;
  externalHeaders: unknown;
  externalAuthEnvKey: string | null;
  timeoutMs: number;
  allowlistDomains: string[];
  inputSchema: unknown;
  outputSchema: unknown;
  isActive: boolean;
  ownerScope: string;
  tenantId: string | null;
  createdAt: Date;
  updatedAt: Date;
}): Record<string, unknown> {
  return {
    id: tool.id,
    name: tool.name,
    description: tool.description,
    kind: tool.kind,
    type: tool.type,
    internalKey: tool.internalKey,
    externalHost: redactExternalUrl(tool.externalUrl),
    externalMethod: tool.externalMethod,
    externalHeaders: {
      configured: tool.externalHeaders !== null && tool.externalHeaders !== undefined,
      names: [],
    },
    externalAuth: { configured: Boolean(tool.externalAuthEnvKey) },
    timeoutMs: tool.timeoutMs,
    allowlistDomains: tool.allowlistDomains,
    inputSchema: safeToolInputSchema(tool.inputSchema),
    outputSchema: safeToolInputSchema(tool.outputSchema),
    isActive: tool.isActive,
    ownerScope: tool.ownerScope,
    tenantId: tool.tenantId,
    createdAt: tool.createdAt,
    updatedAt: tool.updatedAt,
  };
}

export function mapLineDto(line: {
  id: string;
  tenantId?: string | null;
  channel: string;
  externalIdentifier: string;
  phoneNumber: string | null;
  provider: string | null;
  displayName: string;
  isActive: boolean;
  isDefault: boolean;
  aiEnabled: boolean;
  agentId: string | null;
  aiAgentId: string | null;
  metadata: unknown;
  whatsappAccessToken?: string | null;
  whatsappAppSecret?: string | null;
  whatsappBusinessAccountId?: string | null;
  whatsappAppId?: string | null;
  whatsappPhoneNumberId?: string | null;
  agent?: unknown;
  createdAt: Date;
  updatedAt: Date;
}): Record<string, unknown> {
  const metadata = sanitizeMetadata(line.metadata);
  return {
    id: line.id,
    tenantId: line.tenantId ?? null,
    channel: line.channel,
    externalIdentifier: line.externalIdentifier,
    phoneNumber: line.phoneNumber,
    provider: line.provider,
    displayName: line.displayName,
    isActive: line.isActive,
    isDefault: line.isDefault,
    aiEnabled: line.aiEnabled,
    agentId: line.agentId,
    aiAgentId: line.aiAgentId,
    metadata,
    credentials: {
      accessTokenConfigured: Boolean(line.whatsappAccessToken),
      appSecretConfigured: Boolean(line.whatsappAppSecret),
    },
    webhook: {
      verifyTokenConfigured: Boolean(
        line.metadata &&
          typeof line.metadata === 'object' &&
          (line.metadata as Record<string, unknown>).verifyToken,
      ),
      webhookSecretConfigured: Boolean(
        line.metadata &&
          typeof line.metadata === 'object' &&
          (line.metadata as Record<string, unknown>).webhookSecret,
      ),
    },
    whatsappBusinessAccountId: line.whatsappBusinessAccountId ?? null,
    whatsappAppId: line.whatsappAppId ?? null,
    whatsappPhoneNumberId: line.whatsappPhoneNumberId ?? null,
    agent: line.agent && typeof line.agent === 'object'
      ? mapAgentDto(line.agent as Record<string, unknown>)
      : undefined,
    createdAt: line.createdAt,
    updatedAt: line.updatedAt,
  };
}

export function mapAgentDto(agent: Record<string, unknown>): Record<string, unknown> {
  return {
    ...agent,
    ...(agent.metadata !== undefined && { metadata: sanitizeMetadata(agent.metadata) }),
    tenantId: agent.tenantId ?? null,
  };
}

function mapPromptDto(prompt: Record<string, unknown>): Record<string, unknown> {
  return { ...prompt, metadata: sanitizeMetadata(prompt.metadata), tenantId: prompt.tenantId ?? null };
}

// ── Scope factory ───────────────────────────────────────────────────────────

export type AiConfigurationScopeFactory = (
  req: Request,
  access: AiConfigurationAccess,
) => AiConfigurationRepositoryScope;

export const historicalAiConfigurationScope: AiConfigurationScopeFactory = (_req, access) =>
  platformHistoricalAiConfigurationScope('admin-ai.routes', access);

export const tenantAiConfigurationScopeFactory: AiConfigurationScopeFactory = (req, access) => {
  if (!req.tenantContext) {
    throw new AppError('Tenant context is required', 403, 'TENANT_CONTEXT_REQUIRED');
  }
  return tenantAiConfigurationScope(req.tenantContext, access);
};

// ── Controller ──────────────────────────────────────────────────────────────

function buildCursorMeta(
  items: { id: string }[],
  limit: number,
): { nextCursor: string | undefined; hasNextPage: boolean; count: number } {
  const hasNextPage = items.length > limit;
  const slice = hasNextPage ? items.slice(0, limit) : items;
  return {
    nextCursor: hasNextPage ? slice[slice.length - 1]?.id : undefined,
    hasNextPage,
    count: slice.length,
  };
}

type TopicWithIncludes = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  systemPromptId: string | null;
  matcherKeywords: string[];
  isActive: boolean;
  ownerScope: string;
  tenantId: string | null;
  createdAt: Date;
  updatedAt: Date;
  tools?: Array<{ tool: AiTool }>;
  systemPrompt?: AiPrompt | null;
};

function mapTopic(topic: TopicWithIncludes): Record<string, unknown> {
  return {
    id: topic.id,
    slug: topic.slug,
    name: topic.name,
    description: topic.description,
    systemPromptId: topic.systemPromptId,
    matcherKeywords: topic.matcherKeywords,
    isActive: topic.isActive,
    ownerScope: topic.ownerScope,
    tenantId: topic.tenantId,
    createdAt: topic.createdAt,
    updatedAt: topic.updatedAt,
    tools: (topic.tools ?? []).map(({ tool }) => mapToolDto(tool)),
    systemPrompt: topic.systemPrompt ? mapPromptDto(topic.systemPrompt) : undefined,
  };
}

export class AiConfigurationController {
  private readonly repository: AiConfigurationRepository;

  constructor(
    prisma: PrismaService,
    private readonly scopeFactory: AiConfigurationScopeFactory,
  ) {
    this.repository = new AiConfigurationRepository(prisma);
  }

  private scope(req: Request, access: AiConfigurationAccess): AiConfigurationRepositoryScope {
    return this.scopeFactory(req, access);
  }

  // ── Agents ────────────────────────────────────────────────────────────────

  listAgents = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { search, isActive, cursor, limit } = parseInput(ListQuerySchema, req.query);
      const agents = await this.repository.findAgents(this.scope(req, 'read'), {
        where: {
          ...(search && {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { slug: { contains: search, mode: 'insensitive' } },
            ],
          }),
          ...(isActive !== undefined && { isActive }),
        },
        orderBy: { createdAt: 'desc' },
        include: {
          topics: {
            where: { isActive: true },
            include: { topic: { include: { systemPrompt: true } }, prompt: true },
          },
        },
        take: limit + 1,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      const meta = buildCursorMeta(agents, limit);
      res.json({ agents: agents.slice(0, limit).map(mapAgentDto), meta });
    } catch (err) {
      next(err);
    }
  };

  getAgent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const agent = await this.repository.findAgentById(this.scope(req, 'read'), req.params.id);
      if (!agent) throw AppError.notFound('Agente no encontrado');
      res.json({ agent: mapAgentDto(agent) });
    } catch (err) {
      next(err);
    }
  };

  getAgentDetail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const scope = this.scope(req, 'read');
      const agent = await this.repository.findAgentById(scope, req.params.id);
      if (!agent) throw AppError.notFound('Agente no encontrado');
      const [lines, topics, topicAssignments, tools, prompts] = await Promise.all([
        this.repository.findLinesByAgentId(scope, req.params.id),
        this.repository.findActiveTopicsWithToolsAndPrompt(scope),
        this.repository.findAgentTopics(scope, req.params.id),
        this.repository.findActiveTools(scope),
        this.repository.findActivePromptsWithTopic(scope),
      ]);
      res.json({
        agent: mapAgentDto(agent),
        lines: lines.map(mapLineDto),
        topics: topics.map(mapTopic),
        tools: tools.map(mapToolDto),
        prompts: prompts.map(mapPromptDto),
        topicAssignments: topicAssignments.map((assignment) => ({
          ...assignment,
          topic: mapTopic(assignment.topic),
          prompt: mapPromptDto(assignment.prompt),
        })),
        metadataGuide: AI_AGENT_METADATA_GUIDE,
      });
    } catch (err) {
      next(err);
    }
  };

  assignAgentTopics = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsedId = z.string().uuid().safeParse(req.params.id);
      const parsed = AssignAgentTopicsSchema.safeParse(req.body);
      if (!parsedId.success) throw AppError.badRequest('El identificador de agente no es válido');
      if (!parsed.success)
        throw AppError.badRequest(parsed.error.issues.map((issue) => issue.message).join('; '));
      const topicAssignments = await this.repository.replaceAgentTopics(
        this.scope(req, 'write'),
        parsedId.data,
        parsed.data.assignments as AgentTopicAssignment[],
      );
      res.json({ topicAssignments });
    } catch (err) {
      next(err);
    }
  };

  createAgent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parseInput(CreateAgentSchema, req.body);
      const metadataErrors = validateAiAgentMetadata(data.metadata);
      if (metadataErrors.length > 0) {
        throw AppError.badRequest(`metadata invalida: ${metadataErrors.join('; ')}`);
      }
      const scope = this.scope(req, 'write');
      if (await this.repository.findAgentBySlug(scope, data.slug)) {
        throw AppError.conflict(`Slug '${data.slug}' ya está en uso`);
      }
      const agent = await this.repository.createAgent(scope, {
        ...data,
        metadata: data.metadata as Prisma.InputJsonValue,
      });
      res.status(201).json({ agent: mapAgentDto(agent) });
    } catch (err) {
      next(err);
    }
  };

  updateAgent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parseInput(UpdateAgentSchema, req.body);
      if (data.metadata !== undefined) {
        const metadataErrors = validateAiAgentMetadata(data.metadata);
        if (metadataErrors.length > 0) {
          throw AppError.badRequest(`metadata invalida: ${metadataErrors.join('; ')}`);
        }
      }
      const scope = this.scope(req, 'write');
      const existing = await this.repository.findAgentById(scope, req.params.id);
      if (!existing) throw AppError.notFound('Agente no encontrado');
      if (data.slug && data.slug !== existing.slug) {
        if (await this.repository.findAgentBySlug(scope, data.slug)) {
          throw AppError.conflict(`Slug '${data.slug}' ya está en uso`);
        }
      }
      const agent = await this.repository.updateAgentById(scope, req.params.id, {
        ...data,
        ...(data.metadata !== undefined && {
          metadata: data.metadata as Prisma.InputJsonValue,
        }),
      });
      res.json({ agent: mapAgentDto(agent) });
    } catch (err) {
      next(err);
    }
  };

  deleteAgent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const scope = this.scope(req, 'write');
      const existing = await this.repository.findAgentById(scope, req.params.id);
      if (!existing) throw AppError.notFound('Agente no encontrado');
      await this.repository.deactivateAgent(scope, req.params.id);
      res.json({ message: 'Agente desactivado correctamente' });
    } catch (err) {
      next(err);
    }
  };

  // ── Tools ─────────────────────────────────────────────────────────────────

  listTools = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { search, isActive, cursor, limit } = parseInput(ListQuerySchema, req.query);
      const tools = await this.repository.findTools(this.scope(req, 'read'), {
        where: {
          ...(search && {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { description: { contains: search, mode: 'insensitive' } },
            ],
          }),
          ...(isActive !== undefined && { isActive }),
        },
        orderBy: { createdAt: 'desc' },
        take: limit + 1,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      const meta = buildCursorMeta(tools, limit);
      res.json({ tools: tools.slice(0, limit).map(mapToolDto), meta });
    } catch (err) {
      next(err);
    }
  };

  getTool = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tool = await this.repository.findToolById(this.scope(req, 'read'), req.params.id);
      if (!tool) throw AppError.notFound('Tool no encontrada');
      res.json({ tool: mapToolDto(tool) });
    } catch (err) {
      next(err);
    }
  };

  createTool = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parseInput(CreateToolSchema, req.body);
      const scope = this.scope(req, 'write');
      if (await this.repository.findToolByName(scope, data.name)) {
        throw AppError.conflict(`Una tool con nombre '${data.name}' ya existe`);
      }
      const tool = await this.repository.createTool(scope, {
        name: data.name,
        description: data.description,
        kind: data.kind,
        type: data.kind,
        internalKey: data.internalKey,
        externalUrl: data.externalUrl,
        externalMethod: data.externalMethod,
        externalHeaders: data.externalHeaders
          ? (data.externalHeaders as Prisma.InputJsonValue)
          : Prisma.DbNull,
        externalAuthEnvKey: data.externalAuthEnvKey,
        timeoutMs: data.timeoutMs,
        allowlistDomains: data.allowlistDomains,
        inputSchema: data.inputSchema ? (data.inputSchema as Prisma.InputJsonValue) : Prisma.DbNull,
        outputSchema: data.outputSchema
          ? (data.outputSchema as Prisma.InputJsonValue)
          : Prisma.DbNull,
        isActive: data.isActive,
      });
      res.status(201).json({ tool: mapToolDto(tool) });
    } catch (err) {
      next(err);
    }
  };

  updateTool = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parseInput(UpdateToolSchema, req.body);
      const scope = this.scope(req, 'write');
      const existing = await this.repository.findToolById(scope, req.params.id);
      if (!existing) throw AppError.notFound('Tool no encontrada');
      if ((data.kind ?? existing.kind) === 'external' && !data.externalUrl &&
          (existing.kind !== 'external' || !existing.externalUrl || data.allowlistDomains?.length === 0)) {
        throw AppError.badRequest('Una tool externa requiere URL y allowlist explícitas');
      }
      if (data.name && data.name !== existing.name) {
        if (await this.repository.findToolByName(scope, data.name)) {
          throw AppError.conflict(`Una tool con nombre '${data.name}' ya existe`);
        }
      }
      const tool = await this.repository.updateToolById(scope, req.params.id, {
        ...data,
        ...(data.kind !== undefined && { type: data.kind }),
        ...(data.externalHeaders !== undefined && {
          externalHeaders: data.externalHeaders as Prisma.InputJsonValue,
        }),
        ...(data.inputSchema !== undefined && {
          inputSchema: data.inputSchema as Prisma.InputJsonValue,
        }),
        ...(data.outputSchema !== undefined && {
          outputSchema: data.outputSchema as Prisma.InputJsonValue,
        }),
      });
      res.json({ tool: mapToolDto(tool) });
    } catch (err) {
      next(err);
    }
  };

  deleteTool = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const scope = this.scope(req, 'write');
      if (!(await this.repository.findToolById(scope, req.params.id))) {
        throw AppError.notFound('Tool no encontrada');
      }
      await this.repository.deactivateTool(scope, req.params.id);
      res.json({ message: 'Tool desactivada correctamente' });
    } catch (err) {
      next(err);
    }
  };

  // ── Topics ────────────────────────────────────────────────────────────────

  listTopics = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { search, isActive, cursor, limit } = parseInput(ListQuerySchema, req.query);
      const topics = await this.repository.findTopics(this.scope(req, 'read'), {
        where: {
          ...(search && {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { slug: { contains: search, mode: 'insensitive' } },
            ],
          }),
          ...(isActive !== undefined && { isActive }),
        },
        include: {
          tools: {
            include: { tool: true },
            where: { isActive: true },
            orderBy: { sortOrder: 'asc' },
          },
          systemPrompt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: limit + 1,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      const meta = buildCursorMeta(topics, limit);
      res.json({ topics: topics.slice(0, limit).map(mapTopic), meta });
    } catch (err) {
      next(err);
    }
  };

  getTopic = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const topic = await this.repository.findTopicByIdWithIncludes(
        this.scope(req, 'read'),
        req.params.id,
      );
      if (!topic) throw AppError.notFound('Topic no encontrado');
      res.json({ topic: mapTopic(topic) });
    } catch (err) {
      next(err);
    }
  };

  createTopic = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parseInput(CreateTopicSchema, req.body);
      const scope = this.scope(req, 'write');
      if (await this.repository.findTopicBySlug(scope, data.slug)) {
        throw AppError.conflict(`Slug '${data.slug}' ya está en uso`);
      }
      if (data.systemPromptId) {
        if (!(await this.repository.findPromptById(scope, data.systemPromptId))) {
          throw AppError.badRequest('systemPromptId no existe');
        }
      }
      if (data.toolIds) {
        for (const toolId of data.toolIds) {
          if (!(await this.repository.findBindableTool(scope, toolId))) {
            throw AppError.badRequest('toolId no existe');
          }
        }
      }
      const topic = await this.repository.createTopic(scope, {
        slug: data.slug,
        name: data.name,
        description: data.description,
        systemPromptId: data.systemPromptId,
        matcherKeywords: data.matcherKeywords,
        isActive: data.isActive,
        ...(data.toolIds &&
          data.toolIds.length > 0 && {
            tools: {
              create: data.toolIds.map((toolId, idx) => ({
                toolId,
                sortOrder: (idx + 1) * 10,
              })),
            },
          }),
      });
      res.status(201).json({ topic: mapTopic(topic) });
    } catch (err) {
      next(err);
    }
  };

  updateTopic = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parseInput(UpdateTopicSchema, req.body);
      const scope = this.scope(req, 'write');
      const existing = await this.repository.findTopicById(scope, req.params.id);
      if (!existing) throw AppError.notFound('Topic no encontrado');
      if (data.slug && data.slug !== existing.slug) {
        if (await this.repository.findTopicBySlug(scope, data.slug)) {
          throw AppError.conflict(`Slug '${data.slug}' ya está en uso`);
        }
      }
      if (data.systemPromptId) {
        if (!(await this.repository.findPromptById(scope, data.systemPromptId))) {
          throw AppError.badRequest('systemPromptId no existe');
        }
      }
      if (data.toolIds !== undefined) {
        for (const toolId of data.toolIds) {
          if (!(await this.repository.findBindableTool(scope, toolId))) {
            throw AppError.badRequest('toolId no existe');
          }
        }
        await this.repository.clearTopicTools(scope, req.params.id);
        await this.repository.addTopicTools(scope, req.params.id, data.toolIds);
      }
      const topic = await this.repository.updateTopicById(scope, req.params.id, {
        ...(data.slug !== undefined && { slug: data.slug }),
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.systemPromptId !== undefined && { systemPromptId: data.systemPromptId }),
        ...(data.matcherKeywords !== undefined && { matcherKeywords: data.matcherKeywords }),
        ...(data.isActive !== undefined && { isActive: data.isActive }),
      });
      res.json({ topic: mapTopic(topic) });
    } catch (err) {
      next(err);
    }
  };

  deleteTopic = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const scope = this.scope(req, 'write');
      if (!(await this.repository.findTopicById(scope, req.params.id))) {
        throw AppError.notFound('Topic no encontrado');
      }
      await this.repository.deactivateTopic(scope, req.params.id);
      res.json({ message: 'Topic desactivado correctamente' });
    } catch (err) {
      next(err);
    }
  };

  assignTopicTools = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { toolIds } = parseInput(AssignTopicToolsSchema, req.body);
      const scope = this.scope(req, 'write');
      if (!(await this.repository.findTopicById(scope, req.params.id))) {
        throw AppError.notFound('Topic no encontrado');
      }
      for (const toolId of toolIds) {
        if (!(await this.repository.findBindableTool(scope, toolId))) {
          throw AppError.badRequest('toolId no existe');
        }
      }
      await this.repository.clearTopicTools(scope, req.params.id);
      await this.repository.addTopicTools(scope, req.params.id, toolIds);
      const topic = await this.repository.findTopicByIdWithIncludes(scope, req.params.id);
      res.json({ topic: mapTopic(topic!) });
    } catch (err) {
      next(err);
    }
  };

  // ── Prompts ───────────────────────────────────────────────────────────────

  listPrompts = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { search, isActive, cursor, limit, topicId } = parseInput(ListQuerySchema, req.query);
      const prompts = await this.repository.findPrompts(this.scope(req, 'read'), {
        where: {
          ...(search && { name: { contains: search, mode: 'insensitive' } }),
          ...(isActive !== undefined && { isActive }),
          ...(topicId && { topicId }),
        },
        include: { topic: { select: { id: true, name: true, slug: true } } },
        orderBy: [{ topicId: 'asc' }, { version: 'desc' }],
        take: limit + 1,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      const meta = buildCursorMeta(prompts, limit);
      res.json({ prompts: prompts.slice(0, limit).map(mapPromptDto), meta });
    } catch (err) {
      next(err);
    }
  };

  getPrompt = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const prompt = await this.repository.findPromptByIdWithTopic(
        this.scope(req, 'read'),
        req.params.id,
      );
      if (!prompt) throw AppError.notFound('Prompt no encontrado');
      res.json({ prompt: mapPromptDto(prompt) });
    } catch (err) {
      next(err);
    }
  };

  createPrompt = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parseInput(CreatePromptSchema, req.body);
      const scope = this.scope(req, 'write');
      if (data.topicId) {
        if (!(await this.repository.findTopicById(scope, data.topicId))) {
          throw AppError.badRequest('topicId no existe');
        }
      }
      const maxVersion = await this.repository.findMaxPromptVersion(scope, data.topicId ?? null);
      const prompt = await this.repository.createPrompt(scope, {
        topicId: data.topicId,
        name: data.name,
        type: data.type,
        version: (maxVersion?.version ?? 0) + 1,
        content: data.content,
        isActive: data.isActive,
        metadata: data.metadata as Prisma.InputJsonValue,
      });
      res.status(201).json({ prompt: mapPromptDto(prompt) });
    } catch (err) {
      next(err);
    }
  };

  updatePrompt = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parseInput(UpdatePromptSchema, req.body);
      const scope = this.scope(req, 'write');
      const existing = await this.repository.findPromptById(scope, req.params.id);
      if (!existing) throw AppError.notFound('Prompt no encontrado');
      if (data.topicId && data.topicId !== existing.topicId) {
        if (!(await this.repository.findTopicById(scope, data.topicId))) {
          throw AppError.badRequest('topicId no existe');
        }
      }
      const prompt = await this.repository.updatePromptById(scope, req.params.id, {
        ...(data.topicId !== undefined && { topicId: data.topicId }),
        ...(data.name !== undefined && { name: data.name }),
        ...(data.type !== undefined && { type: data.type }),
        ...(data.content !== undefined && { content: data.content }),
        ...(data.isActive !== undefined && { isActive: data.isActive }),
        ...(data.metadata !== undefined && {
          metadata: data.metadata as Prisma.InputJsonValue,
        }),
      });
      res.json({ prompt: mapPromptDto(prompt) });
    } catch (err) {
      next(err);
    }
  };

  deletePrompt = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const scope = this.scope(req, 'write');
      if (!(await this.repository.findPromptById(scope, req.params.id))) {
        throw AppError.notFound('Prompt no encontrado');
      }
      await this.repository.deactivatePrompt(scope, req.params.id);
      res.json({ message: 'Prompt desactivado correctamente' });
    } catch (err) {
      next(err);
    }
  };

  activatePrompt = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const scope = this.scope(req, 'write');
      const existing = await this.repository.findPromptById(scope, req.params.id);
      if (!existing) throw AppError.notFound('Prompt no encontrado');
      if (existing.topicId) {
        await this.repository.deactivateOtherActivePrompts(scope, {
          topicId: existing.topicId,
          type: existing.type,
          excludeId: req.params.id,
        });
      }
      const prompt = await this.repository.activatePromptById(scope, req.params.id);
      res.json({ prompt: mapPromptDto(prompt) });
    } catch (err) {
      next(err);
    }
  };

  // ── Lines ─────────────────────────────────────────────────────────────────

  listLines = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { search, isActive, cursor, limit } = parseInput(ListQuerySchema, req.query);
      const lines = await this.repository.findLines(this.scope(req, 'read'), {
        where: {
          ...(search && {
            OR: [
              { displayName: { contains: search, mode: 'insensitive' } },
              { phoneNumber: { contains: search } },
              { externalIdentifier: { contains: search, mode: 'insensitive' } },
            ],
          }),
          ...(isActive !== undefined && { isActive }),
        },
        include: { agent: true },
        orderBy: { createdAt: 'desc' },
        take: limit + 1,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      const meta = buildCursorMeta(lines, limit);
      res.json({ lines: lines.slice(0, limit).map(mapLineDto), meta });
    } catch (err) {
      next(err);
    }
  };

  getLine = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const line = await this.repository.findLineByIdWithAgent(
        this.scope(req, 'read'),
        req.params.id,
      );
      if (!line) throw AppError.notFound('Línea no encontrada');
      res.json({ line: mapLineDto(line) });
    } catch (err) {
      next(err);
    }
  };

  createLine = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parseInput(CreateLineSchema, req.body);
      const scope = this.scope(req, 'write');
      if (data.agentId) {
        if (!(await this.repository.findAgentById(scope, data.agentId))) {
          throw AppError.badRequest('agentId no existe');
        }
      }
      const externalIdentifier = data.whatsappPhoneNumberId?.trim();
      if (!externalIdentifier) throw AppError.badRequest('whatsappPhoneNumberId es requerido');
      if (
        await this.repository.findLineByChannelAndExternalIdentifier(
          scope,
          data.channel,
          externalIdentifier,
        )
      ) {
        throw AppError.conflict(
          `Ya existe una línea con channel='${data.channel}' y whatsappPhoneNumberId='${externalIdentifier}'`,
        );
      }
      const line = await this.repository.createLine(scope, {
        channel: data.channel,
        externalIdentifier,
        phoneNumber: data.phoneNumber,
        provider: data.provider,
        displayName: data.displayName,
        isActive: data.isActive,
        isDefault: data.isDefault,
        aiEnabled: data.aiEnabled,
        agentId: data.agentId ?? null,
        aiAgentId: data.agentId ?? null,
        metadata: { ...data.metadata, departmentIds: data.departmentIds },
        whatsappPhoneNumberId: externalIdentifier,
        ...(data.whatsappBusinessAccountId && {
          whatsappBusinessAccountId: data.whatsappBusinessAccountId,
        }),
        ...(data.whatsappAppId && { whatsappAppId: data.whatsappAppId }),
        ...(data.whatsappAccessToken && {
          whatsappAccessToken: encrypt(data.whatsappAccessToken),
        }),
        ...(data.whatsappAppSecret && {
          whatsappAppSecret: encrypt(data.whatsappAppSecret),
        }),
      });
      res.status(201).json({ line: mapLineDto(line) });
    } catch (err) {
      next(err);
    }
  };

  updateLine = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parseInput(UpdateLineSchema, req.body);
      const scope = this.scope(req, 'write');
      const existing = await this.repository.findLineById(scope, req.params.id);
      if (!existing) throw AppError.notFound('Línea no encontrada');
      if (data.agentId) {
        if (!(await this.repository.findAgentById(scope, data.agentId))) {
          throw AppError.badRequest('agentId no existe');
        }
      }
      if (data.externalIdentifier && data.externalIdentifier !== existing.externalIdentifier) {
        const conflict = await this.repository.findLineConflictByChannelAndExternalIdentifier(
          scope,
          {
            channel: existing.channel,
            externalIdentifier: data.externalIdentifier,
            excludeId: req.params.id,
          },
        );
        if (conflict) {
          throw AppError.conflict(
            `Ya existe una línea con channel='${existing.channel}' y externalIdentifier='${data.externalIdentifier}'`,
          );
        }
      }
      const existingMeta = (existing.metadata as Record<string, unknown>) ?? {};
      let metadataUpdate: Record<string, unknown> | undefined;
      if (
        data.departmentIds !== undefined ||
        data.verifyToken !== undefined ||
        data.webhookSecret !== undefined ||
        data.businessAccountId !== undefined ||
        data.metadata !== undefined
      ) {
        metadataUpdate = { ...existingMeta };
        if (data.metadata !== undefined) Object.assign(metadataUpdate, data.metadata);
        if (data.departmentIds !== undefined) metadataUpdate['departmentIds'] = data.departmentIds;
        if (data.verifyToken !== undefined) metadataUpdate['verifyToken'] = data.verifyToken;
        if (data.webhookSecret !== undefined) metadataUpdate['webhookSecret'] = data.webhookSecret;
      }
      const line = await this.repository.updateLineById(scope, req.params.id, {
        ...(data.displayName !== undefined && { displayName: data.displayName }),
        ...(data.phoneNumber !== undefined && { phoneNumber: data.phoneNumber }),
        ...(data.provider !== undefined && { provider: data.provider }),
        ...(data.externalIdentifier !== undefined && {
          externalIdentifier: data.externalIdentifier,
        }),
        ...(data.isActive !== undefined && { isActive: data.isActive }),
        ...(data.isDefault !== undefined && { isDefault: data.isDefault }),
        ...(data.aiEnabled !== undefined && { aiEnabled: data.aiEnabled }),
        ...(data.agentId !== undefined && { agentId: data.agentId ?? null }),
        ...(data.agentId !== undefined && { aiAgentId: data.agentId ?? null }),
        ...(data.whatsappBusinessAccountId !== undefined && {
          whatsappBusinessAccountId: data.whatsappBusinessAccountId,
        }),
        ...(data.whatsappAppId !== undefined && { whatsappAppId: data.whatsappAppId }),
        ...(data.whatsappPhoneNumberId !== undefined && {
          whatsappPhoneNumberId: data.whatsappPhoneNumberId,
        }),
        ...(data.whatsappAccessToken !== undefined && {
          whatsappAccessToken: encrypt(data.whatsappAccessToken),
        }),
        ...(data.whatsappAppSecret !== undefined && {
          whatsappAppSecret: encrypt(data.whatsappAppSecret),
        }),
        ...(metadataUpdate !== undefined && {
          metadata: metadataUpdate as Prisma.InputJsonValue,
        }),
      });
      res.json({ line: mapLineDto(line) });
    } catch (err) {
      next(err);
    }
  };

  /** Tenant-only: bind an owned line to an owned agent. Never accepts credentials. */
  bindLine = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parseInput(BindLineAgentSchema, req.body);
      const line = await this.repository.updateTenantLineAiBinding(
        this.scope(req, 'write'),
        req.params.id,
        data,
      );
      res.json({ line: mapLineDto(line) });
    } catch (err) {
      next(err);
    }
  };
}
