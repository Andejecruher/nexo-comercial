import * as crypto from 'crypto';

import { AIProviderInput, AIResponse, AIStreamChunk, AIToolCall } from '../core/types';
import { BaseProvider, ProviderRequest } from './base.provider';

type AnthropicConstructor = new (params: { apiKey: string }) => {
  messages: {
    create: (
      payload: Record<string, unknown>,
      requestOptions?: { signal: AbortSignal },
    ) => ProviderRequest;
  };
};

export class AnthropicProvider extends BaseProvider {
  private buildMessages(input: AIProviderInput): {
    system?: string;
    messages: Array<{ role: string; content: string }>;
  } {
    const system = input.messages.find((msg) => msg.role === 'system')?.content;
    const messages = input.messages
      .filter((msg) => msg.role !== 'system')
      .map((msg) => ({ role: msg.role === 'tool' ? 'assistant' : msg.role, content: msg.content }));

    return { system, messages };
  }

  private async consumeStream(
    stream: AsyncIterable<unknown>,
    onChunk?: (chunk: AIStreamChunk) => Promise<void> | void,
    requestId?: string,
  ): Promise<AIResponse> {
    let text = '';
    let chunkCount = 0;
    let usage: AIResponse['usage'];
    let reportedModel: string | undefined;
    let finishReason: string | undefined;

    const thinkingBlocks = new Map<number, string>();
    const redactedThinkingBlocks = new Set<number>();
    const toolStates: Record<
      number,
      { id?: string; name?: string; inputJson: string; inputObject?: Record<string, unknown> }
    > = {};

    for await (const event of stream) {
      if (!event || typeof event !== 'object') {
        continue;
      }

      const root = event as Record<string, unknown>;
      chunkCount += 1;
      usage = this.mergeUsage(root.usage, usage);
      const type = root.type;

      if (type === 'message_start' && root.message && typeof root.message === 'object') {
        const message = root.message as Record<string, unknown>;
        reportedModel = this.nonEmptyString(message.model) ?? reportedModel;
        usage = this.mergeUsage(message.usage, usage);
      }

      if (type === 'message_delta' && root.delta && typeof root.delta === 'object') {
        const delta = root.delta as Record<string, unknown>;
        finishReason = this.nonEmptyString(delta.stop_reason) ?? finishReason;
      }

      if (type === 'content_block_start') {
        const index = typeof root.index === 'number' ? root.index : 0;
        const block =
          root.content_block && typeof root.content_block === 'object'
            ? (root.content_block as Record<string, unknown>)
            : undefined;
        if (!block || typeof block.type !== 'string') {
          continue;
        }

        if (block.type === 'thinking' && typeof block.thinking === 'string') {
          thinkingBlocks.set(index, block.thinking);
        }
        if (block.type === 'redacted_thinking') {
          redactedThinkingBlocks.add(index);
        }

        if (block.type === 'tool_use') {
          toolStates[index] = {
            id: typeof block.id === 'string' ? block.id : undefined,
            name: typeof block.name === 'string' ? block.name : undefined,
            inputJson: '',
            inputObject:
              block.input && typeof block.input === 'object' && !Array.isArray(block.input)
                ? (block.input as Record<string, unknown>)
                : undefined,
          };
        }
      }

      if (type === 'content_block_delta') {
        const index = typeof root.index === 'number' ? root.index : 0;
        const delta =
          root.delta && typeof root.delta === 'object'
            ? (root.delta as Record<string, unknown>)
            : undefined;
        if (!delta || typeof delta.type !== 'string') {
          continue;
        }

        if (
          delta.type === 'thinking_delta' &&
          typeof delta.thinking === 'string' &&
          !redactedThinkingBlocks.has(index)
        ) {
          thinkingBlocks.set(index, (thinkingBlocks.get(index) ?? '') + delta.thinking);
        }

        if (
          delta.type === 'text_delta' &&
          typeof delta.text === 'string' &&
          delta.text.length > 0
        ) {
          text += delta.text;
          if (onChunk) {
            await onChunk({
              textDelta: delta.text,
              accumulatedText: text,
              raw: root,
            });
          }
        }

        if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          const state = toolStates[index] ?? {
            id: undefined,
            name: undefined,
            inputJson: '',
            inputObject: undefined,
          };
          state.inputJson += delta.partial_json;
          toolStates[index] = state;
        }
      }
    }

    const toolCalls: AIToolCall[] = Object.entries(toolStates)
      .map(([index, value]): AIToolCall | undefined => {
        if (!value.name) {
          return undefined;
        }
        const inputValue =
          value.inputJson.length > 0
            ? this.parseToolInput(value.inputJson)
            : (value.inputObject ?? {});
        const providerToolCallId = this.nonEmptyString(value.id);

        return {
          id: value.id ?? `anthropic-tool-${index}`,
          ...(providerToolCallId ? { providerToolCallId } : {}),
          name: value.name,
          input: inputValue,
        };
      })
      .filter((value): value is AIToolCall => value !== undefined);

    const reasoning = this.nonEmptyString(
      [...thinkingBlocks.entries()]
        .sort(([left], [right]) => left - right)
        .map(([, block]) => block)
        .filter((block) => block.trim())
        .join('\n'),
    );
    return {
      text: text.trim(),
      ...(reasoning !== undefined ? { reasoning } : {}),
      toolCalls,
      usage: this.completeUsage(usage),
      finishReason,
      reportedModel,
      requestId,
      raw: {
        streamed: true,
        chunkCount,
      },
    };
  }

  async generate(input: AIProviderInput): Promise<AIResponse> {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      return this.unavailable('ANTHROPIC_API_KEY is missing');
    }

    let AnthropicClient: AnthropicConstructor | undefined;

    try {
      const moduleName = '@anthropic-ai/sdk';
      const mod = (await import(moduleName)) as { default?: unknown };
      if (typeof mod.default === 'function') {
        AnthropicClient = mod.default as AnthropicConstructor;
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return this.unavailable(`@anthropic-ai/sdk import failed: ${detail}`);
    }

    if (!AnthropicClient) {
      return this.unavailable('anthropic SDK export not available');
    }

    const client = new AnthropicClient({ apiKey });
    const { system, messages } = this.buildMessages(input);

    const payload: Record<string, unknown> = {
      model: input.model,
      max_tokens: input.maxTokens ?? 512,
      temperature: input.temperature,
      top_p: input.topP,
      top_k: input.topK,
      ...(system ? { system } : {}),
      messages,
      tools: input.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema ?? { type: 'object', additionalProperties: true },
      })),
    };

    if (input.stream) {
      payload.stream = true;
    }

    const request = input.abortSignal
      ? client.messages.create(payload, { signal: input.abortSignal })
      : client.messages.create(payload);
    const { data: response, requestId } = await this.resolveRequest(request, 'request-id');

    if (input.stream) {
      if (!this.isAsyncIterable(response)) {
        return this.unavailable('Anthropic stream mode is not available for this response');
      }
      return this.consumeStream(response, input.onChunk, requestId);
    }

    const root = response as Record<string, unknown>;
    const blocks = Array.isArray(root.content) ? root.content : [];

    const textParts: string[] = [];
    const thinkingParts: string[] = [];
    const toolCalls = blocks
      .filter((block) => block && typeof block === 'object')
      .flatMap((block) => {
        const rec = block as Record<string, unknown>;
        if (rec.type === 'text' && typeof rec.text === 'string') {
          textParts.push(rec.text);
          return [];
        }

        if (rec.type === 'thinking' && typeof rec.thinking === 'string' && rec.thinking.trim()) {
          thinkingParts.push(rec.thinking);
          return [];
        }

        if (rec.type === 'tool_use' && typeof rec.name === 'string') {
          const providerToolCallId = this.nonEmptyString(rec.id);
          return [
            {
              id: typeof rec.id === 'string' ? rec.id : crypto.randomUUID(),
              ...(providerToolCallId ? { providerToolCallId } : {}),
              name: rec.name,
              input: this.parseToolInput(rec.input),
            },
          ];
        }

        return [];
      });

    const reasoning = this.nonEmptyString(thinkingParts.join('\n'));
    return {
      text: textParts.join('\n').trim(),
      ...(reasoning !== undefined ? { reasoning } : {}),
      toolCalls,
      usage: this.completeUsage(this.mergeUsage(root.usage)),
      finishReason: this.nonEmptyString(root.stop_reason),
      reportedModel: this.nonEmptyString(root.model),
      requestId,
      raw: root,
    };
  }
}
