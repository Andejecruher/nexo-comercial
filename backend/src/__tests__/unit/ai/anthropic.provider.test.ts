import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { AIProviderInput } from '../../../ai/core/types';
import { withEnv } from '../../helpers/with-env';

const anthropicCreateMock = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const AnthropicConstructorMock = jest.fn(() => ({
  messages: {
    create: anthropicCreateMock,
  },
}));

jest.mock(
  '@anthropic-ai/sdk',
  () => ({
    __esModule: true,
    default: AnthropicConstructorMock,
  }),
  { virtual: true },
);

import { AnthropicProvider } from '../../../ai/providers/anthropic.provider';

const requestId = 'req_01AnthropicRequestExample';

function makeInput(overrides?: Partial<AIProviderInput>): AIProviderInput {
  return {
    model: 'claude-3-5-sonnet-20241022',
    temperature: 0.5,
    maxTokens: 400,
    topP: 0.85,
    topK: 32,
    messages: [
      { role: 'system', content: 'Sos asistente cívico' },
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
            departmentId: { type: 'string' },
          },
        },
      },
    ],
    ...overrides,
  };
}

async function* makeAnthropicStream(): AsyncGenerator<unknown> {
  yield {
    type: 'message_start',
    message: {
      id: 'msg-not-a-request-id',
      model: 'claude-stream-reported',
      usage: { input_tokens: 5, output_tokens: 1 },
    },
  };

  yield {
    type: 'content_block_start',
    index: 0,
    content_block: {
      type: 'tool_use',
      id: 'tool_1',
      name: 'assignDepartment',
    },
  };

  yield {
    type: 'content_block_delta',
    index: 1,
    delta: {
      type: 'text_delta',
      text: 'Ho',
    },
  };

  yield {
    type: 'content_block_delta',
    index: 0,
    delta: {
      type: 'input_json_delta',
      partial_json: '{"departmentId":"dep-',
    },
  };

  yield {
    type: 'content_block_delta',
    index: 1,
    delta: {
      type: 'text_delta',
      text: 'la',
    },
  };

  yield {
    type: 'content_block_delta',
    index: 0,
    delta: {
      type: 'input_json_delta',
      partial_json: '1"}',
    },
  };
  yield {
    type: 'content_block_start',
    index: 2,
    content_block: { type: 'tool_use', name: 'noProviderId', input: {} },
  };
  yield { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 2 } };
  yield { type: 'message_delta', delta: {}, usage: { output_tokens: 3 } };
  yield { type: 'message_stop' };
}

describe('AnthropicProvider', () => {
  let restore: (() => void) | undefined;

  beforeEach(() => {
    anthropicCreateMock.mockReset();
    AnthropicConstructorMock.mockClear();
    restore = withEnv({ ANTHROPIC_API_KEY: 'test-anthropic-key' });
  });

  afterEach(() => {
    restore?.();
  });

  it('mapea payload sync y normaliza usage + tool calls', async () => {
    const raw = {
      id: 'msg-blocking',
      _request_id: requestId,
      model: 'claude-blocking-reported',
      stop_reason: 'tool_use',
      content: [
        { type: 'text', text: 'Respuesta Anthropic' },
        {
          type: 'tool_use',
          id: 'tool_sync_1',
          name: 'assignDepartment',
          input: { departmentId: 'dep-99' },
        },
        { type: 'tool_use', name: 'noProviderId', input: {} },
      ],
      usage: {
        input_tokens: 10,
        output_tokens: 6,
      },
    };
    anthropicCreateMock.mockResolvedValueOnce(raw);

    const provider = new AnthropicProvider();
    const response = await provider.generate(makeInput());

    expect(AnthropicConstructorMock).toHaveBeenCalledWith({ apiKey: 'test-anthropic-key' });
    expect(anthropicCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'claude-3-5-sonnet-20241022',
        top_p: 0.85,
        top_k: 32,
      }),
    );

    expect(response.text).toBe('Respuesta Anthropic');
    expect(response.toolCalls).toEqual([
      {
        id: 'tool_sync_1',
        providerToolCallId: 'tool_sync_1',
        name: 'assignDepartment',
        input: { departmentId: 'dep-99' },
      },
      { id: expect.any(String), name: 'noProviderId', input: {} },
    ]);
    expect(response.toolCalls[1]).not.toHaveProperty('providerToolCallId');
    expect(response).toMatchObject({
      finishReason: 'tool_use',
      reportedModel: 'claude-blocking-reported',
      requestId,
    });
    expect(response.raw).toBe(raw);
    expect(response.usage).toEqual({
      inputTokens: 10,
      outputTokens: 6,
      totalTokens: 16,
    });
  });

  it('consume stream incremental y reconstruye tool_use por eventos parciales', async () => {
    const stream = makeAnthropicStream();
    const withResponse = jest.fn(async () => ({
      data: stream,
      response: { headers: new Headers({ 'request-id': requestId }) },
    }));
    anthropicCreateMock.mockReturnValueOnce(
      Object.assign(Promise.resolve(stream), { withResponse }),
    );
    const streamedChunks: Array<{ textDelta: string; accumulatedText: string }> = [];
    const onChunk: NonNullable<AIProviderInput['onChunk']> = (chunk) => {
      streamedChunks.push({ textDelta: chunk.textDelta, accumulatedText: chunk.accumulatedText });
    };

    const provider = new AnthropicProvider();
    const response = await provider.generate(
      makeInput({
        stream: true,
        onChunk,
      }),
    );

    expect(anthropicCreateMock).toHaveBeenCalledWith(expect.objectContaining({ stream: true }));
    expect(streamedChunks).toEqual([
      { textDelta: 'Ho', accumulatedText: 'Ho' },
      { textDelta: 'la', accumulatedText: 'Hola' },
    ]);

    expect(response.text).toBe('Hola');
    expect(response.toolCalls).toEqual([
      {
        id: 'tool_1',
        providerToolCallId: 'tool_1',
        name: 'assignDepartment',
        input: { departmentId: 'dep-1' },
      },
      { id: 'anthropic-tool-2', name: 'noProviderId', input: {} },
    ]);
    expect(response.toolCalls[1]).not.toHaveProperty('providerToolCallId');
    expect(response.usage).toEqual({
      inputTokens: 5,
      outputTokens: 3,
      totalTokens: 8,
    });
    expect(withResponse).toHaveBeenCalledTimes(1);
    expect(response).toMatchObject({
      finishReason: 'tool_use',
      reportedModel: 'claude-stream-reported',
      requestId,
    });
    expect(response.raw).toEqual({ streamed: true, chunkCount: 10 });
  });

  it('does not use a message ID as a request ID or infer a total from partial usage', async () => {
    anthropicCreateMock.mockResolvedValueOnce({
      id: 'msg-only',
      content: [],
      usage: { input_tokens: 0 },
    });

    const response = await new AnthropicProvider().generate(makeInput());

    expect(response.requestId).toBeUndefined();
    expect(response.usage).toEqual({ inputTokens: 0 });
    expect(response).not.toHaveProperty('reasoning');
  });

  it('only captures explicit text in non-stream thinking blocks', async () => {
    anthropicCreateMock.mockResolvedValueOnce({
      content: [
        { type: 'thinking', thinking: 'First', signature: 'private-signature' },
        { type: 'redacted_thinking', data: 'opaque-payload' },
        { type: 'thinking', thinking: { text: 'not-a-string' } },
        { type: 'text', text: 'answer' },
        { type: 'thinking', thinking: 'Second' },
      ],
    });

    await expect(new AnthropicProvider().generate(makeInput())).resolves.toMatchObject({
      text: 'answer',
      reasoning: 'First\nSecond',
    });
    expect(anthropicCreateMock.mock.calls[0]?.[0]).not.toHaveProperty('thinking');
  });

  it('reassembles thinking starts and deltas without emitting them or the signature', async () => {
    async function* stream() {
      yield {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: 'First' },
      };
      yield {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: ' part' },
      };
      yield {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'signature_delta', signature: 'private-signature' },
      };
      yield {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'redacted_thinking', data: 'opaque-payload' },
      };
      yield {
        type: 'content_block_delta',
        index: 2,
        delta: { type: 'thinking_delta', thinking: 'Second' },
      };
      yield {
        type: 'content_block_delta',
        index: 3,
        delta: { type: 'text_delta', text: 'answer' },
      };
    }

    const onChunk = jest.fn<NonNullable<AIProviderInput['onChunk']>>();
    anthropicCreateMock.mockResolvedValueOnce(stream());

    await expect(
      new AnthropicProvider().generate(makeInput({ stream: true, onChunk })),
    ).resolves.toMatchObject({ text: 'answer', reasoning: 'First part\nSecond' });
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith(
      expect.objectContaining({ textDelta: 'answer', accumulatedText: 'answer' }),
    );
  });
});
