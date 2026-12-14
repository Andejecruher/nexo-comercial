import type { Prisma } from '@prisma/client';
import type { AiChildCompletionPort } from '../ai/ai-child-completion.port';
import type { PrismaService } from '../prisma.service';
import { WorkflowExecutionRepository } from './workflow-execution.repository';

/**
 * The AI worker's parent-settlement hook. It lives in the workflow module so
 * the AI worker depends only on the port, never on workflow internals.
 */
export class WorkflowAiChildCompletion implements AiChildCompletionPort {
  private readonly repository: WorkflowExecutionRepository;

  constructor(prisma: PrismaService) {
    this.repository = new WorkflowExecutionRepository(prisma);
  }

  async settle(tx: Prisma.TransactionClient, aiRunId: string): Promise<void> {
    await this.repository.settleAiChild(tx, aiRunId);
  }
}
