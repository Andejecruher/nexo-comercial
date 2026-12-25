import type { Prisma } from '@prisma/client';
import { INTERNAL_TOOL_CATALOG } from '../registry/internal-tool.catalog';

type GlobalToolTransaction = Pick<Prisma.TransactionClient, '$executeRaw'> & {
  aiTool: {
    findFirst(args: {
      where: { tenantId: null; internalKey: string };
      select: { id: true };
    }): Promise<{ id: string } | null>;
    update(args: { where: { id: string }; data: Prisma.AiToolUncheckedCreateInput }): Promise<unknown>;
    create(args: { data: Prisma.AiToolUncheckedCreateInput }): Promise<unknown>;
  };
};

/** Synchronizes system tools inside a short, read-committed system transaction. */
export async function ensureGlobalInternalTools(tx: GlobalToolTransaction): Promise<void> {
  // The global unique index is on name, not internalKey. Serialize the
  // lookup and write so both seed and onboarding preserve existing tool IDs.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'ai:global-internal-tools'}, 0))`;

  for (const [internalKey, contract] of Object.entries(INTERNAL_TOOL_CATALOG)) {
    const body = {
      name: internalKey,
      description: contract.description,
      type: 'internal',
      kind: 'internal',
      executionType: 'function',
      internalKey,
      timeoutMs: 8000,
      allowlistDomains: [],
      inputSchema: contract.inputSchema as Prisma.InputJsonValue,
      outputSchema: { type: 'object' },
      config: { type: 'internal', internalKey },
      isActive: true,
      tenantId: null,
    } satisfies Prisma.AiToolUncheckedCreateInput;
    const existing = await tx.aiTool.findFirst({
      where: { tenantId: null, internalKey },
      select: { id: true },
    });
    if (existing) {
      await tx.aiTool.update({ where: { id: existing.id }, data: body });
    } else {
      await tx.aiTool.create({ data: body });
    }
  }
}
