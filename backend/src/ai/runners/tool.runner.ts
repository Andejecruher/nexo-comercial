import type { AIToolCall, AIToolDefinition } from '../core/types';
import type {
  AiExecutionAuthorization,
  AiExecutionScope,
} from '../security/ai-execution-authorization';

export interface ToolRunnerContext {
  conversationId: string;
  correlationId: string;
  execution?: AiExecutionScope;
  invocationOrdinal?: number;
  abortSignal?: AbortSignal;
}

export class ToolRunner {
  constructor(private readonly authorization: AiExecutionAuthorization) {}

  async execute(
    runId: string,
    call: AIToolCall,
    _advertisedTools: readonly AIToolDefinition[],
    context?: ToolRunnerContext,
  ): Promise<Record<string, unknown>> {
    if (context?.execution?.executionId !== runId || context.invocationOrdinal === undefined) {
      return { error: 'AI_TOOL_DENIED', reason: 'invalid_scope' };
    }
    return this.authorization.invoke(
      context.execution,
      context.invocationOrdinal,
      call,
      context.abortSignal,
    );
  }
}
