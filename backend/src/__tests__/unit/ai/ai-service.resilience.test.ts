import { describe, expect, it, jest } from '@jest/globals';
import { MessageDirection } from '@prisma/client';
import type { AIExecutionContext } from '../../../ai/core/types';
import type { OrchestratorResult } from '../../../ai/orchestrator/orchestrator';
import { AIService } from '../../../ai/services/ai.service';
import { AiTraceRecorder } from '../../../ai/tracing/ai-trace.recorder';
import { runWithTenant } from '../../../database/tenant-context';
import type { AiTraceRepository } from '../../../repositories/ai-trace.repository';

function buildContext(): AIExecutionContext {
  return {
    conversationId: 'conv-1',
    citizenId: 'citizen-1',
    phone: '5210000000000',
    messageId: 'msg-in-1',
    messageText: 'Hola',
    flowState: 'BOT_FLOW',
    correlationId: 'corr-1',
  };
}

function buildService(params: {
  run: (input: {
    onChunk?: (payload: unknown) => Promise<void> | void;
  }) => Promise<OrchestratorResult>;
  onStreamDone?: () => Promise<void>;
  onStreamChunk?: () => Promise<void>;
  findInbound?: () => Promise<{ ticketId: string | null }[]>;
}): {
  service: AIService;
  enqueue: jest.Mock;
  create: jest.Mock;
  findByIdempotencyKey: jest.Mock;
} {
  const enqueue = jest.fn(async () => undefined);
  const create = jest.fn(async () => ({ id: 'msg-out-1' }));
  const findRecent = jest.fn(async () => []);
  const findByIdempotencyKey = jest.fn(async () => null);

  const service = new AIService({
    prisma: { message: { findMany: params.findInbound ?? (async () => []) } } as never,
    outboxProcessor: { enqueue } as never,
    messageRepo: { findRecentForAiContext: findRecent, create, findByIdempotencyKey } as never,
    citizenRepo: {} as never,
    conversationRepo: {} as never,
    ...(params.onStreamDone ? { onStreamDone: params.onStreamDone } : {}),
    ...(params.onStreamChunk ? { onStreamChunk: params.onStreamChunk } : {}),
  });

  const mocked = service as unknown as {
    orchestrator: unknown;
    agentRegistry: unknown;
  };
  mocked.orchestrator = {
    run: jest.fn(params.run),
  };
  mocked.agentRegistry = {
    resolveLineAgent: jest.fn(async () => ({
      lineId: 'line-1',
      agent: { id: 'agent-1', name: 'Asistente municipal' },
    })),
  };

  return { service, enqueue, create, findByIdempotencyKey };
}

describe('AIService batch context contracts', () => {
  it('delivers an excluded fallback with a durable context marker', async () => {
    const text = 'Fallback reply';
    const { service, enqueue, create } = buildService({
      run: async () => ({
        handled: true,
        runId: 'run',
        responseText: text,
        excludeFromAiContext: true,
      }),
    });
    await expect(service.handleMessage(buildContext())).resolves.toEqual({
      handled: true,
      runId: 'run',
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        body: text,
        meta: {
          source: 'ai',
          aiRunId: 'run',
          aiAgentName: 'Asistente municipal',
          excludeFromAiContext: true,
        },
      }),
    );
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it.each(['blank', 'aborted'])(
    'does not deliver a %s completion as an assistant message',
    async (kind) => {
      const controller = new AbortController();
      const onStreamDone = jest.fn(async () => undefined);
      const { service, enqueue, create } = buildService({
        onStreamDone,
        run: async () => {
          if (kind === 'aborted') controller.abort();
          return {
            handled: true,
            runId: 'run',
            responseText: kind === 'blank' ? '  ' : 'Late reply',
          };
        },
      });
      await expect(
        service.handleMessage({ ...buildContext(), abortSignal: controller.signal }),
      ).resolves.toEqual({ handled: false, runId: 'run' });
      expect(create).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
      expect(onStreamDone).toHaveBeenCalledWith(expect.objectContaining({ handled: false }));
    },
  );

  it('attributes the complete inbound batch even when the run produces no reply', async () => {
    const run = jest.fn(async (_input: unknown) => ({ handled: false, runId: 'run' }));
    const { service } = buildService({
      run,
      findInbound: async () => [{ ticketId: 'ticket-a' }, { ticketId: 'ticket-a' }],
    });

    await runWithTenant('tenant-a', () =>
      service.handleMessage({ ...buildContext(), excludeMessageIds: ['fragment'] }),
    );

    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        turn: expect.objectContaining({
          ticketId: 'ticket-a',
          inboundMessageIds: ['fragment', 'msg-in-1'],
        }),
      }),
    );
  });

  it.each([
    {
      label: 'mixed tickets',
      findInbound: async () => [{ ticketId: 'ticket-a' }, { ticketId: 'ticket-b' }],
    },
    { label: 'missing fragment', findInbound: async () => [{ ticketId: 'ticket-a' }] },
    {
      label: 'failed lookup',
      findInbound: async () => {
        throw new Error('sensitive database failure');
      },
    },
  ])('leaves attribution unset for $label without dropping the reply', async ({ findInbound }) => {
    const run = jest.fn(async (_input: unknown) => ({
      handled: true,
      runId: 'run',
      responseText: 'Ok',
    }));
    const { service, enqueue } = buildService({ run, findInbound });
    await expect(
      runWithTenant('tenant-a', () =>
        service.handleMessage({ ...buildContext(), excludeMessageIds: ['fragment'] }),
      ),
    ).resolves.toEqual({ handled: true, runId: 'run' });
    expect(run.mock.calls[0][0]).toMatchObject({
      turn: { inboundMessageIds: ['fragment', 'msg-in-1'] },
    });
    expect(run.mock.calls[0][0]).not.toHaveProperty('turn.ticketId');
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('links the durable outbound rows with the same turn key used for delivery', async () => {
    const repo = {
      createStep: jest.fn<AiTraceRepository['createStep']>().mockResolvedValue(undefined),
      updateRunSummary: jest
        .fn<AiTraceRepository['updateRunSummary']>()
        .mockResolvedValue(undefined),
      linkOutboundToRun: jest.fn<AiTraceRepository['linkOutboundToRun']>().mockResolvedValue({
        outboundMessageId: 'message',
        outboxEventId: 'event',
      }),
    };
    const recorder = new AiTraceRecorder(repo, 'run', 'correlation', new Date());
    const onStreamDone = jest.fn(async () => undefined);
    const { service, enqueue } = buildService({
      run: async () => ({ handled: true, responseText: 'Ok', runId: 'run', trace: recorder }),
      onStreamDone,
    });
    enqueue.mockImplementation(async () => {
      expect(repo.linkOutboundToRun).not.toHaveBeenCalled();
    });
    await expect(service.handleMessage({ ...buildContext(), batchGeneration: 7 })).resolves.toEqual(
      { handled: true, runId: 'run' },
    );
    expect(repo.linkOutboundToRun).toHaveBeenCalledWith('run', 'conv-1', 'ai:conv-1:batch:7');
    expect(repo.createStep).toHaveBeenCalledWith(
      'run',
      expect.objectContaining({
        stepType: 'outbound',
        metadata: { outboundMessageId: 'message', outboxEventId: 'event' },
      }),
    );
    enqueue.mockImplementationOnce(async () => {
      throw new Error('dispatch failed');
    });
    await expect(service.handleMessage({ ...buildContext(), batchGeneration: 8 })).rejects.toThrow(
      'dispatch failed',
    );
    expect(repo.linkOutboundToRun).toHaveBeenLastCalledWith('run', 'conv-1', 'ai:conv-1:batch:8');
    expect(onStreamDone).toHaveBeenLastCalledWith(expect.objectContaining({ handled: true }));
  });

  it('passes excludeMessageIds to findRecentForAiContext in single-event path', async () => {
    const findRecent = jest.fn(async () => []);
    const enqueue = jest.fn(async () => undefined);
    const create = jest.fn(async () => ({ id: 'msg-out-1' }));
    const service = new AIService({
      prisma: {} as never,
      outboxProcessor: { enqueue } as never,
      messageRepo: {
        findRecentForAiContext: findRecent,
        create,
        findByIdempotencyKey: jest.fn(async () => null),
      } as never,
      citizenRepo: {} as never,
      conversationRepo: {} as never,
    });
    const mocked = service as unknown as {
      orchestrator: { run: jest.Mock };
      agentRegistry: { resolveLineAgent: jest.Mock };
    };
    mocked.orchestrator = {
      run: jest.fn(async () => ({ handled: true, responseText: 'Ok', runId: 'run-1' })),
    };
    mocked.agentRegistry = {
      resolveLineAgent: jest.fn(async () => ({
        lineId: 'line-1',
        agent: { id: 'agent-1', name: 'Asistente municipal' },
      })),
    };

    await service.handleMessage(buildContext());

    expect(findRecent).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        limit: 20,
        excludeMessageIds: ['msg-in-1'],
      }),
    );
  });

  it('passes every fragment id to findRecentForAiContext when batchGeneration is present', async () => {
    const findRecent = jest.fn(async () => []);
    const enqueue = jest.fn(async () => undefined);
    const create = jest.fn(async () => ({ id: 'msg-out-1' }));
    const service = new AIService({
      prisma: {} as never,
      outboxProcessor: { enqueue } as never,
      messageRepo: {
        findRecentForAiContext: findRecent,
        create,
        findByIdempotencyKey: jest.fn(async () => null),
      } as never,
      citizenRepo: {} as never,
      conversationRepo: {} as never,
    });
    const mocked = service as unknown as {
      orchestrator: { run: jest.Mock };
      agentRegistry: { resolveLineAgent: jest.Mock };
    };
    mocked.orchestrator = {
      run: jest.fn(async () => ({ handled: true, responseText: 'Ok', runId: 'run-2' })),
    };
    mocked.agentRegistry = {
      resolveLineAgent: jest.fn(async () => ({
        lineId: 'line-1',
        agent: { id: 'agent-1', name: 'Asistente municipal' },
      })),
    };

    await service.handleMessage({
      ...buildContext(),
      excludeMessageIds: ['msg-1', 'msg-2', 'msg-3'],
      batchGeneration: 7,
    });

    expect(findRecent).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        limit: 20,
        excludeMessageIds: ['msg-1', 'msg-2', 'msg-3'],
      }),
    );
  });

  it('uses the generation-derived outbox key for batched replies', async () => {
    const findRecent = jest.fn(async () => []);
    const enqueue = jest.fn(async () => undefined);
    const create = jest.fn(async () => ({ id: 'msg-out-1' }));
    const service = new AIService({
      prisma: {} as never,
      outboxProcessor: { enqueue } as never,
      messageRepo: {
        findRecentForAiContext: findRecent,
        create,
        findByIdempotencyKey: jest.fn(async () => null),
      } as never,
      citizenRepo: {} as never,
      conversationRepo: {} as never,
    });
    const mocked = service as unknown as {
      orchestrator: { run: jest.Mock };
      agentRegistry: { resolveLineAgent: jest.Mock };
    };
    mocked.orchestrator = {
      run: jest.fn(async () => ({ handled: true, responseText: 'Ok', runId: 'run-3' })),
    };
    mocked.agentRegistry = {
      resolveLineAgent: jest.fn(async () => ({
        lineId: 'line-1',
        agent: { id: 'agent-1', name: 'Asistente municipal' },
      })),
    };

    await service.handleMessage({
      ...buildContext(),
      messageId: 'msg-last',
      excludeMessageIds: ['msg-1', 'msg-last'],
      batchGeneration: 7,
    });

    expect(enqueue).toHaveBeenCalledWith(
      '5210000000000',
      expect.anything(),
      'ai:conv-1:batch:7',
      'conv-1',
      expect.anything(),
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: 'ai:conv-1:batch:7',
      }),
    );
  });

  it('keeps the single-event outbox key when batchGeneration is absent', async () => {
    const findRecent = jest.fn(async () => []);
    const enqueue = jest.fn(async () => undefined);
    const create = jest.fn(async () => ({ id: 'msg-out-1' }));
    const service = new AIService({
      prisma: {} as never,
      outboxProcessor: { enqueue } as never,
      messageRepo: {
        findRecentForAiContext: findRecent,
        create,
        findByIdempotencyKey: jest.fn(async () => null),
      } as never,
      citizenRepo: {} as never,
      conversationRepo: {} as never,
    });
    const mocked = service as unknown as {
      orchestrator: { run: jest.Mock };
      agentRegistry: { resolveLineAgent: jest.Mock };
    };
    mocked.orchestrator = {
      run: jest.fn(async () => ({ handled: true, responseText: 'Ok', runId: 'run-4' })),
    };
    mocked.agentRegistry = {
      resolveLineAgent: jest.fn(async () => ({
        lineId: 'line-1',
        agent: { id: 'agent-1', name: 'Asistente municipal' },
      })),
    };

    await service.handleMessage(buildContext());

    expect(enqueue).toHaveBeenCalledWith(
      '5210000000000',
      expect.anything(),
      'ai:conv-1:msg-in-1',
      'conv-1',
      expect.anything(),
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: 'ai:conv-1:msg-in-1',
      }),
    );
  });
});

describe('AIService resilience', () => {
  it('envía y persiste el outbound aunque la notificación de fin de stream falle', async () => {
    const { service, enqueue, create } = buildService({
      run: async () => ({ handled: true, responseText: 'Hola ciudadano', runId: 'run-1' }),
      onStreamDone: async () => {
        throw new Error('Unable to detect a Project Id in the current environment.');
      },
    });

    const result = await service.handleMessage(buildContext());

    expect(result).toEqual({ handled: true, runId: 'run-1' });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        body: 'Hola ciudadano',
        direction: MessageDirection.outbound,
        idempotencyKey: 'ai:conv-1:msg-in-1',
        meta: expect.objectContaining({
          source: 'ai',
          aiRunId: 'run-1',
          aiAgentName: 'Asistente municipal',
        }),
      }),
    );
    expect(create.mock.invocationCallOrder[0]).toBeLessThan(enqueue.mock.invocationCallOrder[0]);
  });

  it('no aborta la corrida si falla la publicación de un chunk de streaming', async () => {
    const { service, enqueue, create } = buildService({
      run: async (input) => {
        await input.onChunk?.({
          runId: 'run-2',
          provider: 'openai',
          model: 'gpt-4o-mini',
          chunk: { textDelta: 'Ho', accumulatedText: 'Ho' },
          iteration: 1,
        });
        return { handled: true, responseText: 'Hola ciudadano', runId: 'run-2' };
      },
      onStreamChunk: async () => {
        throw new Error('Unable to detect a Project Id in the current environment.');
      },
    });

    const result = await service.handleMessage(buildContext());

    expect(result).toEqual({ handled: true, runId: 'run-2' });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('no envía nada cuando el orquestador no maneja el mensaje', async () => {
    const { service, enqueue, create } = buildService({
      run: async () => ({ handled: false, runId: 'run-3' }),
      onStreamDone: async () => undefined,
    });

    const result = await service.handleMessage(buildContext());

    expect(result).toEqual({ handled: false, runId: 'run-3' });
    expect(enqueue).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('reutiliza el mensaje existente ante P2002 y sigue encolando el outbox', async () => {
    const { service, enqueue, create, findByIdempotencyKey } = buildService({
      run: async () => ({ handled: true, responseText: 'Hola ciudadano', runId: 'run-4' }),
    });
    create.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }) as never,
    );
    findByIdempotencyKey.mockResolvedValueOnce({ id: 'msg-out-existing' } as never);

    const result = await service.handleMessage(buildContext());

    expect(result).toEqual({ handled: true, runId: 'run-4' });
    expect(findByIdempotencyKey).toHaveBeenCalledWith('ai:conv-1:msg-in-1');
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});
