import type { AIToolCall, AIToolDefinition } from '../../../ai/core/types';
import { FsmRouterV2 } from '../../../ai/fsm/fsm-router-v2';
import { ExternalToolRunner } from '../../../ai/runners/external-tool.runner';
import { ToolRunner, type ToolRunnerContext } from '../../../ai/runners/tool.runner';
import { ToolPolicy } from '../../../ai/security/tool-policy';
import { AiTraceRecorder } from '../../../ai/tracing/ai-trace.recorder';
import { runWithTenant } from '../../../database/tenant-context';
import type { AiTraceRepository } from '../../../repositories/ai-trace.repository';

const context: ToolRunnerContext = {
  conversationId: 'conversation',
  tenantId: 'tenant',
  citizenId: 'citizen',
  phone: '5550100',
  correlationId: 'correlation',
  fsmLockToken: 'lock',
};
const call: AIToolCall = {
  id: 'provider-call',
  providerToolCallId: 'provider-call',
  name: 'assignDepartment',
  input: { note: 'private' },
};
const tool: AIToolDefinition = {
  id: 'tool',
  name: call.name,
  internalKey: call.name,
  description: 'Assign a department',
  kind: 'internal',
  timeoutMs: 1000,
  allowlistDomains: [],
};
const position = { iteration: 2, position: 1 };
const toolPosition = { ...position, providerToolCallId: call.id };

function setup() {
  const createStep = jest.fn<
    ReturnType<AiTraceRepository['createStep']>,
    Parameters<AiTraceRepository['createStep']>
  >(async () => undefined);
  const recorder = new AiTraceRecorder(
    { createStep, updateRunSummary: jest.fn(), linkOutboundToRun: jest.fn() },
    'run',
    'correlation',
    new Date(),
  );
  const logger = {
    startToolCall: jest.fn(async () => 'durable-call'),
    completeToolCall: jest.fn(async () => undefined),
    failToolCall: jest.fn(async () => undefined),
  };
  const internal = {
    execute: jest.fn(async () => ({ assigned: true, departmentSlug: 'requested-slug' })),
  };
  return { logger, internal, createStep, observation: { recorder, ...position } };
}

function makeFsm() {
  let state = {
    attendanceMode: 'bot',
    botEnabled: true,
    meta: { flowState: 'DEPARTMENT_ROUTING', version: 3, departmentSlug: 'old-slug' },
  };
  const repo = {
    getConversationContext: jest.fn(async () => state),
    updateFlowState: jest.fn(async () => undefined),
    transferToDepartment: jest.fn(async () => {
      state = {
        attendanceMode: 'human',
        botEnabled: false,
        meta: { ...state.meta, departmentSlug: 'persisted-slug' },
      };
    }),
  };
  const fsm = new FsmRouterV2(repo as never, {} as never, {} as never, {} as never);
  return { fsm, repo };
}

it('preserves the guard input and orders a durable tool call before a confirmed same-state handoff', async () => {
  const { logger, internal, createStep, observation } = setup();
  const { fsm, repo } = makeFsm();
  const tx = {
    $queryRaw: jest.fn(async () => undefined),
    aiToolCall: {
      findFirst: jest.fn(async () => undefined),
      create: jest.fn(async () => ({ id: 'transactional-call' })),
    },
  };
  const prisma = { $transaction: (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) };
  const runner = new ToolRunner(
    internal as never,
    {} as never,
    logger as never,
    fsm,
    prisma as never,
  );
  await expect(
    runWithTenant('tenant', () => runner.execute('run', call, [tool], context, observation)),
  ).resolves.toEqual({
    assigned: true,
    departmentSlug: 'requested-slug',
    flowState: 'DEPARTMENT_ROUTING',
  });
  expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  expect(tx.aiToolCall.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ inputPayload: { equals: call.input } }),
    }),
  );
  expect(tx.aiToolCall.create).toHaveBeenCalledWith({
    data: expect.objectContaining({ ...toolPosition, inputPayload: call.input }),
  });
  expect(logger.startToolCall).not.toHaveBeenCalled();
  expect(repo.getConversationContext).toHaveBeenCalledTimes(2);
  expect(createStep.mock.calls.map(([, step]) => step)).toEqual([
    expect.objectContaining({
      stepType: 'tool_call',
      sequenceOrder: 1,
      toolCallId: 'transactional-call',
      iteration: 2,
      status: 'ok',
      metadata: { toolKind: 'internal', internalKey: 'assignDepartment' },
    }),
    expect.objectContaining({
      stepType: 'state_transition',
      sequenceOrder: 2,
      toolCallId: 'transactional-call',
      iteration: 2,
      status: 'ok',
      metadata: {
        confirmed: true,
        source: 'assignDepartment',
        before: {
          flowState: 'DEPARTMENT_ROUTING',
          attendanceMode: 'bot',
          botEnabled: true,
          departmentSlug: 'old-slug',
        },
        after: {
          flowState: 'DEPARTMENT_ROUTING',
          attendanceMode: 'human',
          botEnabled: false,
          departmentSlug: 'persisted-slug',
        },
      },
    }),
  ]);
});

it('preserves the reexecution audit row and traces the rejection without linking it', async () => {
  const { logger, internal, createStep, observation } = setup();
  const prisma = { aiToolCall: { findFirst: jest.fn(async () => ({ id: 'prior-call' })) } };
  const runner = new ToolRunner(
    internal as never,
    {} as never,
    logger as never,
    undefined,
    prisma as never,
  );
  await expect(
    runWithTenant('tenant', () => runner.execute('run', call, [tool], context, observation)),
  ).rejects.toThrow('UNCERTAIN_EXTERNAL_EFFECT');
  expect(logger.startToolCall).toHaveBeenCalledWith(
    'run',
    tool.id,
    tool.name,
    call.input,
    toolPosition,
  );
  expect(logger.failToolCall).toHaveBeenCalledWith(
    'durable-call',
    expect.stringContaining('prior-call'),
    expect.any(Number),
  );
  expect(internal.execute).not.toHaveBeenCalled();
  expect(createStep.mock.calls.map(([, step]) => step)).toEqual([
    expect.objectContaining({
      stepType: 'tool_rejected',
      status: 'blocked',
      iteration: 2,
      toolCallId: undefined,
      metadata: { rejectionReason: 'reexecution_blocked', toolName: call.name },
    }),
  ]);
});

it('retains the received HTTP status if the upstream body fails', async () => {
  const { logger, createStep, observation } = setup();
  const external = new ExternalToolRunner(new ToolPolicy(), async (_url, options) => {
    options.onStatus?.(206);
    throw new Error('incomplete body');
  });
  const externalTool: AIToolDefinition = {
    ...tool,
    name: 'external',
    kind: 'external',
    internalKey: undefined,
    tenantId: 'tenant',
    effectClass: 'verified_read',
    externalUrl: 'https://example.com/tool',
    allowlistDomains: ['example.com'],
  };
  const runner = new ToolRunner({} as never, external, logger as never);
  const execution = runWithTenant('tenant', () =>
    runner.execute('run', { ...call, name: 'external' }, [externalTool], context, observation),
  );
  await expect(execution).rejects.toThrow('incomplete body');
  expect(logger.failToolCall).toHaveBeenCalledWith(
    'durable-call',
    'incomplete body',
    expect.any(Number),
    206,
  );
  expect(createStep).toHaveBeenCalledWith(
    'run',
    expect.objectContaining({
      stepType: 'tool_call',
      status: 'error',
      metadata: {
        toolKind: 'external',
        httpMethod: 'POST',
        httpStatus: 206,
        errorCategory: 'execution_error',
        errorMessage: 'incomplete body',
      },
    }),
  );
});

it.each([
  ['not_allowed', [], 'not allowed'],
  ['tool_ownership_denied', [{ ...tool, tenantId: 'another-tenant' }], 'active tenant'],
  ['tenant_suspended', [tool], 'suspended'],
] as const)('traces %s without creating a tool call', async (reason, allowed, message) => {
  const { logger, internal, createStep, observation } = setup();
  const prisma = { tenant: { findUnique: jest.fn(async () => ({ status: 'suspended' })) } };
  const runner = new ToolRunner(
    internal as never,
    {} as never,
    logger as never,
    undefined,
    prisma as never,
  );
  await expect(
    runWithTenant('tenant', () => runner.execute('run', call, [...allowed], context, observation)),
  ).rejects.toThrow(message);
  expect(logger.startToolCall).not.toHaveBeenCalled();
  expect(internal.execute).not.toHaveBeenCalled();
  expect(createStep).toHaveBeenCalledWith(
    'run',
    expect.objectContaining({
      stepType: 'tool_rejected',
      status: 'blocked',
      toolCallId: undefined,
      metadata: { rejectionReason: reason, toolName: call.name },
    }),
  );
});

it.each([
  [200, false],
  [503, false],
  [200, true],
  [503, true],
] as const)('persists external response status %i with tracing=%s', async (status, traced) => {
  const { logger, createStep, observation } = setup();
  const external = new ExternalToolRunner(new ToolPolicy(), async () => ({
    status,
    text: '{"private":"response"}',
  }));
  const externalTool: AIToolDefinition = {
    ...tool,
    name: 'external',
    kind: 'external',
    internalKey: undefined,
    tenantId: 'tenant',
    effectClass: 'verified_read',
    externalUrl: 'https://example.com/tool',
    allowlistDomains: ['example.com'],
  };
  const runner = new ToolRunner({} as never, external, logger as never);
  const execution = runWithTenant('tenant', () =>
    traced
      ? runner.execute(
          'run',
          { ...call, name: externalTool.name },
          [externalTool],
          undefined,
          observation,
        )
      : runner.execute('run', { ...call, name: externalTool.name }, [externalTool]),
  );
  if (status === 200) {
    await expect(execution).resolves.toEqual({ private: 'response' });
    expect(logger.completeToolCall).toHaveBeenCalledWith(
      'durable-call',
      { private: 'response' },
      expect.any(Number),
      200,
    );
  } else {
    await expect(execution).rejects.toThrow('External tool HTTP 503');
    expect(logger.failToolCall).toHaveBeenCalledWith(
      'durable-call',
      'External tool HTTP 503',
      expect.any(Number),
      503,
    );
  }
  const startArgs = ['run', externalTool.id, externalTool.name, call.input];
  if (traced) {
    expect(logger.startToolCall).toHaveBeenCalledWith(...startArgs, toolPosition);
    expect(createStep).toHaveBeenCalledWith(
      'run',
      expect.objectContaining({
        stepType: 'tool_call',
        toolCallId: 'durable-call',
        status: status === 200 ? 'ok' : 'error',
        metadata: {
          toolKind: 'external',
          httpMethod: 'POST',
          httpStatus: status,
          ...(status === 503 ? { errorCategory: 'http_error', errorMessage: 'External tool HTTP 503' } : {}),
        },
      }),
    );
  } else {
    expect(logger.startToolCall).toHaveBeenCalledWith(...startArgs);
    expect(createStep).not.toHaveBeenCalled();
  }
});

it.each([
  ['no-op', 'skipped', false],
  ['post-read failure', 'skipped', false],
  ['transition failure', 'error', true],
] as const)(
  'keeps behavior and leaves confirmation false on %s',
  async (scenario, status, fails) => {
    const { logger, internal, createStep, observation } = setup();
    const { fsm, repo } = makeFsm();
    if (scenario === 'no-op') repo.transferToDepartment.mockResolvedValueOnce(undefined);
    if (scenario === 'post-read failure') {
      repo.updateFlowState.mockImplementationOnce(async () => {
        repo.getConversationContext.mockRejectedValueOnce(new Error('trace read failed'));
        return undefined;
      });
    }
    if (fails) repo.transferToDepartment.mockRejectedValueOnce(new Error('transition failed'));
    const runner = new ToolRunner(internal as never, {} as never, logger as never, fsm);
    const result = await runner.execute('run', call, [tool], context, observation);
    expect(result.flowState).toBe(fails ? undefined : 'DEPARTMENT_ROUTING');
    expect(logger.completeToolCall).toHaveBeenCalledTimes(1);
    expect(logger.failToolCall).not.toHaveBeenCalled();
    expect(createStep).toHaveBeenNthCalledWith(
      2,
      'run',
      expect.objectContaining({
        stepType: 'state_transition',
        status,
        metadata: expect.objectContaining({ confirmed: false, source: 'assignDepartment' }),
      }),
    );
  },
);

it('does not read FSM state again when tracing is disabled', async () => {
  const { logger, internal } = setup();
  const { fsm, repo } = makeFsm();
  const runner = new ToolRunner(internal as never, {} as never, logger as never, fsm);
  const result = await runner.execute('run', call, [tool], context);
  expect(result.flowState).toBe('DEPARTMENT_ROUTING');
  expect(repo.getConversationContext).toHaveBeenCalledTimes(1);
});

it('preserves the tool and FSM outcomes when the tool trace write fails', async () => {
  const { logger, internal, createStep, observation } = setup();
  const { fsm, repo } = makeFsm();
  createStep.mockRejectedValueOnce(new Error('trace insert failed'));
  const runner = new ToolRunner(internal as never, {} as never, logger as never, fsm);
  const result = await runner.execute('run', call, [tool], context, observation);
  expect(result.flowState).toBe('DEPARTMENT_ROUTING');
  expect(repo.transferToDepartment).toHaveBeenCalledTimes(1);
  expect(logger.completeToolCall).toHaveBeenCalledTimes(1);
  expect(logger.failToolCall).not.toHaveBeenCalled();
  expect(createStep).toHaveBeenNthCalledWith(
    2,
    'run',
    expect.objectContaining({ stepType: 'state_transition', sequenceOrder: 2, status: 'ok' }),
  );
});
