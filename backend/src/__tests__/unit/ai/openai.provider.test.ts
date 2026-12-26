import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { NVIDIA_MODELS } from '../../../ai/config/multimodal-prompts';
import { AIProviderInput } from '../../../ai/core/types';

const openAiCreateMock = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const sentinelApiKey = 'nvapi-test-key-00beef99';
const OpenAiConstructorMock = jest.fn(() => ({
  chat: {
    completions: {
      create: openAiCreateMock,
    },
  },
}));

jest.mock('../../../config/env.config', () => ({
  env: {
    NVIDIA_API_KEY: sentinelApiKey,
    OPENAI_API_KEY: undefined,
    OPENAI_BASE_URL: undefined,
  },
}));

jest.mock('openai', () => ({
  __esModule: true,
  default: OpenAiConstructorMock,
}));

import { OpenAIProvider } from '../../../ai/providers/openai.provider';

const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const requestId = 'req_1234567890abcdef1234567890abcdef';

function makeInput(overrides?: Partial<AIProviderInput>): AIProviderInput {
  return {
    model: 'deepseek-ai/deepseek-v4-pro',
    temperature: 0.7,
    maxTokens: 512,
    topP: 0.91,
    frequencyPenalty: 0.25,
    presencePenalty: 0.1,
    chatTemplateKwargs: { thinking: false },
    messages: [
      { role: 'system', content: 'Sos un asistente municipal' },
      { role: 'user', content: 'Hola' },
    ],
    tools: [
      {
        id: 'tool-1',
        name: 'assignDepartment',
        description: 'Asigna conversacion',
        kind: 'internal',
        timeoutMs: 5000,
        allowlistDomains: [],
        inputSchema: {
          type: 'object',
          properties: {
            citizenId: { type: 'string' },
          },
        },
      },
    ],
    ...overrides,
  };
}

async function* makeOpenAiStream(): AsyncGenerator<unknown> {
  yield {
    id: 'chatcmpl-stream',
    model: 'deepseek-reported-stream',
    choices: [
      {
        delta: {
          content: 'Ho',
        },
      },
    ],
  };

  yield {
    choices: [
      {
        delta: {
          content: 'la',
          tool_calls: [
            {
              index: 0,
              id: 'call_1',
              function: {
                name: 'assignDepartment',
                arguments: '{"citizenId":"',
              },
            },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
  };

  yield {
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              function: {
                arguments: 'citizen-1"}',
              },
            },
          ],
        },
      },
    ],
  };
  yield { choices: [{ finish_reason: 'tool_calls' }] };
  yield {
    choices: [],
    usage: {
      prompt_tokens: 8,
      completion_tokens: 5,
      total_tokens: 13,
    },
  };
}

async function* makeStreamWithReasoning(): AsyncGenerator<unknown> {
  yield {
    choices: [
      {
        delta: {
          reasoning_content: 'thinking...',
        },
      },
    ],
  };

  yield {
    choices: [
      {
        delta: {
          content: 'answer',
          reasoning: ' hidden',
        },
      },
    ],
  };
}

describe('OpenAIProvider', () => {
  beforeEach(() => {
    openAiCreateMock.mockReset();
    OpenAiConstructorMock.mockClear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('diagnoses JSON, SSE and HTTP rejection without logging conversation content', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, AI_NVIDIA_DIAGNOSTICS: 'true' });
    const info = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const usage = {
      prompt_tokens: 8,
      completion_tokens: 5,
      total_tokens: 13,
      completion_tokens_details: { reasoning_tokens: 3 },
    };
    const reply = {
      choices: [
        {
          finish_reason: 'length',
          message: { content: null, reasoning_content: 'private reasoning', tool_calls: [] },
        },
      ],
      usage,
    };
    async function* stream() {
      yield { choices: [{ index: 0, delta: { content: 'private answer' } }] };
      yield { choices: [{ index: 0, finish_reason: 'stop', delta: {} }] };
      yield { choices: [], usage };
    }
    const wrap = (data: unknown) =>
      Object.assign(Promise.resolve(data), {
        withResponse: async () => ({ data, response: { status: 200, headers: new Headers() } }),
      });
    openAiCreateMock
      .mockReturnValueOnce(wrap(reply))
      .mockReturnValueOnce(wrap(stream()))
      .mockRejectedValueOnce(Object.assign(new Error('private rejection'), { status: 429 }));
    const provider = new OpenAIProvider();
    const input = makeInput({
      model: NVIDIA_MODELS.chat,
      messages: [
        { role: 'user', content: 'private input' },
        { role: 'tool', content: '', toolCallId: 'private id' },
      ],
    });
    expect((await provider.generate(input)).raw).toEqual(reply);
    await provider.generate({ ...input, stream: true });
    await expect(provider.generate(input)).rejects.toThrow('private rejection');
    expect(info).toHaveBeenCalledWith(
      'nvidia.chat.attempt',
      expect.objectContaining({
        httpStatus: 200,
        durationMs: expect.any(Number),
        messages: [
          { role: 'user', content: 'text', chars: 13 },
          { role: 'tool', content: 'empty', chars: 0 },
        ],
        pendingToolCalls: 0,
        orphanToolResults: 1,
      }),
    );
    expect(info).toHaveBeenCalledWith(
      'nvidia.chat.attempt',
      expect.objectContaining({ httpStatus: 429 }),
    );
    expect(info).toHaveBeenCalledWith(
      'nvidia.chat.completion',
      expect.objectContaining({
        stream: false,
        finishReason: 'length',
        content: { content: 'null', chars: 0 },
        reasoningContent: { content: 'text', chars: 17 },
        toolCalls: 0,
        toolCallsShape: 'array',
        usage,
      }),
    );
    expect(info).toHaveBeenCalledWith(
      'nvidia.chat.completion',
      expect.objectContaining({
        stream: true,
        finishReason: 'stop',
        content: { content: 'text', chars: 14 },
        toolCallsShape: 'absent',
        usage,
      }),
    );
    expect(JSON.stringify(info.mock.calls)).not.toContain('private');
  });

  it('keeps NVIDIA diagnostics off by default', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, AI_NVIDIA_DIAGNOSTICS: undefined });
    const info = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    openAiCreateMock.mockResolvedValueOnce({ choices: [] });
    await new OpenAIProvider().generate(makeInput({ model: NVIDIA_MODELS.chat }));
    expect(info).not.toHaveBeenCalled();
  });

  it('usa NVIDIA_API_KEY y la base URL de NVIDIA NIM', async () => {
    openAiCreateMock.mockResolvedValueOnce({
      choices: [{ message: { content: 'ok', tool_calls: [] } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });

    const provider = new OpenAIProvider();
    await provider.generate(makeInput({ stream: false, tools: [] }));

    expect(OpenAiConstructorMock).toHaveBeenCalledWith({
      apiKey: sentinelApiKey,
      baseURL: NVIDIA_BASE_URL,
      logLevel: 'off',
    });
  });

  it('lanza error si baseURL no es la de NVIDIA NIM', async () => {
    const provider = new OpenAIProvider({ baseURL: 'https://api.openai.com/v1' });
    await expect(provider.generate(makeInput())).rejects.toThrow('baseURL must be exactly');
  });

  it('mapea payload sync con parametros avanzados y normaliza usage/tool calls', async () => {
    const raw = {
      id: 'chatcmpl-blocking',
      _request_id: requestId,
      model: 'deepseek-reported-blocking',
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: 'Respuesta final',
            tool_calls: [
              {
                id: 'call_sync_1',
                function: {
                  name: 'assignDepartment',
                  arguments: '{"citizenId":"citizen-1"}',
                },
              },
              { function: { name: 'noProviderId', arguments: '{}' } },
            ],
          },
        },
      ],
      usage: {
        prompt_tokens: 12,
        completion_tokens: 7,
        total_tokens: 19,
      },
    };
    openAiCreateMock.mockResolvedValueOnce(raw);

    const provider = new OpenAIProvider();
    const response = await provider.generate(makeInput());

    expect(openAiCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'deepseek-ai/deepseek-v4-pro',
        top_p: 0.91,
        frequency_penalty: 0.25,
        presence_penalty: 0.1,
        chat_template_kwargs: { thinking: false },
      }),
    );

    expect(response.text).toBe('Respuesta final');
    expect(response.toolCalls).toEqual([
      {
        id: 'call_sync_1',
        providerToolCallId: 'call_sync_1',
        name: 'assignDepartment',
        input: { citizenId: 'citizen-1' },
      },
      { id: expect.any(String), name: 'noProviderId', input: {} },
    ]);
    expect(response.toolCalls[1]).not.toHaveProperty('providerToolCallId');
    expect(response).toMatchObject({
      finishReason: 'tool_calls',
      reportedModel: 'deepseek-reported-blocking',
      requestId,
    });
    expect(response.raw).toBe(raw);
    expect(response.usage).toEqual({
      inputTokens: 12,
      outputTokens: 7,
      totalTokens: 19,
    });
  });

  it('no fuerza stream=true cuando input.stream es false/undefined', async () => {
    openAiCreateMock.mockResolvedValueOnce({
      choices: [{ message: { content: 'ok', tool_calls: [] } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });

    const provider = new OpenAIProvider();
    await expect(provider.generate(makeInput({ stream: false }))).resolves.not.toHaveProperty(
      'reasoning',
    );

    expect(openAiCreateMock).toHaveBeenCalledWith(expect.objectContaining({ stream: false }));
    expect(openAiCreateMock.mock.calls[0]?.[0]).not.toHaveProperty('stream_options');
  });

  it.each([{ reasoning_content: 'analysis' }, { reasoning: 'analysis' }])(
    'returns a separately typed non-stream reasoning field from %j',
    async (fields) => {
      openAiCreateMock.mockResolvedValueOnce({
        choices: [{ message: { content: 'answer', ...fields } }],
      });

      await expect(new OpenAIProvider().generate(makeInput())).resolves.toMatchObject({
        text: 'answer',
        reasoning: 'analysis',
      });
    },
  );

  it('requests token usage in the stream and tolerates a model rejecting only that option', async () => {
    const streamOptions = { include_usage: true };
    openAiCreateMock.mockImplementationOnce(async (payload) => {
      async function* completion() {
        yield { choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] };
        if ((payload as { stream_options?: typeof streamOptions }).stream_options?.include_usage) {
          yield {
            choices: [],
            usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
          };
        }
      }
      return completion();
    });
    const provider = new OpenAIProvider();
    await expect(provider.generate(makeInput({ stream: true }))).resolves.toMatchObject({
      text: 'answer',
      usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 },
    });
    expect(openAiCreateMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ stream: true, stream_options: streamOptions }),
    );

    openAiCreateMock
      .mockRejectedValueOnce(
        Object.assign(new Error('unsupported option'), {
          status: 400,
          param: 'stream_options',
        }),
      )
      .mockResolvedValueOnce(makeStreamWithReasoning());
    await expect(provider.generate(makeInput({ stream: true }))).resolves.toMatchObject({
      text: 'answer',
      reasoning: 'thinking... hidden',
    });
    expect(openAiCreateMock).toHaveBeenCalledTimes(3);
    expect(openAiCreateMock.mock.calls[2]?.[0]).not.toHaveProperty('stream_options');

    const invalidModel = Object.assign(new Error('invalid model'), { status: 400, param: 'model' });
    openAiCreateMock.mockRejectedValueOnce(invalidModel);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(provider.generate(makeInput({ stream: true }))).rejects.toBe(invalidModel);
    expect(openAiCreateMock).toHaveBeenCalledTimes(4);
  });

  it('consume stream incremental, emite chunks y reconstruye tool call parcial', async () => {
    const stream = makeOpenAiStream();
    const withResponse = jest.fn(async () => ({ data: stream, request_id: requestId }));
    openAiCreateMock.mockReturnValueOnce(Object.assign(Promise.resolve(stream), { withResponse }));

    const streamedChunks: Array<{ textDelta: string; accumulatedText: string }> = [];
    const onChunk: NonNullable<AIProviderInput['onChunk']> = (chunk) => {
      streamedChunks.push({ textDelta: chunk.textDelta, accumulatedText: chunk.accumulatedText });
    };
    const provider = new OpenAIProvider();

    const response = await provider.generate(
      makeInput({
        stream: true,
        onChunk,
      }),
    );

    expect(openAiCreateMock).toHaveBeenCalledWith(expect.objectContaining({ stream: true }));
    expect(streamedChunks).toEqual([
      { textDelta: 'Ho', accumulatedText: 'Ho' },
      { textDelta: 'la', accumulatedText: 'Hola' },
    ]);

    expect(response.text).toBe('Hola');
    expect(response.toolCalls).toEqual([
      {
        id: 'call_1',
        providerToolCallId: 'call_1',
        name: 'assignDepartment',
        input: { citizenId: 'citizen-1' },
      },
    ]);
    expect(response.usage).toEqual({
      inputTokens: 8,
      outputTokens: 5,
      totalTokens: 13,
    });
    expect(withResponse).toHaveBeenCalledTimes(1);
    expect(response).toMatchObject({
      finishReason: 'tool_calls',
      reportedModel: 'deepseek-reported-stream',
      requestId,
      raw: {
        streamed: true,
        chunkCount: 5,
        lastChunk: {
          choices: [],
          usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
        },
      },
    });
  });

  it('retains stream usage across later chunks without usage and does not invent provider IDs', async () => {
    const lastChunk = { id: 'chatcmpl-not-a-request-id', choices: [{ finish_reason: 'stop' }] };
    async function* stream() {
      yield {
        usage: { prompt_tokens: 4, completion_tokens: 0 },
        choices: [{ delta: { tool_calls: [{ function: { name: 'noProviderId' } }] } }],
      };
      yield lastChunk;
    }
    openAiCreateMock.mockResolvedValueOnce(stream());

    const response = await new OpenAIProvider().generate(makeInput({ stream: true }));

    expect(response).toMatchObject({
      finishReason: 'stop',
      usage: { inputTokens: 4, outputTokens: 0, totalTokens: 4 },
    });
    expect(response.requestId).toBeUndefined();
    expect(response.raw.lastChunk).toBe(lastChunk);
    expect(response.toolCalls).toEqual([{ id: 'stream-tool-0', name: 'noProviderId', input: {} }]);
    expect(response.toolCalls[0]).not.toHaveProperty('providerToolCallId');
  });

  it('captures reasoning deltas without sending them through the stream callback', async () => {
    openAiCreateMock.mockResolvedValueOnce(makeStreamWithReasoning());

    const onChunk = jest.fn<NonNullable<AIProviderInput['onChunk']>>();
    const provider = new OpenAIProvider();

    await expect(
      provider.generate(makeInput({ stream: true, onChunk, tools: [] })),
    ).resolves.toMatchObject({ text: 'answer', reasoning: 'thinking... hidden' });

    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith({
      textDelta: 'answer',
      accumulatedText: 'answer',
      raw: { choices: [{ delta: { content: 'answer' } }] },
    });
  });

  it('only emits visible Nemotron content and keeps the configured stream', async () => {
    async function* stream() {
      yield* makeStreamWithReasoning();
      yield { choices: [{ index: 0, finish_reason: 'stop', delta: {} }] };
    }
    openAiCreateMock.mockResolvedValueOnce(stream());
    const onChunk = jest.fn<NonNullable<AIProviderInput['onChunk']>>();
    const response = await new OpenAIProvider().generate(
      makeInput({ model: NVIDIA_MODELS.chat, maxTokens: 16384, stream: true, onChunk, tools: [] }),
    );
    expect(response.text).toBe('answer');
    expect(response).toHaveProperty('reasoning', 'thinking... hidden');
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith(
      expect.objectContaining({ textDelta: 'answer', accumulatedText: 'answer' }),
    );
    const [payload] = openAiCreateMock.mock.calls[0];
    expect(payload).toMatchObject({
      max_tokens: 4096,
      chat_template_kwargs: { thinking: false, enable_thinking: false },
      stream: true,
    });
    expect(payload).not.toHaveProperty('reasoning_budget');
  });

  it('caps Nemotron reasoning with tools and sends the assistant call paired to its result', async () => {
    openAiCreateMock.mockResolvedValueOnce({
      choices: [{ finish_reason: 'stop', message: { content: 'Available departments' } }],
    });
    await new OpenAIProvider().generate(
      makeInput({
        model: NVIDIA_MODELS.chat,
        maxTokens: 2048,
        messages: [
          { role: 'user', content: 'departamentos disponibles' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'tc-1', name: 'assignDepartment', input: { slug: 'fixture' } }],
          },
          { role: 'tool', content: '{"ok":false}', toolCallId: 'tc-1' },
        ],
      }),
    );
    expect(openAiCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        max_tokens: 2048,
        reasoning_budget: 512,
        chat_template_kwargs: { thinking: false, enable_thinking: true },
        tool_choice: 'auto',
        messages: [
          { role: 'user', content: 'departamentos disponibles' },
          {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'tc-1',
                type: 'function',
                function: { name: 'assignDepartment', arguments: '{"slug":"fixture"}' },
              },
            ],
          },
          { role: 'tool', content: '{"ok":false}', tool_call_id: 'tc-1' },
        ],
      }),
    );
  });

  it.each([
    [256, {}],
    [4096, { enable_thinking: false }],
  ])(
    'does not spend a reasoning budget when capped at %i or explicitly disabled',
    async (maxTokens, kwargs) => {
      openAiCreateMock.mockResolvedValueOnce({ choices: [] });
      await new OpenAIProvider().generate(
        makeInput({ model: NVIDIA_MODELS.chat, maxTokens, chatTemplateKwargs: kwargs }),
      );
      const [payload] = openAiCreateMock.mock.calls[0];
      expect(payload).toMatchObject({
        max_tokens: maxTokens,
        chat_template_kwargs: { enable_thinking: false },
      });
      expect(payload).not.toHaveProperty('reasoning_budget');
    },
  );

  it('does not accept an interrupted Nemotron stream as a completed reply', async () => {
    openAiCreateMock.mockResolvedValueOnce(makeStreamWithReasoning());
    await expect(
      new OpenAIProvider().generate(makeInput({ model: NVIDIA_MODELS.chat, stream: true })),
    ).rejects.toThrow('Nemotron stream ended without a finish reason');
  });

  it('rejects malformed Nemotron tool arguments instead of interpreting them as empty input', async () => {
    openAiCreateMock.mockResolvedValueOnce({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: null,
            tool_calls: [
              {
                id: 'call-malformed',
                type: 'function',
                function: { name: 'assignDepartment', arguments: '{"slug":' },
              },
            ],
          },
        },
      ],
    });
    await expect(
      new OpenAIProvider().generate(makeInput({ model: NVIDIA_MODELS.chat })),
    ).rejects.toThrow('Invalid Nemotron tool calls');
  });

  it('assembles consistent Nemotron stream fragments into one tool call', async () => {
    openAiCreateMock.mockResolvedValueOnce(makeOpenAiStream());
    const response = await new OpenAIProvider().generate(
      makeInput({ model: NVIDIA_MODELS.chat, stream: true }),
    );
    expect(response.toolCalls).toEqual([
      {
        id: 'call_1',
        providerToolCallId: 'call_1',
        name: 'assignDepartment',
        input: { citizenId: 'citizen-1' },
      },
    ]);
  });

  it.each([
    { id: 'different-id', function: { arguments: '}' } },
    { function: { name: 'differentTool', arguments: '}' } },
  ])(
    'rejects conflicting Nemotron stream fragments before returning a tool call: %j',
    async (fragment) => {
      async function* stream() {
        yield {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call-1',
                    function: { name: 'assignDepartment', arguments: '{"slug":"fixture"' },
                  },
                ],
              },
            },
          ],
        };
        yield {
          choices: [
            {
              finish_reason: 'tool_calls',
              delta: { tool_calls: [{ index: 0, ...fragment }] },
            },
          ],
        };
      }
      openAiCreateMock.mockResolvedValueOnce(stream());
      await expect(
        new OpenAIProvider().generate(makeInput({ model: NVIDIA_MODELS.chat, stream: true })),
      ).rejects.toThrow('Invalid Nemotron tool calls');
    },
  );

  it('retorna providerUnavailable si stream=true pero la respuesta no es async iterable', async () => {
    openAiCreateMock.mockResolvedValueOnce({ choices: [] });

    const provider = new OpenAIProvider();
    const response = await provider.generate(makeInput({ stream: true }));

    expect(response.providerUnavailable).toBe(true);
    expect(response.raw).toEqual(
      expect.objectContaining({
        reason: 'OpenAI stream mode is not available for this response',
      }),
    );
  });

  it('re-lanza errores de chat.completions.create (no los traga)', async () => {
    const error = new Error('Connection refused');
    openAiCreateMock.mockRejectedValueOnce(error);

    const provider = new OpenAIProvider();
    await expect(provider.generate(makeInput({ stream: false, tools: [] }))).rejects.toThrow(
      'Connection refused',
    );
  });

  it('propaga abort signal al SDK cuando existe', async () => {
    openAiCreateMock.mockResolvedValueOnce({
      choices: [{ message: { content: 'ok', tool_calls: [] } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });

    const provider = new OpenAIProvider();
    const controller = new AbortController();

    await provider.generate(
      makeInput({ stream: false, tools: [], abortSignal: controller.signal }),
    );

    expect(openAiCreateMock).toHaveBeenCalledWith(expect.any(Object), {
      signal: controller.signal,
    });
  });

  it.each([
    {
      metadata: { code: 'permission_denied', type: 'invalid_request_error', requestID: requestId },
      expected: { code: 'permission_denied', type: 'invalid_request_error', requestId },
    },
    {
      metadata: {
        code: `permission_denied:${sentinelApiKey}`,
        type: `invalid_request_error:${sentinelApiKey}`,
        requestID: `req_${sentinelApiKey}`,
      },
      expected: {},
    },
    {
      metadata: {
        requestID: 'req_1234567890abcdef1234567800beef99',
      },
      expected: {},
    },
  ])(
    'only logs allowlisted metadata for HTTP 403 and rethrows the same error',
    async (testCase) => {
      const secret = sentinelApiKey;
      const error = Object.assign(new Error(`Forbidden: ${secret}`), {
        status: 403,
        headers: { authorization: `Bearer ${secret}`, 'x-request-id': secret },
        error: { message: secret },
        response: { data: { apiKey: secret } },
        request: { url: `${NVIDIA_BASE_URL}?api_key=${secret}` },
        ...testCase.metadata,
      });
      openAiCreateMock.mockRejectedValueOnce(error);
      const loggers = (['error', 'debug', 'info', 'log', 'warn', 'trace'] as const).map((level) =>
        jest.spyOn(console, level).mockImplementation(() => {}),
      );

      await expect(new OpenAIProvider().generate(makeInput())).rejects.toBe(error);

      const calls = loggers.flatMap((logger) => logger.mock.calls);
      expect(JSON.stringify(calls)).not.toContain(secret.slice(0, 8));
      expect(JSON.stringify(calls)).not.toContain(secret.slice(-8));
      expect(calls).toEqual([
        ['[OpenAIProvider] Error during API call', { status: 403, ...testCase.expected }],
      ]);
    },
  );

  it('does not log the SDK import error detail and preserves the unavailable response', async () => {
    const secret = 'sdk-import-sentinel-secret';
    const loggers = (['error', 'debug', 'info', 'log', 'warn', 'trace'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation(() => {}),
    );

    jest.resetModules();
    try {
      jest.doMock('openai', () => {
        throw new Error(secret);
      });

      const response = await new OpenAIProvider().generate(makeInput());

      expect(response.providerUnavailable).toBe(true);
      expect(response.raw).toEqual({ reason: `openai SDK import failed: ${secret}` });
    } finally {
      jest.doMock('openai', () => ({ __esModule: true, default: OpenAiConstructorMock }));
    }

    expect(loggers.flatMap((logger) => logger.mock.calls)).toEqual([
      ['[OpenAIProvider] Failed to import OpenAI SDK'],
    ]);
  });
});
