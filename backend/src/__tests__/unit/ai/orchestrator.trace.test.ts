import { describe, expect, it, jest } from '@jest/globals';
import type { AIProvider, AIResponse } from '../../../ai/core/types';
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
    { createStep, updateRunSummary, linkOutboundToRun },
  );
  const run = () => runWithTenant('tenant', () => orchestrator.run(input));
  const steps = (): TraceStepWrite[] => createStep.mock.calls.map(([, step]) => step);
  return {
    create,
    update,
    getToolsForTopic,
    generate,
    updateRunSummary,
    execution,
    createStep,
    run,
    steps,
  };
}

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
