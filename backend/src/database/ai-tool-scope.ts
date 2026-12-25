import type { Prisma } from '@prisma/client';

export function visibleAiTools(tenantId: string): Prisma.AiToolWhereInput {
  return { OR: [{ tenantId }, { tenantId: null, kind: 'internal' }] };
}

export function visibleTopicTools(tenantId: string): Prisma.AiTopicToolWhereInput {
  // The DB check guarantees that internal implies NULL owner. Avoid placing a
  // NULL owner filter under a relation in a tenant-scoped link query.
  return { tenantId, tool: { OR: [{ kind: 'internal' }, { tenantId }] } };
}
