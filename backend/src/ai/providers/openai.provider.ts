import { env } from '../../config/env.config';
import { AIProviderInput, AIResponse, AIStreamChunk, AIToolCall } from '../core/types';
import { BaseProvider, ProviderRequest } from './base.provider';

const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const SAFE_ERROR_CODES = new Set([
  'context_length_exceeded',
  'insufficient_quota',
  'invalid_api_key',
  'model_not_found',
  'permission_denied',
  'rate_limit_exceeded',
]);
const SAFE_ERROR_TYPES = new Set([
  'authentication_error',
  'insufficient_quota',
  'invalid_request_error',
  'permission_error',
  'rate_limit_error',
  'server_error',
]);
const LOGGABLE_REQUEST_ID = /^(?:req_[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;

type OpenAIConstructor = new (params: { apiKey: string; baseURL: string; logLevel: 'off' }) => {
  chat: {
    completions: {
      create: (
        payload: Record<string, unknown>,
        requestOptions?: { signal: AbortSignal },
      ) => ProviderRequest;
    };
  };
};

function containsApiKeyFragment(requestId: string, apiKey: string): boolean {
  const key = apiKey.toLowerCase();
  const id = requestId.toLowerCase();
  const fragmentLength = Math.min(8, key.length);
  for (let offset = 0; offset <= id.length - fragmentLength; offset += 1) {
    if (key.includes(id.slice(offset, offset + fragmentLength))) return true;
  }
  return false;
}

function logApiError(error: unknown, apiKey: string): void {
  const fields = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const { status, code, type, requestID } = fields;
  const safeRequestId =
    typeof requestID === 'string' &&
    LOGGABLE_REQUEST_ID.test(requestID) &&
    !containsApiKeyFragment(requestID, apiKey);

  console.error('[OpenAIProvider] Error during API call', {
    ...(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
      ? { status }
      : {}),
    ...(typeof code === 'string' && SAFE_ERROR_CODES.has(code) ? { code } : {}),
    ...(typeof type === 'string' && SAFE_ERROR_TYPES.has(type) ? { type } : {}),
    ...(safeRequestId ? { requestId: requestID } : {}),
  });
}

function rejectsUsageStreamOption(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { status, param } = error as Record<string, unknown>;
  return (
    (status === 400 || status === 422) &&
    (param === 'stream_options' || param === 'stream_options.include_usage')
  );
}

export class OpenAIProvider extends BaseProvider {
  constructor(
    private readonly config: {
      baseURL?: string;
    } = {},
  ) {
    super();
  }

  private buildBasePayload(input: AIProviderInput): Record<string, unknown> {
    const chatTemplateKwargs =
      input.chatTemplateKwargs && Object.keys(input.chatTemplateKwargs).length > 0
        ? input.chatTemplateKwargs
        : undefined;

    return {
      model: input.model,
      temperature: input.temperature || 1,
      top_p: input.topP || 1,
      frequency_penalty: input.frequencyPenalty || 0,
      presence_penalty: input.presencePenalty || 0,
      max_tokens: input.maxTokens,
      messages: input.messages.map((m) => ({
        role: m.role === 'tool' ? 'tool' : m.role,
        content: m.content,
        ...(m.role === 'tool' && m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
        ...(m.name ? { name: m.name } : {}),
      })),
      chat_template_kwargs: chatTemplateKwargs,
      stream: input.stream === true,
      tools: input.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema ?? { type: 'object', additionalProperties: true },
        },
      })),
      tool_choice: input.tools.length > 0 ? 'auto' : undefined,
    };
  }

  private extractMessageResponse(root: Record<string, unknown>, requestId?: string): AIResponse {
    const choices = Array.isArray(root.choices) ? root.choices : [];
    const first =
      choices[0] && typeof choices[0] === 'object'
        ? (choices[0] as Record<string, unknown>)
        : undefined;
    const message =
      first?.message && typeof first.message === 'object'
        ? (first.message as Record<string, unknown>)
        : undefined;

    return {
      text: this.toText(message?.content),
      toolCalls: this.normalizeToolCalls(message?.tool_calls),
      usage: this.completeUsage(this.mergeUsage(root.usage)),
      finishReason: this.nonEmptyString(first?.finish_reason),
      reportedModel: this.nonEmptyString(root.model),
      requestId,
      raw: root,
    };
  }

  private async consumeStream(
    stream: AsyncIterable<unknown>,
    onChunk?: (chunk: AIStreamChunk) => Promise<void> | void,
    requestId?: string,
  ): Promise<AIResponse> {
    let text = '';
    let lastChunk: Record<string, unknown> | undefined;
    let chunkCount = 0;
    let usage: AIResponse['usage'];
    let reportedModel: string | undefined;
    let finishReason: string | undefined;

    const toolStates: Record<number, { id?: string; name?: string; argumentsText: string }> = {};

    for await (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') {
        continue;
      }

      const root = chunk as Record<string, unknown>;
      lastChunk = root;
      chunkCount += 1;
      usage = this.mergeUsage(root.usage, usage);
      reportedModel = this.nonEmptyString(root.model) ?? reportedModel;

      const choices = Array.isArray(root.choices) ? root.choices : [];
      for (const choice of choices) {
        if (!choice || typeof choice !== 'object') continue;
        const choiceRecord = choice as Record<string, unknown>;
        if (choiceRecord.index === 0 || choiceRecord.index === undefined) {
          finishReason = this.nonEmptyString(choiceRecord.finish_reason) ?? finishReason;
        }
        const delta =
          choiceRecord.delta && typeof choiceRecord.delta === 'object'
            ? (choiceRecord.delta as Record<string, unknown>)
            : undefined;

        if (!delta) continue;

        // Emit reasoning_content first (NVIDIA NIM extended field)
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
          text += delta.reasoning_content;
          if (onChunk) {
            await onChunk({
              textDelta: delta.reasoning_content,
              accumulatedText: text,
              raw: root,
            });
          }
        }

        if (typeof delta.content === 'string' && delta.content.length > 0) {
          text += delta.content;
          if (onChunk) {
            await onChunk({
              textDelta: delta.content,
              accumulatedText: text,
              raw: root,
            });
          }
        }

        const deltaToolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
        for (const item of deltaToolCalls) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const index = typeof rec.index === 'number' ? rec.index : 0;
          const state = toolStates[index] ?? {
            id: undefined,
            name: undefined,
            argumentsText: '',
          };

          if (typeof rec.id === 'string') {
            state.id = rec.id;
          }

          const fn =
            rec.function && typeof rec.function === 'object'
              ? (rec.function as Record<string, unknown>)
              : undefined;

          if (fn) {
            if (typeof fn.name === 'string') {
              state.name = fn.name;
            }
            if (typeof fn.arguments === 'string') {
              state.argumentsText += fn.arguments;
            }
          }

          toolStates[index] = state;
        }
      }
    }

    const toolCalls: AIToolCall[] = Object.entries(toolStates)
      .map(([index, value]): AIToolCall | undefined => {
        if (!value.name) {
          return undefined;
        }
        const providerToolCallId = this.nonEmptyString(value.id);
        return {
          id: value.id ?? `stream-tool-${index}`,
          ...(providerToolCallId ? { providerToolCallId } : {}),
          name: value.name,
          input: this.parseToolInput(value.argumentsText),
        };
      })
      .filter((value): value is AIToolCall => value !== undefined);

    return {
      text: text.trim(),
      toolCalls,
      usage: this.completeUsage(usage),
      finishReason,
      reportedModel,
      requestId,
      raw: {
        streamed: true,
        chunkCount,
        lastChunk: lastChunk ?? {},
      },
    };
  }

  async generate(input: AIProviderInput): Promise<AIResponse> {
    const apiKey = env.NVIDIA_API_KEY;
    if (!apiKey) {
      return this.unavailable('NVIDIA_API_KEY is missing');
    }

    const baseURL = this.config.baseURL ?? NVIDIA_BASE_URL;
    if (baseURL !== NVIDIA_BASE_URL) {
      throw new Error(
        `OpenAIProvider: baseURL must be exactly "${NVIDIA_BASE_URL}", got "${baseURL}"`,
      );
    }

    let OpenAIClient: OpenAIConstructor | undefined;

    try {
      const moduleName = 'openai';
      const mod = (await import(moduleName)) as { default?: unknown };
      if (typeof mod.default === 'function') {
        OpenAIClient = mod.default as OpenAIConstructor;
      }
    } catch (err) {
      console.error('[OpenAIProvider] Failed to import OpenAI SDK');
      const detail = err instanceof Error ? err.message : String(err);
      return this.unavailable(`openai SDK import failed: ${detail}`);
    }

    if (!OpenAIClient) {
      return this.unavailable('openai SDK export not available');
    }

    const client = new OpenAIClient({ apiKey, baseURL, logLevel: 'off' });

    const payload = this.buildBasePayload(input);
    const send = (body: Record<string, unknown>) => {
      const request = input.abortSignal
        ? client.chat.completions.create(body, { signal: input.abortSignal })
        : client.chat.completions.create(body);
      return this.resolveRequest(request, 'x-request-id');
    };

    let completion: unknown;
    let requestId: string | undefined;
    try {
      try {
        ({ data: completion, requestId } = await send(
          input.stream ? { ...payload, stream_options: { include_usage: true } } : payload,
        ));
      } catch (error) {
        // Only retry a validation rejection for the optional flag, before a stream exists.
        if (!input.stream || input.abortSignal?.aborted || !rejectsUsageStreamOption(error)) {
          throw error;
        }
        ({ data: completion, requestId } = await send(payload));
      }
    } catch (err: unknown) {
      logApiError(err, apiKey);
      throw err;
    }

    if (input.stream) {
      if (!this.isAsyncIterable(completion)) {
        return this.unavailable('OpenAI stream mode is not available for this response');
      }
      return this.consumeStream(completion, input.onChunk, requestId);
    }

    const root = completion as Record<string, unknown>;
    return this.extractMessageResponse(root, requestId);
  }
}
