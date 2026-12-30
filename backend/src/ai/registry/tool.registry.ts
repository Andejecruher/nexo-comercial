import { PrismaService } from '../../services/prisma.service';
import { visibleTopicTools } from '../../database/ai-tool-scope';
import { requireTenantId } from '../../database/tenant-context';
import { AIToolDefinition } from '../core/types';
import { getInternalToolContract } from './internal-tool.catalog';
import {
  isCommerceToolAllowed,
  isCommerceToolName,
  type CommerceProfile,
  commerceInputSchema,
  customerContactInputSchema,
} from './commerce-tool.registry';

const toMethod = (value: string | undefined): 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' => {
  if (
    value === 'GET' ||
    value === 'POST' ||
    value === 'PUT' ||
    value === 'PATCH' ||
    value === 'DELETE'
  ) {
    return value;
  }
  return 'POST';
};

const asObject = (value: unknown): Record<string, unknown> | undefined => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
};

const asStringRecord = (value: unknown): Record<string, string> | undefined => {
  const obj = asObject(value);
  if (!obj) {
    return undefined;
  }
  const entries = Object.entries(obj).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

const asStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.every((item) => typeof item === 'string') ? value : undefined;
};

const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' ? value : undefined;

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

export class ToolRegistry {
  constructor(private readonly prisma: PrismaService) {}

  async getToolsForTopic(
    topicId: string,
    profile: CommerceProfile = 'customer',
  ): Promise<AIToolDefinition[]> {
    const tenantId = requireTenantId();
    const links = await this.prisma.aiTopicTool.findMany({
      where: {
        topicId,
        topic: { tenantId },
        ...visibleTopicTools(tenantId),
        isActive: true,
        AND: [{ tool: { isActive: true } }],
      },
      include: { tool: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });

    const visibleLinks = links.filter(({ tool }) =>
      tool.kind === 'internal' ? tool.tenantId === null : tool.tenantId === tenantId,
    );
    const definitions: AIToolDefinition[] = visibleLinks.map((link) => {
      const config = asObject(link.tool.config) ?? {};

      const externalMethod = toMethod(
        asString(config.externalMethod) ??
          asString(config.method) ??
          link.tool.externalMethod ??
          undefined,
      );

      return {
        id: link.tool.id,
        tenantId: link.tool.tenantId,
        name: link.tool.name,
        description: link.tool.description,
        kind: link.tool.kind,
        internalKey: asString(config.internalKey) ?? link.tool.internalKey ?? undefined,
        externalUrl:
          asString(config.externalUrl) ??
          asString(config.url) ??
          link.tool.externalUrl ??
          undefined,
        externalMethod,
        externalHeaders:
          asStringRecord(config.externalHeaders) ??
          asStringRecord(config.headers) ??
          asStringRecord(link.tool.externalHeaders) ??
          undefined,
        externalAuthEnvKey:
          asString(config.externalAuthEnvKey) ??
          asString(config.authEnvKey) ??
          link.tool.externalAuthEnvKey ??
          undefined,
        timeoutMs: asNumber(config.timeoutMs) ?? link.tool.timeoutMs,
        allowlistDomains:
          asStringArray(config.allowlistDomains) ??
          asStringArray(config.allowlist) ??
          link.tool.allowlistDomains,
        inputSchema:
          asObject(config.inputSchema) ??
          asObject(config.input) ??
          asObject(link.tool.inputSchema) ??
          undefined,
        outputSchema:
          asObject(config.outputSchema) ??
          asObject(config.output) ??
          asObject(link.tool.outputSchema) ??
          undefined,
        effectClass: (() => {
          const ec =
            asString(config.effectClass) ??
            asString(config.effect_class) ??
            asString((link.tool as unknown as { effectClass?: string }).effectClass);
          const allowed = [
            'llm_generation',
            'verified_read',
            'idempotent_write',
            'non_idempotent_write',
            'unknown',
          ];
          return allowed.includes(ec ?? '') ? (ec as AIToolDefinition['effectClass']) : undefined;
        })(),
      };
    });
    return definitions.flatMap((definition) => {
      if (definition.kind === 'external') return [definition];
      if (
        definition.internalKey &&
        isCommerceToolName(definition.internalKey) &&
        !isCommerceToolAllowed(definition.internalKey, profile)
      )
        return [];
      const contract = getInternalToolContract(definition.internalKey);
      if (!contract) return [];
      // Un seed viejo o una configuración persistida no puede reabrir el input de identidad.
      return [
        {
          ...definition,
          ...(profile === 'customer' && definition.internalKey === 'create_contact'
            ? {
                description:
                  'Registra el contacto de esta conversación con su nombre y, si lo proporcionó, su correo. El teléfono lo aporta el servidor. Devuelve contact_id para create_order.',
                inputSchema: commerceInputSchema(customerContactInputSchema),
              }
            : { description: contract.description, inputSchema: contract.inputSchema }),
        },
      ];
    });
  }
}
