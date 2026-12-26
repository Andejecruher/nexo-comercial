import { describe, expect, it, jest } from '@jest/globals';
import type { AIMessage, AIProvider, AIResponse } from '../../../ai/core/types';
import { AILogger } from '../../../ai/logging/ai.logger';
import { AIOrchestrator, type OrchestratorLimits } from '../../../ai/orchestrator/orchestrator';
import { ToolRunner } from '../../../ai/runners/tool.runner';
import type { AiTraceRecorder } from '../../../ai/tracing/ai-trace.recorder';
import { runWithTenant } from '../../../database/tenant-context';
import type { AiTraceRepository, TraceStepWrite } from '../../../repositories/ai-trace.repository';

const prompt = {
  topicId: 'topic',
  topicSlug: 'registration',
  promptId: 'prompt',
  promptContent: 'Private prompt',
  routingReason: 'fsm_registering',
  promptSource: 'agent_topic',
  promptVersion: 3,
};
const input = {
  context: {
    conversationId: 'conversation',
    citizenId: 'citizen',
    phone: '520000000000',
    messageId: 'second',
    excludeMessageIds: ['first', 'second'],
    batchGeneration: 7,
    messageText: 'text',
    flowState: 'REGISTERING',
    correlationId: 'correlation',
  },
  lineId: 'line',
  agent: { id: 'agent', provider: 'openai' as const, model: 'requested' },
};

function setup(actualRunner?: ToolRunner, limits?: Partial<OrchestratorLimits>) {
  const create = jest.fn(async (_args: unknown) => ({ id: 'run' }));
  const update = jest.fn(async (_args: unknown) => ({}));
  const logger = new AILogger({ aiRun: { create, update } } as never);
  const getToolsForTopic = jest
    .fn<() => Promise<object[]>>()
    .mockResolvedValue([{ name: 'assignDepartment' }]);
  const generate = jest.fn<AIProvider['generate']>();
  const createStep = jest.fn<AiTraceRepository['createStep']>().mockResolvedValue(undefined);
  const updateRunSummary = jest
    .fn<AiTraceRepository['updateRunSummary']>()
    .mockResolvedValue(undefined);
  const linkOutboundToRun = jest
    .fn<AiTraceRepository['linkOutboundToRun']>()
    .mockResolvedValue(undefined);
  const readRunLineSecrets = jest.fn<() => Promise<readonly string[]>>().mockResolvedValue([]);
  const traceRepository = { createStep, updateRunSummary, linkOutboundToRun, readRunLineSecrets };
  const execution = jest.fn(async (...args: unknown[]) => {
    const observation = args[4] as { recorder: AiTraceRecorder; iteration: number };
    await observation.recorder.recordToolCall({
      toolCallId: 'tool-call',
      iteration: observation.iteration,
      metadata: { toolKind: 'internal' },
    });
    await observation.recorder.recordStateTransition({
      iteration: observation.iteration,
      metadata: {
        before: { flowState: 'REGISTERING' },
        after: { flowState: 'DEPARTMENT_ROUTING' },
        source: 'assignDepartment',
        confirmed: true,
      },
    });
    return { assigned: true };
  });
  const orchestrator = new AIOrchestrator(
    { create: () => ({ generate }) } as never,
    { resolve: async () => prompt } as never,
    { getToolsForTopic } as never,
    actualRunner ?? ({ execute: execution } as never),
    logger,
    limits,
    traceRepository,
  );
  const run = (overrides?: Partial<Parameters<AIOrchestrator['run']>[0]>) =>
    runWithTenant('tenant', () => orchestrator.run({ ...input, ...overrides }));
  const steps = (): TraceStepWrite[] =>
    createStep.mock.calls.map(([, step]) => step).sort((a, b) => a.sequenceOrder - b.sequenceOrder);
  return {
    create,
    update,
    getToolsForTopic,
    generate,
    updateRunSummary,
    execution,
    createStep,
    readRunLineSecrets,
    run,
    steps,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const afterImmediate = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const answer: AIResponse = { text: 'Respuesta', raw: {}, toolCalls: [] };
const toolReply: AIResponse = {
  text: '',
  raw: { body: 'private' },
  toolCalls: [
    { id: 'provider-tool', name: 'assignDepartment', input: { token: 'private-tool-input' } },
  ],
  usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
  reportedModel: 'actual',
  requestId: 'req_1',
  finishReason: 'tool_calls',
};

describe('AIOrchestrator traces', () => {
  it('finishes and totals the turn while an LLM trace write is pending', async () => {
    const test = setup();
    const write = deferred<void>();
    let writing = false;
    test.createStep.mockImplementation(async (_runId, step) => {
      if (step.stepType === 'llm_call') {
        writing = true;
        await write.promise;
      }
    });
    test.generate.mockResolvedValueOnce({
      ...answer,
      usage: { inputTokens: 7, outputTokens: 2 },
    });
    const turn = test.run();
    try {
      await expect(Promise.race([turn, afterImmediate()])).resolves.toMatchObject({
        handled: true,
        responseText: answer.text,
      });
      expect(writing).toBe(true);
      expect(test.updateRunSummary).toHaveBeenCalledWith(
        'run',
        expect.objectContaining({ totalInputTokens: 7, totalOutputTokens: 2, totalTokens: 9 }),
      );
    } finally {
      write.resolve(undefined);
      await turn;
    }
  });

  it('snapshots each iteration while line credentials load, then redacts bare credentials', async () => {
    const test = setup();
    const lookup = deferred<readonly string[]>();
    const lineCredential = 'opaque-current-line-value';
    test.readRunLineSecrets.mockReturnValue(lookup.promise);
    test.generate
      .mockResolvedValueOnce({
        ...toolReply,
        text: 'Assistant before tool',
        reasoning: lineCredential,
      })
      .mockResolvedValueOnce({ ...answer, reasoning: `balanced ${lineCredential}` });

    const turn = test.run();
    try {
      await expect(Promise.race([turn, afterImmediate()])).resolves.toMatchObject({
        handled: true,
        responseText: answer.text,
      });
      expect(test.readRunLineSecrets).toHaveBeenCalledTimes(1);
      expect(test.steps().filter((step) => step.stepType === 'llm_call')).toHaveLength(0);
    } finally {
      lookup.resolve([lineCredential]);
      await turn;
      await afterImmediate();
    }

    const [initial, next] = test.steps().filter((step) => step.stepType === 'llm_call');
    const firstMessages = [
      { role: 'system', contentPreview: '' },
      { role: 'user', contentPreview: 'text' },
    ];
    expect(initial?.metadata).toMatchObject({
      messagesSent: firstMessages,
      toolsOffered: ['assignDepartment'],
      reasoning: '[Redactado]',
    });
    expect(next?.metadata).toMatchObject({
      messagesSent: [
        ...firstMessages,
        { role: 'assistant', contentPreview: 'Assistant before tool' },
        {
          role: 'tool',
          contentPreview: '{"assigned":true}',
          toolCallId: 'provider-tool',
          toolName: 'assignDepartment',
        },
      ],
      toolsOffered: ['assignDepartment'],
      reasoning: 'balanced [Redactado]',
    });
    expect(JSON.stringify(test.steps())).not.toContain(lineCredential);
    expect(JSON.stringify(test.generate.mock.calls)).not.toContain(lineCredential);
  });

  it('captures what was sent per iteration and records a rejected provider call without output', async () => {
    const test = setup();
    const first = { ...toolReply, text: 'Assistant before tool', reasoning: 'provider reasoning' };
    test.generate.mockResolvedValueOnce(first).mockRejectedValueOnce(new Error('provider failed'));

    await expect(
      test.run({
        historyMessages: [{ role: 'user', content: 'history' }],
      }),
    ).resolves.not.toHaveProperty('reasoning');

    const [initial, failed] = test.steps().filter((step) => step.stepType === 'llm_call');
    const initialMessages = [
      { role: 'system', contentPreview: '' },
      { role: 'user', contentPreview: 'history' },
      { role: 'user', contentPreview: 'text' },
    ];
    expect(initial).toMatchObject({
      status: 'ok',
      iteration: 1,
      metadata: {
        messagesSent: initialMessages,
        toolsOffered: ['assignDepartment'],
        reasoning: 'provider reasoning',
        assistantText: 'Assistant before tool',
        toolCallsRequested: [{ id: 'provider-tool', name: 'assignDepartment' }],
      },
    });
    expect(failed).toMatchObject({
      status: 'error',
      iteration: 2,
      metadata: {
        messagesSent: [
          ...initialMessages,
          { role: 'assistant', contentPreview: 'Assistant before tool' },
          {
            role: 'tool',
            toolCallId: 'provider-tool',
            toolName: 'assignDepartment',
            contentPreview: '{"assigned":true}',
          },
        ],
        toolsOffered: ['assignDepartment'],
        reasoning: null,
        assistantText: null,
        toolCallsRequested: [],
      },
    });
    expect(JSON.stringify(test.steps())).not.toMatch(/Private prompt|private-tool-input/);
  });

  it('keeps content order and media indicators without persisting references or bytes', async () => {
    const test = setup();
    test.generate.mockResolvedValueOnce({
      ...answer,
      reasoning: 'provider note\nAuthorization: Bearer secret-value',
    });
    await test.run({
      historyMessages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'before' },
            { type: 'image_url', image_url: { url: 'https://service.test/media/private-image' } },
            { type: 'input_audio', input_audio: { data: 'audio-bytes' } },
            { type: 'text', text: 'data:image/png;base64,c2Vuc2l0aXZl after' },
          ] as unknown as AIMessage['content'],
        },
      ],
    });

    const metadata = test.steps().find((step) => step.stepType === 'llm_call')?.metadata;
    expect(metadata).toMatchObject({
      messagesSent: [
        { role: 'system', contentPreview: '' },
        { role: 'user', contentPreview: expect.stringMatching(/before.*imagen.*audio.*after/s) },
        { role: 'user', contentPreview: 'text' },
      ],
      reasoning: expect.stringMatching(/^provider note/),
    });
    expect(JSON.stringify(metadata)).not.toMatch(
      /private-image|audio-bytes|c2Vuc2l0aXZl|secret-value/,
    );
  });

  it('keeps the turn running when LLM capture preparation throws', async () => {
    const test = setup();
    const response = {
      ...answer,
      get reasoning(): string {
        throw new Error('trace-only read failed');
      },
    };
    test.generate.mockResolvedValueOnce(response);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(test.run()).resolves.toMatchObject({
        handled: true,
        responseText: 'Respuesta',
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('trace-only read failed');
    } finally {
      warn.mockRestore();
    }
  });

  it('preserves the LLM detail shape and telemetry under a serialized UTF-8 byte limit', async () => {
    const test = setup();
    const large = 'é🙂"\\\n'.repeat(3000);
    const response = {
      ...answer,
      usage: { inputTokens: 7, outputTokens: 2 },
      reasoning: `reasoning ${large}`,
      text: `assistant ${large}`,
    };
    test.generate.mockResolvedValueOnce(response);
    await test.run({
      historyMessages: Array.from({ length: 60 }, () => ({ role: 'user', content: large })),
    });

    const metadata = test.steps().find((step) => step.stepType === 'llm_call')?.metadata;
    expect(metadata).toMatchObject({
      inputTokens: 7,
      outputTokens: 2,
      messagesSent: expect.any(Array),
      toolsOffered: ['assignDepartment'],
      reasoning: expect.stringMatching(/^reasoning /),
      assistantText: expect.stringMatching(/^assistant /),
      toolCallsRequested: [],
    });
    expect(Buffer.byteLength(JSON.stringify(metadata), 'utf8')).toBeLessThanOrEqual(16_384);
    expect(response.reasoning).toBe(`reasoning ${large}`);
  });

  it('records causal steps, turn identity, prompt provenance and token totals', async () => {
    const test = setup();
    test.generate.mockResolvedValueOnce(toolReply).mockResolvedValueOnce({
      ...answer,
      usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4 },
    });
    await expect(test.run()).resolves.toMatchObject({
      runId: 'run',
      handled: true,
      responseText: 'Respuesta',
    });
    expect(test.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          turnId: 'ai:conversation:batch:7',
          inboundMessageIds: ['first', 'second'],
          routingReason: 'fsm_registering',
          promptVersion: 3,
        }),
      }),
    );
    const steps = test.steps();
    expect(steps.map(({ stepType, sequenceOrder }) => [sequenceOrder, stepType])).toEqual([
      [1, 'routing'],
      [2, 'llm_call'],
      [3, 'tool_call'],
      [4, 'state_transition'],
      [5, 'llm_call'],
    ]);
    expect(steps[0]?.metadata).toMatchObject({ promptSource: 'agent_topic' });
    expect(steps[1]).toMatchObject({
      startedAt: expect.any(Date),
      finishedAt: expect.any(Date),
      durationMs: expect.any(Number),
      metadata: {
        provider: 'openai',
        requestedModel: 'requested',
        reportedModel: 'actual',
        requestId: 'req_1',
        finishReason: 'tool_calls',
        toolCallsRequestedCount: 1,
      },
    });
    expect(JSON.stringify(steps)).not.toMatch(/Private prompt|private-tool-input|private"/);
    expect(test.updateRunSummary).toHaveBeenCalledWith('run', {
      terminationCode: 'completed',
      totalTokens: 16,
      totalInputTokens: 13,
      totalOutputTokens: 3,
      totalDurationMs: expect.any(Number),
    });
  });

  it('closes the durable run if the visible tool query fails before the first LLM call', async () => {
    const test = setup();
    test.getToolsForTopic.mockRejectedValueOnce(new Error('tool lookup failed'));
    await expect(test.run()).resolves.toMatchObject({ runId: 'run', handled: false });
    expect(test.update).toHaveBeenCalledWith({
      where: { id: 'run' },
      data: {
        status: 'failed',
        finishedAt: expect.any(Date),
        steps: 0,
        toolCallsCount: 0,
        errorMessage: 'tool lookup failed',
      },
    });
    expect(test.updateRunSummary).toHaveBeenCalledWith(
      'run',
      expect.objectContaining({ terminationCode: 'error' }),
    );
    expect(test.generate).not.toHaveBeenCalled();
    expect(test.steps().map((step) => step.stepType)).toEqual(['routing']);
  });

  it('finishes the run even when every trace write fails', async () => {
    const test = setup();
    test.createStep.mockRejectedValue(new Error('trace table unavailable'));
    test.updateRunSummary.mockRejectedValue(new Error('trace summary unavailable'));
    test.generate.mockResolvedValueOnce(answer);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(test.run()).resolves.toMatchObject({ handled: true, responseText: 'Respuesta' });
      expect(test.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'completed' }) }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('records only the guardrail decision when it replaces model output', async () => {
    const test = setup();
    const blockedText = '```\nprivate-model-text\n```';
    test.generate.mockResolvedValueOnce({ ...answer, text: blockedText });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const result = await test.run();
      expect(result.handled).toBe(true);
      expect(result.responseText).not.toContain('private-model-text');
      expect(test.steps()[2]).toMatchObject({
        stepType: 'guardrail',
        status: 'blocked',
        metadata: { reason: 'code_block_markdown', action: 'block_and_replace_output' },
      });
      expect(JSON.stringify(test.steps())).not.toContain('private-model-text');
      expect(test.updateRunSummary).toHaveBeenCalledWith(
        'run',
        expect.objectContaining({ terminationCode: 'guardrail' }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('records the iteration guard when it cuts the loop but preserves existing text', async () => {
    const test = setup(undefined, { maxIterations: 1 });
    test.generate.mockResolvedValueOnce({ ...toolReply, text: answer.text });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(test.run()).resolves.toMatchObject({ responseText: answer.text });
      expect(test.steps()[4]).toMatchObject({
        stepType: 'guardrail',
        metadata: { reason: 'max_iterations', action: 'stop_loop' },
      });
      expect(test.updateRunSummary).toHaveBeenCalledWith(
        'run',
        expect.objectContaining({ terminationCode: 'max_steps' }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('records a duplicate tool rejection without logging serialized tool inputs', async () => {
    const test = setup();
    test.generate.mockResolvedValue(toolReply);
    const info = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(test.run()).resolves.toMatchObject({
        handled: true,
        guardReason: 'max_tool_calls',
      });
      expect(test.execution).toHaveBeenCalledTimes(1);
      expect(test.steps().find((step) => step.stepType === 'tool_rejected')).toMatchObject({
        toolCallId: undefined,
        metadata: { toolName: 'assignDepartment', rejectionReason: 'duplicate_tool_loop' },
      });
      expect(JSON.stringify([...info.mock.calls, ...warn.mock.calls])).not.toContain(
        'private-tool-input',
      );
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });

  it('records an uncertain reexecution rejection and never runs the reserved operation again', async () => {
    const findFirst = jest.fn(async (_query: unknown) => ({ id: 'previous-run-tool-call' }));
    const internal = { execute: jest.fn(async () => ({})) };
    const toolLogger = {
      startToolCall: jest.fn(async () => 'rejected-call'),
      failToolCall: jest.fn(async () => undefined),
    };
    const toolRunner = new ToolRunner(
      internal as never,
      {} as never,
      toolLogger as never,
      undefined,
      { aiToolCall: { findFirst } } as never,
    );
    const test = setup(toolRunner);
    test.getToolsForTopic.mockResolvedValueOnce([
      {
        id: 'tool',
        name: 'assignDepartment',
        internalKey: 'assignDepartment',
        kind: 'internal',
        timeoutMs: 2000,
        allowlistDomains: [],
      },
    ]);
    test.generate.mockResolvedValueOnce(toolReply);
    await expect(test.run()).resolves.toMatchObject({ runId: 'run', handled: false });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ inputPayload: { equals: toolReply.toolCalls[0]?.input } }),
      }),
    );
    expect(internal.execute).not.toHaveBeenCalled();
    expect(test.steps().map((step) => step.stepType)).toEqual([
      'routing',
      'llm_call',
      'tool_rejected',
    ]);
    expect(test.steps()[2]).toMatchObject({
      toolCallId: undefined,
      metadata: { rejectionReason: 'reexecution_blocked', toolName: 'assignDepartment' },
    });
  });
});
