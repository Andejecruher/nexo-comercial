import type { PrismaService } from '../prisma.service';
import type { AiExecutionDispatcher } from './ai-execution-producer.service';

/**
 * Phase 2.8D.3B - durable dispatcher port.
 *
 * The admission transaction already committed the `pending` AiRun, so this
 * class never creates work and never compensates for a failed wake-up. It only
 * verifies the durable intent and optionally pokes an in-process consumer.
 * A worker that restarts discovers the row from PostgreSQL regardless.
 */
export class DurableAiExecutionDispatcher implements AiExecutionDispatcher {
  constructor(
    private readonly prisma: PrismaService,
    private readonly wake?: (tenantId: string) => void,
  ) {}

  async submit(input: {
    tenantId: string;
    executionId: string;
    correlationId: string;
  }): Promise<void> {
    const pending = await this.prisma.aiRun.findFirst({
      where: {
        id: input.executionId,
        status: 'pending',
        conversation: { tenantId: input.tenantId },
      },
      select: { id: true },
    });
    // Already claimed or settled: replay is a no-op, never a second execution.
    if (!pending) return;
    this.wake?.(input.tenantId);
  }
}
