import type { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export interface BillingAuditEntry {
  actorId?: string | null;
  action: string;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown>;
}

/** Append-only audit evidence, always written in the caller's transaction. */
export async function writeBillingAudit(tx: Tx, entry: BillingAuditEntry): Promise<void> {
  await tx.auditLog.create({
    data: {
      actorId: entry.actorId ?? null,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      metadata: entry.metadata as Prisma.InputJsonValue,
    },
  });
}
