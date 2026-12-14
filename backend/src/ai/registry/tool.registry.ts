import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../services/prisma.service';
import type { AIToolDefinition } from '../core/types';
import { safeToolInputSchema } from '../security/tool-input-schema';

export interface ExecutionToolBinding extends AIToolDefinition {
  bindingId: string;
  updatedAt: Date;
}

export class ToolRegistry {
  constructor(private readonly prisma: PrismaService) {}

  /** Historical definition lookup. A definition never grants invocation authority. */
  async getToolsForTopic(topicId: string): Promise<AIToolDefinition[]> {
    return this.getExecutionBindings(this.prisma, topicId);
  }

  /**
   * Use canonical columns; the legacy config bag and credentials are not model
   * input. `owner` selects the configuration partition: platform-historical
   * rows (default) or a single tenant's rows. It is always derived server-side.
   */
  async getExecutionBindings(
    tx: Prisma.TransactionClient,
    topicId: string,
    owner:
      | { ownerScope: 'platform_historical' }
      | { ownerScope: 'tenant'; tenantId: string } = { ownerScope: 'platform_historical' },
  ): Promise<ExecutionToolBinding[]> {
    const ownerFilter =
      owner.ownerScope === 'tenant'
        ? { ownerScope: 'tenant' as const, tenantId: owner.tenantId }
        : { ownerScope: 'platform_historical' as const };
    const rows = await tx.aiTopicTool.findMany({
      where: {
        topicId,
        isActive: true,
        topic: ownerFilter,
        tool: { ...ownerFilter, isActive: true },
      },
      include: {
        tool: {
          select: {
            id: true,
            name: true,
            description: true,
            kind: true,
            type: true,
            internalKey: true,
            timeoutMs: true,
            inputSchema: true,
            updatedAt: true,
          },
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    return rows.map(({ id: bindingId, tool }) => ({
      id: tool.id,
      bindingId,
      name: tool.name,
      description: tool.description,
      kind: tool.kind === 'internal' && tool.type === 'internal' ? 'internal' : 'external',
      internalKey: tool.internalKey ?? undefined,
      timeoutMs: tool.timeoutMs,
      allowlistDomains: [],
      inputSchema: safeToolInputSchema(tool.inputSchema),
      updatedAt: tool.updatedAt,
    }));
  }
}
