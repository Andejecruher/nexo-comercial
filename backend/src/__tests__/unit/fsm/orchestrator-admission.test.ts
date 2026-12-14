import { describe, expect, it, jest } from '@jest/globals';
import type { AIExecutionContext } from '../../../ai/core/types';
import { AIOrchestrator } from '../../../ai/orchestrator/orchestrator';

/**
 * Phase 2.8D.1 — admission boundary regressions.
 *
 * The AI writer path is fail-closed: without an admitted execution scope there
 * is no model turn, no tool invocation and no operative run. These tests pin
 * that boundary, plus the terminal-transition steering and cancellation rules,
 * so a future change cannot silently restore the legacy fallback.
 */

const SCOPE = {
  executionId: 'run-1',
  attemptToken: '00000000-0000-4000-8000-000000000001',
  deadline: new Date(Date.now() + 60_000),
  principal: { kind: 'historical_compat', trigger: 'historical_inbound_message' },
};

function makeContext(overrides?: Partial<AIExecutionContext>): AIExecutionContext {
  return {
    conversationId: 'conv-1',
    citizenId: 'citizen-1',
    phone: '5491100001111',
    messageId: 'msg-1',
    messageText: 'Hola',
    flowState: 'BOT_FLOW',
    correlationId: 'corr-1',
    ...overrides,
  };
}

const BASE_INPUT = {
  context: makeContext(),
  lineId: 'line-1',
  agent: { id: 'agent-1', provider: 'openai' as const, model: 'gpt-4o' },
};

function makeTopicRegistry() {
  return {
    resolve: jest.fn(async () => ({
      topicId: 'topic-1',
      promptId: 'prompt-1',
      promptContent: 'Sos un asistente',
    })),
  };
}

function makeToolRegistry() {
  return {
    getToolsForTopic: jest.fn(async () => [
      {
        id: 'tool-1',
        name: 'createCitizen',
        description: 'Crea ciudadano',
        kind: 'internal' as const,
        internalKey: 'createCitizen',
        timeoutMs: 5000,
        allowlistDomains: [],
      },
    ]),
  };
}

function makeLogger() {
  return {
    startRun: jest.fn(async () => 'legacy-run'),
    completeRun: jest.fn(async () => {}),
    failRun: jest.fn(async () => {}),
    skipRun: jest.fn(async () => {}),
    markOutputGuardrail: jest.fn(async () => {}),
    startToolCall: jest.fn(async () => 'call-1'),
    completeToolCall: jest.fn(async () => {}),
    failToolCall: jest.fn(async () => {}),
  };
}

function makeProviderFactory(
  responses: Array<{
    text?: string;
    toolCalls?: Array<{ id: string; name: string; input: Record<string, unknown> }>;
  }> = [{ text: 'respuesta final', toolCalls: [] }],
) {
  let index = 0;
  const calls: Array<{ tools: Array<{ name: string }> }> = [];
  return {
    calls,
    create: jest.fn(() => ({
      generate: jest.fn(async (input: { tools: Array<{ name: string }> }) => {
        calls.push({ tools: input.tools });
        const response = responses[index] ?? { text: 'respuesta final', toolCalls: [] };
        index += 1;
        return {
          text: response.text ?? '',
          toolCalls: response.toolCalls ?? [],
          raw: {},
          providerUnavailable: false,
        };
      }),
    })),
  };
}

function makeBoundary(
  start: () => Promise<unknown>,
  overrides: Record<string, unknown> = {},
) {
  return {
    start: jest.fn(start),
    nextStep: jest.fn(async () => true),
    revalidate: jest.fn(async () => true),
    finish: jest.fn(async () => true),
    cancel: jest.fn(async () => {}),
    ...overrides,
  } as never;
}

describe('AIOrchestrator — mandatory admission', () => {
  it('does not invoke the model or tools, and never creates a legacy run, without an authorization boundary', async () => {
    const providerFactory = makeProviderFactory();
    const toolRunner = { execute: jest.fn(async () => ({ ok: true })) };
    const logger = makeLogger();
    const orchestrator = new AIOrchestrator(
      providerFactory as never,
      makeTopicRegistry() as never,
      makeToolRegistry() as never,
      toolRunner as never,
      logger as never,
    );

    const result = await orchestrator.run(BASE_INPUT);

    expect(result).toEqual({ handled: false });
    expect(providerFactory.create).not.toHaveBeenCalled();
    expect(toolRunner.execute).not.toHaveBeenCalled();
    // PRE-2: the contained writer is unreachable as a fallback execution path.
    expect(logger.startRun).not.toHaveBeenCalled();
  });

  it('stays fail-closed when the boundary refuses admission', async () => {
    const providerFactory = makeProviderFactory();
    const toolRunner = { execute: jest.fn(async () => ({ ok: true })) };
    const logger = makeLogger();
    const boundary = makeBoundary(async () => undefined);
    const orchestrator = new AIOrchestrator(
      providerFactory as never,
      makeTopicRegistry() as never,
      makeToolRegistry() as never,
      toolRunner as never,
      logger as never,
      undefined,
      boundary,
    );

    const result = await orchestrator.run(BASE_INPUT);

    expect(result).toEqual({ handled: false });
    expect((boundary as unknown as { start: jest.Mock }).start).toHaveBeenCalledTimes(1);
    expect(providerFactory.create).not.toHaveBeenCalled();
    expect(toolRunner.execute).not.toHaveBeenCalled();
    expect(logger.startRun).not.toHaveBeenCalled();
  });

  it('propagates an admission failure without falling back to model execution', async () => {
    const providerFactory = makeProviderFactory();
    const toolRunner = { execute: jest.fn(async () => ({ ok: true })) };
    const logger = makeLogger();
    const boundary = makeBoundary(async () => {
      throw new Error('admission_unavailable');
    });
    const orchestrator = new AIOrchestrator(
      providerFactory as never,
      makeTopicRegistry() as never,
      makeToolRegistry() as never,
      toolRunner as never,
      logger as never,
      undefined,
      boundary,
    );

    await expect(orchestrator.run(BASE_INPUT)).rejects.toThrow('admission_unavailable');
    expect(providerFactory.create).not.toHaveBeenCalled();
    expect(toolRunner.execute).not.toHaveBeenCalled();
    expect(logger.startRun).not.toHaveBeenCalled();
  });

  it('cancels an admitted run before the first model turn and does not execute tools', async () => {
    const providerFactory = makeProviderFactory();
    const toolRunner = { execute: jest.fn(async () => ({ ok: true })) };
    const boundary = makeBoundary(async () => ({ kind: 'admitted', scope: SCOPE, tools: [] }));
    const orchestrator = new AIOrchestrator(
      providerFactory as never,
      makeTopicRegistry() as never,
      makeToolRegistry() as never,
      toolRunner as never,
      makeLogger() as never,
      undefined,
      boundary,
    );
    const abort = new AbortController();
    abort.abort();

    const result = await orchestrator.run({
      ...BASE_INPUT,
      context: makeContext({ abortSignal: abort.signal }),
    });

    expect(result).toEqual({ handled: false, runId: 'run-1' });
    expect((boundary as unknown as { cancel: jest.Mock }).cancel).toHaveBeenCalledWith(SCOPE);
    expect(providerFactory.create).not.toHaveBeenCalled();
    expect(toolRunner.execute).not.toHaveBeenCalled();
  });
});

describe('AIOrchestrator — authorized terminal transition', () => {
  it('keeps steering after a terminal transition and skips hallucinated tools for an admitted run', async () => {
    const closeCall = {
      id: 'tc-close',
      name: 'closeConversation',
      input: { conversationId: 'conv-1' },
    };
    const hallucinated = {
      id: 'tc-hack',
      name: 'createCitizen',
      input: { phone: '5491100001111' },
    };
    const providerFactory = makeProviderFactory([
      { toolCalls: [closeCall] },
      { toolCalls: [hallucinated] },
      { text: 'Cierre cordial.', toolCalls: [] },
    ]);
    const toolRunner = {
      execute: jest.fn(async () => ({ closed: true, flowState: 'CLOSED' })),
    };
    const boundary = makeBoundary(async () => ({
      kind: 'admitted',
      scope: SCOPE,
      tools: [{ name: 'closeConversation' }],
    }));
    const orchestrator = new AIOrchestrator(
      providerFactory as never,
      makeTopicRegistry() as never,
      makeToolRegistry() as never,
      toolRunner as never,
      makeLogger() as never,
      { maxIterations: 6, maxToolCalls: 10 },
      boundary,
    );

    const result = await orchestrator.run(BASE_INPUT);

    // Exactly one authorized tool ran; the post-terminal hallucination did not.
    expect(toolRunner.execute).toHaveBeenCalledTimes(1);
    expect(toolRunner.execute).toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({ name: 'closeConversation' }),
      expect.any(Array),
      expect.objectContaining({ execution: SCOPE }),
    );
    // The model stops being offered tools once the terminal transition lands.
    expect(providerFactory.calls[1]?.tools).toEqual([]);
    expect(result.handled).toBe(true);
    expect(result.execution).toBe(SCOPE);
  });
});
