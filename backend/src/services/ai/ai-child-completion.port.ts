import type { Prisma } from '@prisma/client';

/**
 * Phase 2.8D.3C - durable parent/child coordination.
 *
 * The AI worker finalizes a child run and settles its waiting workflow step in
 * the SAME transaction through this port. It is not a business wait: no
 * `WorkflowWait` exists and no event resumes a workflow in this checkpoint.
 */
export interface AiChildCompletionPort {
  settle(tx: Prisma.TransactionClient, aiRunId: string): Promise<void>;
}
