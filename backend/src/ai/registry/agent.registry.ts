import { ConversationChannel, type AiAgent } from '@prisma/client';
import { PrismaService } from '../../services/prisma.service';
import { AIProviderName } from '../core/types';

export interface ResolvedLineAgent {
  lineId: string;
  externalIdentifier: string;
  agent: {
    id: string;
    name: string;
    provider: AIProviderName;
    model: string;
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    topK?: number;
    frequencyPenalty?: number;
    presencePenalty?: number;
    stream?: boolean;
    chatTemplateKwargs?: Record<string, unknown>;
  };
}

/**
 * Explicit owner of an agent resolution. There is no default: a caller must
 * state whether it resolves inside one tenant or in the historical partition.
 */
export type AgentResolutionOwner =
  | { kind: 'platform-historical' }
  | { kind: 'tenant'; tenantId: string };

const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateResolutionOwner(owner: unknown): AgentResolutionOwner {
  if (owner === null || typeof owner !== 'object') {
    throw new Error('Agent resolution owner is required');
  }
  const candidate = owner as { kind?: unknown; tenantId?: unknown };
  if (candidate.kind === 'platform-historical') return { kind: 'platform-historical' };
  if (
    candidate.kind === 'tenant' &&
    typeof candidate.tenantId === 'string' &&
    TENANT_ID_RE.test(candidate.tenantId)
  ) {
    return { kind: 'tenant', tenantId: candidate.tenantId };
  }
  throw new Error('Invalid agent resolution owner');
}

function readNumericMetadata(
  metadata: Record<string, unknown>,
  keys: string[],
): number | undefined {
  for (const key of keys) {
    const value = metadata[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === 'string' && value.trim().length > 0) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return undefined;
}

function readBooleanMetadata(
  metadata: Record<string, unknown>,
  keys: string[],
): boolean | undefined {
  for (const key of keys) {
    const value = metadata[key];
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true') return true;
      if (normalized === 'false') return false;
    }
  }
  return undefined;
}

export function projectAgent(agent: AiAgent): ResolvedLineAgent['agent'] {
  const metadata = agent.metadata && typeof agent.metadata === 'object' && !Array.isArray(agent.metadata)
    ? agent.metadata : {};
  const template = metadata.chatTemplateKwargs ?? metadata.chat_template_kwargs;
  const options = template && typeof template === 'object' && !Array.isArray(template)
    ? Object.fromEntries(Object.entries(template).filter(([key, value]) =>
      (key === 'thinking' || key === 'enable_thinking') && typeof value === 'boolean'))
    : {};
  return {
    id: agent.id,
    name: agent.name,
    provider: agent.provider,
    model: agent.model,
    temperature: agent.temperature !== null ? Number(agent.temperature) : undefined,
    maxTokens: agent.maxTokens ?? undefined,
    topP: readNumericMetadata(metadata, ['topP', 'top_p']),
    topK: readNumericMetadata(metadata, ['topK', 'top_k']),
    frequencyPenalty: readNumericMetadata(metadata, ['frequencyPenalty', 'frequency_penalty']),
    presencePenalty: readNumericMetadata(metadata, ['presencePenalty', 'presence_penalty']),
    stream: readBooleanMetadata(metadata, ['stream']),
    chatTemplateKwargs: Object.keys(options).length ? options : undefined,
  };
}

export class AgentRegistry {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Resolves the agent of the receiving line inside one explicit owner.
   *
   * The owner is mandatory: absence of tenant_id is the historical partition,
   * never a shared resource. A tenant lookup can never select a historical
   * line/agent and a historical lookup can never select a tenant one (AIR-01).
   */
  async resolveLineAgent(input: {
    owner: AgentResolutionOwner;
    channel: ConversationChannel;
    phoneNumber?: string;
    externalIdentifier?: string;
    lineId?: string;
  }): Promise<ResolvedLineAgent | undefined> {
    const owner = validateResolutionOwner(input.owner);
    const lineOwner =
      owner.kind === 'tenant'
        ? { tenantId: owner.tenantId }
        : { tenantId: null };

    const byPhone =
      !input.lineId && !input.externalIdentifier && input.phoneNumber
        ? await this.prisma.communicationLine.findFirst({
            where: {
              ...lineOwner,
              channel: input.channel,
              phoneNumber: input.phoneNumber,
              isActive: true,
            },
          })
        : undefined;

    const byExternal =
      input.lineId || input.externalIdentifier
        ? await this.prisma.communicationLine.findFirst({
            where: {
              ...lineOwner,
              channel: input.channel,
              ...(input.lineId ? { id: input.lineId } : { externalIdentifier: input.externalIdentifier }),
              isActive: true,
            },
          })
        : undefined;

    const byDefault =
      !input.lineId && !input.externalIdentifier && !byPhone && !byExternal
        ? await this.prisma.communicationLine.findFirst({
            where: {
              ...lineOwner,
              channel: input.channel,
              isDefault: true,
              isActive: true,
            },
          })
        : undefined;

    const line = byPhone ?? byExternal ?? byDefault;

    const resolvedAgentId = line?.agentId ?? line?.aiAgentId;

    if (!line || !line.aiEnabled || !resolvedAgentId) {
      return undefined;
    }

    const agent = await this.prisma.aiAgent.findFirst({
      where: {
        id: resolvedAgentId,
        isActive: true,
        ...(owner.kind === 'tenant'
          ? { tenantId: owner.tenantId }
          : { ownerScope: 'platform_historical' }),
      },
    });

    if (!agent) {
      return undefined;
    }

    return {
      lineId: line.id,
      externalIdentifier: line.externalIdentifier || line.phoneNumber || '',
      agent: projectAgent(agent),
    };
  }
}
