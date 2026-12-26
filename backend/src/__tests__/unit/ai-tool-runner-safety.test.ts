import { describe, expect, it, jest, beforeEach } from '@jest/globals';
import { ToolRunner, ToolRunnerContext } from '../../ai/runners/tool.runner';
import { AIToolCall, AIToolDefinition } from '../../ai/core/types';
import { runWithTenant } from '../../database/tenant-context';

function makeTool(overrides?: Partial<AIToolDefinition>): AIToolDefinition {
  return {
    id: 'tool-1',
    name: 'upsertContactProfile',
    description: 'Crea ciudadano',
    kind: 'internal',
    internalKey: 'upsertContactProfile',
    timeoutMs: 5000,
    allowlistDomains: [],
    ...overrides,
  };
}

function makeCall(overrides?: Partial<AIToolCall>): AIToolCall {
  return {
    id: 'call-1',
    name: 'upsertContactProfile',
    input: { name: 'Ana' },
    ...overrides,
  };
}

function makeContext(overrides?: Partial<ToolRunnerContext>): ToolRunnerContext {
  return {
    conversationId: 'conv-1',
    tenantId: 'tenant-1',
    citizenId: 'citizen-1',
    phone: '5491100001111',
    correlationId: 'corr-1',
    ...overrides,
  };
}

function makeLoggerMock() {
  return {
    startToolCall: jest.fn(async () => 'callId-1'),
    completeToolCall: jest.fn(async () => {}),
    failToolCall: jest.fn(async () => {}),
  };
}

describe('ToolRunner — seguridad de escritura (B4-R4)', () => {
  it('executes a tenant tool only for the active owner, even after topic selection', async () => {
    const external = { execute: jest.fn(async () => ({ rates: { MXN: 1900 } })) };
    const logger = makeLoggerMock();
    const runner = new ToolRunner({} as never, external as never, logger as never);
    const tool = makeTool({
      name: 'getExchangeRate', kind: 'external', tenantId: 'tenant-1', effectClass: 'verified_read',
    });
    const call = makeCall({ name: tool.name, input: { from: 'USD', to: 'MXN', amount: 100 } });
    await expect(runWithTenant('tenant-1', () => runner.execute('run-1', call, [tool])))
      .resolves.toEqual({ rates: { MXN: 1900 } });
    await expect(runWithTenant('tenant-2', () => runner.execute('run-2', call, [tool])))
      .rejects.toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
    await expect(runner.execute('run-3', call, [tool]))
      .rejects.toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
    expect(external.execute).toHaveBeenCalledTimes(1);
    expect(external.execute).toHaveBeenCalledWith(tool, call.input);
    expect(logger.completeToolCall).toHaveBeenCalledWith(
      'callId-1',
      { rates: { MXN: 1900 } },
      expect.any(Number),
    );
  });

  it('marca incierto (UNCERTAIN_EXTERNAL_EFFECT) cuando una escritura falla por timeout/red', async () => {
    const internal = {
      execute: jest.fn(async () => {
        throw new Error('fetch failed');
      }),
    };
    const external = { execute: jest.fn(async () => ({})) };
    const logger = makeLoggerMock();

    const runner = new ToolRunner(internal as never, external as never, logger as never);
    const tool = makeTool(); // upsertContactProfile -> non_idempotent_write
    const call = makeCall();
    const ctx = makeContext();

    await expect(runner.execute('run-1', call, [tool], ctx)).rejects.toThrow(
      /UNCERTAIN_EXTERNAL_EFFECT/,
    );
    expect(logger.failToolCall).toHaveBeenCalledWith(
      'callId-1',
      expect.stringContaining('UNCERTAIN_EXTERNAL_EFFECT'),
      expect.any(Number),
    );
  });

  it('no marca incierto un fallo de negocio permanente en escritura', async () => {
    const internal = {
      execute: jest.fn(async () => {
        throw new Error('CITIZEN_NOT_FOUND');
      }),
    };
    const external = { execute: jest.fn(async () => ({})) };
    const logger = makeLoggerMock();

    const runner = new ToolRunner(internal as never, external as never, logger as never);
    const tool = makeTool();
    const call = makeCall();
    const ctx = makeContext();

    await expect(runner.execute('run-1', call, [tool], ctx)).rejects.toThrow('CITIZEN_NOT_FOUND');
    expect(logger.failToolCall).toHaveBeenCalledWith(
      'callId-1',
      'CITIZEN_NOT_FOUND',
      expect.any(Number),
    );
  });

  it('bloquea reejecución si existe fila running (abandonada/activa) para la misma operación lógica', async () => {
    const internal = {
      execute: jest.fn(async () => ({ citizenId: 'c-1' })),
    };
    const external = { execute: jest.fn(async () => ({})) };
    const logger = makeLoggerMock();

    const { runWithTenant } = await import('../../database/tenant-context');
    const prisma = {
      aiToolCall: {
        findFirst: jest.fn(async () => ({ id: 'prior-running-1' })),
      },
    };

    const runner = new ToolRunner(
      internal as never,
      external as never,
      logger as never,
      undefined,
      prisma as never,
    );
    const tool = makeTool();
    const call = makeCall();
    const ctx = makeContext();

    await expect(
      runWithTenant('tenant-1', async () => runner.execute('run-2', call, [tool], ctx)),
    ).rejects.toThrow(/UNCERTAIN_EXTERNAL_EFFECT/);
    expect(internal.execute).not.toHaveBeenCalled();
  });

  it('bloquea reejecución si existe resultado incierto previo para la misma operación lógica', async () => {
    const internal = {
      execute: jest.fn(async () => ({ citizenId: 'c-1' })),
    };
    const external = { execute: jest.fn(async () => ({})) };
    const logger = makeLoggerMock();

    const { runWithTenant } = await import('../../database/tenant-context');
    const prisma = {
      aiToolCall: {
        findFirst: jest.fn(async () => ({ id: 'prior-uncertain-1' })),
      },
    };

    const runner = new ToolRunner(
      internal as never,
      external as never,
      logger as never,
      undefined,
      prisma as never,
    );
    const tool = makeTool();
    const call = makeCall();
    const ctx = makeContext();

    await expect(
      runWithTenant('tenant-1', async () => runner.execute('run-1', call, [tool], ctx)),
    ).rejects.toThrow(/UNCERTAIN_EXTERNAL_EFFECT/);
    expect(internal.execute).not.toHaveBeenCalled();
  });
});
