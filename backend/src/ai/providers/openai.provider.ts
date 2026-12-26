import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.config';
import { NVIDIA_MODELS } from '../config/multimodal-prompts';
import { AIProviderInput, AIResponse, AIStreamChunk, AIToolCall } from '../core/types';
import { BaseProvider, ProviderRequest } from './base.provider';
import {
  record,
  safeFinishReason,
  safeHttpStatus,
  StreamContentSummary,
  summarizeCompletion,
  summarizeMessages,
  summarizeUsage,
  toolCallsShape,
} from './nvidia-chat-diagnostics';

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
  const requestId = loggableRequestId(requestID, apiKey);

  console.error('[OpenAIProvider] Error during API call', {
    ...(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
      ? { status }
      : {}),
    ...(typeof code === 'string' && SAFE_ERROR_CODES.has(code) ? { code } : {}),
    ...(typeof type === 'string' && SAFE_ERROR_TYPES.has(type) ? { type } : {}),
    ...(requestId ? { requestId } : {}),
  });
}

function loggableRequestId(value: unknown, apiKey: string): string | undefined {
  return typeof value === 'string' &&
    LOGGABLE_REQUEST_ID.test(value) &&
    !containsApiKeyFragment(value, apiKey)
    ? value
    : undefined;
}

function rejectsUsageStreamOption(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { status, param } = error as Record<string, unknown>;
  return (
    (status === 400 || status === 422) &&
    (param === 'stream_options' || param === 'stream_options.include_usage')
  );
}

function reasoningText(fields: Record<string, unknown> | undefined): string | undefined {
  const { reasoning_content: content, reasoning } = fields ?? {};
  if (typeof content === 'string' && content.length > 0) return content;
  return typeof reasoning === 'string' && reasoning.length > 0 ? reasoning : undefined;
}

function withoutStreamReasoning(chunk: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(chunk.choices)) return chunk;
  let changed = false;
  const choices = chunk.choices.map((item: unknown) => {
    const choice = record(item);
    const delta = record(choice?.delta);
    if (!delta || (!('reasoning_content' in delta) && !('reasoning' in delta))) return item;
    const visible = { ...delta };
    delete visible.reasoning_content;
    delete visible.reasoning;
    changed = true;
    return { ...choice, delta: visible };
  });
  return changed ? { ...chunk, choices } : chunk;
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
    const nemotron = input.model === NVIDIA_MODELS.chat;
    const maxTokens = nemotron ? Math.min(input.maxTokens ?? 4096, 4096) : input.maxTokens;
    const thinking =
      nemotron &&
      input.tools.length > 0 &&
      (maxTokens ?? 0) > 512 &&
      chatTemplateKwargs?.enable_thinking !== false;

    return {
      model: input.model,
      temperature: input.temperature || 1,
      top_p: input.topP || 1,
      frequency_penalty: input.frequencyPenalty || 0,
      presence_penalty: input.presencePenalty || 0,
      max_tokens: maxTokens,
      ...(thinking ? { reasoning_budget: 512 } : {}),
      messages: input.messages.map((m) => ({
        role: m.role === 'tool' ? 'tool' : m.role,
        content: m.content,
        ...(m.role === 'tool' && m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
        ...(m.name ? { name: m.name } : {}),
        ...(nemotron && m.role === 'assistant' && m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map((call) => ({
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.input) },
              })),
            }
          : {}),
      })),
      chat_template_kwargs: nemotron
        ? { ...chatTemplateKwargs, enable_thinking: thinking }
        : chatTemplateKwargs,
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

  private validateNemotronToolCalls(value: unknown, finishReason?: string): void {
    if (finishReason === 'length' || finishReason === 'content_filter') return;
    const ids = new Set<string>();
    for (const item of Array.isArray(value) ? value : []) {
      const call = record(item);
      const fn = record(call?.function);
      const id = this.nonEmptyString(call?.id);
      if (!id || ids.has(id) || !this.nonEmptyString(fn?.name)) {
        throw new Error('Invalid Nemotron tool calls');
      }
      ids.add(id);
      try {
        if (typeof fn?.arguments !== 'string' || !record(JSON.parse(fn.arguments))) {
          throw new Error();
        }
      } catch {
        throw new Error('Invalid Nemotron tool calls');
      }
    }
    if ((value != null && !Array.isArray(value)) || (finishReason === 'tool_calls' && !ids.size)) {
      throw new Error('Invalid Nemotron tool calls');
    }
  }

  private extractMessageResponse(
    completion: unknown,
    nemotron: boolean,
    requestId?: string,
  ): AIResponse {
    const root = record(completion) ?? {};
    const choices = Array.isArray(root.choices) ? root.choices : [];
    const first =
      choices[0] && typeof choices[0] === 'object'
        ? (choices[0] as Record<string, unknown>)
        : undefined;
    const message =
      first?.message && typeof first.message === 'object'
        ? (first.message as Record<string, unknown>)
        : undefined;

    const finishReason = this.nonEmptyString(first?.finish_reason);
    if (nemotron) this.validateNemotronToolCalls(message?.tool_calls, finishReason);
    const reasoning =
      this.nonEmptyString(message?.reasoning_content) ?? this.nonEmptyString(message?.reasoning);

    return {
      text: this.toText(message?.content),
      ...(reasoning !== undefined ? { reasoning } : {}),
      toolCalls: this.normalizeToolCalls(message?.tool_calls),
      usage: this.completeUsage(this.mergeUsage(root.usage)),
      finishReason,
      reportedModel: this.nonEmptyString(root.model),
      requestId,
      raw: root,
    };
  }

  private async consumeStream(
    stream: AsyncIterable<unknown>,
    nemotron: boolean,
    onChunk?: (chunk: AIStreamChunk) => Promise<void> | void,
    requestId?: string,
    diagnosticRun?: { id: string; started: number },
  ): Promise<AIResponse> {
    let text = '';
    const reasoningParts: string[] = [];
    let lastChunk: Record<string, unknown> | undefined;
    let chunkCount = 0;
    let usage: AIResponse['usage'];
    let reportedModel: string | undefined;
    let finishReason: string | undefined;

    const toolStates: Record<number, { id?: string; name?: string; argumentsText: string }> = {};
    const diagnostics = diagnosticRun
      ? {
          content: new StreamContentSummary(),
          reasoning: new StreamContentSummary(),
          toolIndices: new Set<number>(),
          toolCallsShape: 'absent' as ReturnType<typeof toolCallsShape>,
          usage: undefined as ReturnType<typeof summarizeUsage>,
          done: false,
        }
      : undefined;

    try {
      for await (const chunk of stream) {
        if (!chunk || typeof chunk !== 'object') {
          continue;
        }

        const root = chunk as Record<string, unknown>;
        lastChunk = root;
        chunkCount += 1;
        usage = this.mergeUsage(root.usage, usage);
        if (diagnostics && root.usage) diagnostics.usage = summarizeUsage(root.usage);
        reportedModel = this.nonEmptyString(root.model) ?? reportedModel;

        const choices = Array.isArray(root.choices) ? root.choices : [];
        for (const choice of choices) {
          if (!choice || typeof choice !== 'object') continue;
          const choiceRecord = choice as Record<string, unknown>;
          const firstChoice = choiceRecord.index === 0 || choiceRecord.index === undefined;
          if (nemotron && !firstChoice) continue;
          if (firstChoice) {
            finishReason = this.nonEmptyString(choiceRecord.finish_reason) ?? finishReason;
          }
          const delta =
            choiceRecord.delta && typeof choiceRecord.delta === 'object'
              ? (choiceRecord.delta as Record<string, unknown>)
              : undefined;

          if (!delta) continue;

          const callsShape = nemotron ? toolCallsShape(delta.tool_calls) : undefined;
          if (diagnostics && firstChoice) {
            diagnostics.content.add(delta.content);
            diagnostics.reasoning.add(delta.reasoning_content);
            if (
              callsShape === 'malformed' ||
              callsShape === 'array' ||
              (callsShape === 'null' && diagnostics.toolCallsShape === 'absent')
            ) {
              diagnostics.toolCallsShape = callsShape;
            }
            if (Array.isArray(delta.tool_calls)) {
              for (const [position, call] of delta.tool_calls.entries()) {
                const index = record(call)?.index;
                diagnostics.toolIndices.add(typeof index === 'number' ? index : position);
              }
            }
          }
          if (callsShape === 'malformed') throw new Error('Invalid Nemotron tool calls');

          const reasoningDelta = reasoningText(delta);
          if (firstChoice && reasoningDelta !== undefined) {
            reasoningParts.push(reasoningDelta);
          }

          if (typeof delta.content === 'string' && delta.content.length > 0) {
            text += delta.content;
            if (onChunk) {
              await onChunk({
                textDelta: delta.content,
                accumulatedText: text,
                raw: withoutStreamReasoning(root),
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

            const fn =
              rec.function && typeof rec.function === 'object'
                ? (rec.function as Record<string, unknown>)
                : undefined;
            const id = typeof rec.id === 'string' ? rec.id : undefined;
            const name = typeof fn?.name === 'string' ? fn.name : undefined;
            // A stream can split arguments, but the ID and function for an index cannot change.
            if (
              nemotron &&
              ((rec.index != null &&
                (typeof rec.index !== 'number' || !Number.isSafeInteger(index) || index < 0)) ||
                (rec.id != null && id === undefined) ||
                (rec.function != null && !record(rec.function)) ||
                (fn?.name != null && name === undefined) ||
                (fn?.arguments != null && typeof fn.arguments !== 'string') ||
                (id && state.id && id !== state.id) ||
                (name && state.name && name !== state.name))
            ) {
              if (diagnostics) diagnostics.toolCallsShape = 'malformed';
              throw new Error('Invalid Nemotron tool calls');
            }

            if (id !== undefined && (!nemotron || id)) state.id = id;
            if (fn) {
              if (name !== undefined && (!nemotron || name)) state.name = name;
              if (typeof fn.arguments === 'string') {
                state.argumentsText += fn.arguments;
              }
            }

            toolStates[index] = state;
          }
        }
      }
      if (diagnostics) diagnostics.done = true;
    } finally {
      if (diagnostics && diagnosticRun) {
        console.log('nvidia.chat.completion', {
          diagnosticsId: diagnosticRun.id,
          stream: true,
          durationMs: Math.round(performance.now() - diagnosticRun.started),
          interrupted: !diagnostics.done || !finishReason,
          finishReason: safeFinishReason(finishReason),
          content: diagnostics.content.result,
          reasoningContent: diagnostics.reasoning.result,
          toolCalls: diagnostics.toolIndices.size,
          toolCallsShape: diagnostics.toolCallsShape,
          usage: diagnostics.usage,
        });
      }
    }

    if (nemotron) {
      if (!finishReason) throw new Error('Nemotron stream ended without a finish reason');
      this.validateNemotronToolCalls(
        Object.values(toolStates).map(({ id, name, argumentsText }) => ({
          id,
          function: { name, arguments: argumentsText },
        })),
        finishReason,
      );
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

    const reasoning = this.nonEmptyString(reasoningParts.join(''));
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
        lastChunk: lastChunk ? withoutStreamReasoning(lastChunk) : {},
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
    const nemotron = input.model === NVIDIA_MODELS.chat;
    const diagnosticsId =
      nemotron && process.env.AI_NVIDIA_DIAGNOSTICS === 'true' ? randomUUID() : undefined;
    const started = diagnosticsId ? performance.now() : 0;
    let attempt = 0;
    const send = async (body: Record<string, unknown>) => {
      const attemptStarted = diagnosticsId ? performance.now() : 0;
      const messages = diagnosticsId ? summarizeMessages(body.messages) : undefined;
      attempt += 1;
      const logAttempt = (status: unknown, attemptRequestId: unknown) => {
        if (diagnosticsId) {
          console.log('nvidia.chat.attempt', {
            diagnosticsId,
            attempt,
            durationMs: Math.round(performance.now() - attemptStarted),
            httpStatus: safeHttpStatus(status),
            requestId: loggableRequestId(attemptRequestId, apiKey),
            ...messages,
          });
        }
      };
      try {
        const request = input.abortSignal
          ? client.chat.completions.create(body, { signal: input.abortSignal })
          : client.chat.completions.create(body);
        const result = await this.resolveRequest(request, 'x-request-id');
        logAttempt(result.httpStatus, result.requestId);
        return result;
      } catch (error) {
        const fields = record(error);
        logAttempt(fields?.status, fields?.requestID);
        throw error;
      }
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
      return this.consumeStream(
        completion,
        nemotron,
        input.onChunk,
        requestId,
        diagnosticsId ? { id: diagnosticsId, started } : undefined,
      );
    }

    if (diagnosticsId) {
      console.log('nvidia.chat.completion', {
        diagnosticsId,
        stream: false,
        durationMs: Math.round(performance.now() - started),
        ...summarizeCompletion(completion),
      });
    }
    return this.extractMessageResponse(completion, nemotron, requestId);
  }
}
