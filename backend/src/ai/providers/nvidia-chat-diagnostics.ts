const FINISH_REASONS = new Set(['stop', 'length', 'tool_calls', 'content_filter', 'function_call']);

interface ContentSummary {
  content: 'absent' | 'null' | 'non_text' | 'text' | 'empty';
  chars: number;
}

interface MessagesSummary {
  messages: Array<ContentSummary & { role: string; toolCalls?: number }>;
  pendingToolCalls: number;
  orphanToolResults: number;
}

type UsageSummary = Record<string, number | Record<string, number>>;

type ToolCallsShape = 'absent' | 'null' | 'array' | 'malformed';

interface CompletionSummary {
  finishReason?: string;
  content: ContentSummary;
  reasoningContent: ContentSummary;
  toolCalls: number;
  toolCallsShape: ToolCallsShape;
  usage?: UsageSummary;
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function summarizeContent(value: unknown): ContentSummary {
  const content =
    value === undefined
      ? 'absent'
      : value === null
        ? 'null'
        : typeof value !== 'string'
          ? 'non_text'
          : value.trim()
            ? 'text'
            : 'empty';
  return { content, chars: typeof value === 'string' ? value.length : 0 };
}

export function summarizeMessages(value: unknown): MessagesSummary {
  const pending = new Set<string>();
  let orphanToolResults = 0;
  const messages = (Array.isArray(value) ? value : []).map((entry: unknown) => {
    const message = record(entry);
    const role = message?.role;
    const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    if (role === 'assistant') {
      for (const call of calls) {
        const id = record(call)?.id;
        if (typeof id === 'string' && id) pending.add(id);
      }
    }
    if (role === 'tool') {
      const id = message?.tool_call_id;
      if (typeof id !== 'string' || !pending.delete(id)) orphanToolResults += 1;
    }
    return {
      role:
        role === 'system' || role === 'user' || role === 'assistant' || role === 'tool'
          ? role
          : 'unknown',
      ...summarizeContent(message?.content),
      ...(calls.length ? { toolCalls: calls.length } : {}),
    };
  });
  return { messages, pendingToolCalls: pending.size, orphanToolResults };
}

function numericFields(value: unknown, keys: string[]): Record<string, number> {
  const fields = record(value);
  return Object.fromEntries(
    keys.flatMap((key) => {
      const count = fields?.[key];
      return typeof count === 'number' && Number.isFinite(count) ? [[key, count]] : [];
    }),
  );
}

export function summarizeUsage(value: unknown): UsageSummary | undefined {
  const usage = record(value);
  if (!usage) return undefined;
  return {
    ...numericFields(usage, [
      'prompt_tokens',
      'completion_tokens',
      'total_tokens',
      'reasoning_tokens',
    ]),
    ...(record(usage.prompt_tokens_details)
      ? {
          prompt_tokens_details: numericFields(usage.prompt_tokens_details, [
            'cached_tokens',
            'audio_tokens',
          ]),
        }
      : {}),
    ...(record(usage.completion_tokens_details)
      ? {
          completion_tokens_details: numericFields(usage.completion_tokens_details, [
            'reasoning_tokens',
            'audio_tokens',
            'accepted_prediction_tokens',
            'rejected_prediction_tokens',
          ]),
        }
      : {}),
  };
}

export function safeFinishReason(value: unknown): string | undefined {
  return typeof value === 'string' && FINISH_REASONS.has(value) ? value : undefined;
}

export function safeHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599
    ? value
    : undefined;
}

export function toolCallsShape(value: unknown): ToolCallsShape {
  if (value === undefined) return 'absent';
  if (value === null) return 'null';
  return Array.isArray(value) && value.every((call) => record(call)) ? 'array' : 'malformed';
}

export function summarizeCompletion(value: unknown): CompletionSummary {
  const root = record(value);
  const choice = Array.isArray(root?.choices) ? record(root.choices[0]) : undefined;
  const message = record(choice?.message);
  return {
    finishReason: safeFinishReason(choice?.finish_reason),
    content: summarizeContent(message?.content),
    reasoningContent: summarizeContent(message?.reasoning_content),
    toolCalls: Array.isArray(message?.tool_calls) ? message.tool_calls.length : 0,
    toolCallsShape: toolCallsShape(message?.tool_calls),
    usage: summarizeUsage(root?.usage),
  };
}

export class StreamContentSummary {
  private summary = summarizeContent(undefined);

  add(value: unknown): void {
    if (value === undefined) return;
    const next = summarizeContent(value);
    this.summary = {
      content: this.summary.content === 'text' ? 'text' : next.content,
      chars: this.summary.chars + next.chars,
    };
  }

  get result(): ContentSummary {
    return this.summary;
  }
}
