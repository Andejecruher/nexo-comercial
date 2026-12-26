import * as crypto from 'crypto';

import { AIProvider, AIProviderInput, AIResponse, AIToolCall, AIUsage } from '../core/types';

export type ProviderRequest = Promise<unknown> & {
  withResponse?: () => Promise<{
    data: unknown;
    request_id?: unknown;
    response?: { headers: Pick<Headers, 'get'>; status?: number };
  }>;
};

export abstract class BaseProvider implements AIProvider {
  abstract generate(input: AIProviderInput): Promise<AIResponse>;

  protected nonEmptyString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value : undefined;
  }

  protected async resolveRequest(
    request: ProviderRequest,
    requestIdHeader: string,
  ): Promise<{ data: unknown; requestId?: string; httpStatus?: number }> {
    const result = request.withResponse ? await request.withResponse() : undefined;
    const data = result ? result.data : await request;
    const sdkRequestId =
      data && typeof data === 'object' && '_request_id' in data ? data._request_id : undefined;
    return {
      data,
      httpStatus: result?.response?.status,
      requestId:
        this.nonEmptyString(result?.request_id) ??
        this.nonEmptyString(result?.response?.headers.get(requestIdHeader)) ??
        this.nonEmptyString(sdkRequestId),
    };
  }

  protected toNumber(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }

    if (typeof value === 'string' && value.trim().length > 0) {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : undefined;
    }

    return undefined;
  }

  protected mergeUsage(value: unknown, previous?: AIUsage): AIUsage | undefined {
    if (!value || typeof value !== 'object') {
      return previous;
    }

    const rec = value as Record<string, unknown>;
    const usage: AIUsage = {
      inputTokens: this.toNumber(rec.prompt_tokens ?? rec.input_tokens) ?? previous?.inputTokens,
      outputTokens:
        this.toNumber(rec.completion_tokens ?? rec.output_tokens) ?? previous?.outputTokens,
      totalTokens: this.toNumber(rec.total_tokens) ?? previous?.totalTokens,
    };

    if (
      usage.inputTokens === undefined &&
      usage.outputTokens === undefined &&
      usage.totalTokens === undefined
    ) {
      return undefined;
    }

    return usage;
  }

  protected completeUsage(usage?: AIUsage): AIUsage | undefined {
    if (
      usage?.totalTokens === undefined &&
      usage?.inputTokens !== undefined &&
      usage.outputTokens !== undefined
    ) {
      return { ...usage, totalTokens: usage.inputTokens + usage.outputTokens };
    }

    return usage;
  }

  protected isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
    return (
      !!value &&
      typeof value === 'object' &&
      Symbol.asyncIterator in value &&
      typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
    );
  }

  protected toText(value: unknown): string {
    if (typeof value === 'string') {
      return value;
    }
    if (Array.isArray(value)) {
      return value
        .map((item) => this.toText(item))
        .join('\n')
        .trim();
    }
    if (value && typeof value === 'object') {
      const rec = value as Record<string, unknown>;
      if (typeof rec.text === 'string') {
        return rec.text;
      }
      if (typeof rec.content === 'string') {
        return rec.content;
      }
    }
    return '';
  }

  protected parseToolInput(input: unknown): Record<string, unknown> {
    if (typeof input === 'string') {
      try {
        const parsed = JSON.parse(input) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return {};
      }
      return {};
    }

    if (input && typeof input === 'object' && !Array.isArray(input)) {
      return input as Record<string, unknown>;
    }

    return {};
  }

  protected normalizeToolCalls(value: unknown): AIToolCall[] {
    if (!Array.isArray(value)) {
      return [];
    }

    const result: AIToolCall[] = [];
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id : crypto.randomUUID();
      const providerToolCallId = this.nonEmptyString(rec.id);

      const fn =
        rec.function && typeof rec.function === 'object'
          ? (rec.function as Record<string, unknown>)
          : {};

      const name =
        typeof fn.name === 'string' ? fn.name : typeof rec.name === 'string' ? rec.name : '';

      if (!name) continue;

      const argumentsValue = fn.arguments ?? rec.input ?? rec.arguments;
      result.push({
        id,
        ...(providerToolCallId ? { providerToolCallId } : {}),
        name,
        input: this.parseToolInput(argumentsValue),
      });
    }

    return result;
  }

  protected unavailable(reason: string): AIResponse {
    return {
      text: '',
      toolCalls: [],
      raw: { reason },
      providerUnavailable: true,
    };
  }
}
