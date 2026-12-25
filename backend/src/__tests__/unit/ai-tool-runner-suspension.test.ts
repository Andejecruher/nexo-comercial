import { describe, expect, it, jest, beforeEach } from '@jest/globals';
import { getCurrentTenantId, runWithTenant } from '../../database/tenant-context';
import { ToolRunner } from '../../ai/runners/tool.runner';

function makeTool() {
  return {
    id: 'tool-1',
    name: 'upsertContactProfile',
    description: 'Crea ciudadano',
    kind: 'internal',
    internalKey: 'upsertContactProfile',
    timeoutMs: 5000,
    allowlistDomains: [],
  };
}

function makeCall() {
  return { id: 'call-1', name: 'upsertContactProfile', input: { name: 'Ana' } };
}

function makeLogger() {
  return {
    startToolCall: jest.fn(async () => 'callId-1'),
    completeToolCall: jest.fn(async () => {}),
    failToolCall: jest.fn(async () => {}),
  };
}

describe('ToolRunner — suspensión de tenant (B2-A)', () => {
  it('lanza TENANT_ACCESS_DENIED cuando el tenant está suspendido y la tool es de escritura', async () => {
    const prisma = {
      tenant: {
        findUnique: jest.fn(async () => ({ status: 'suspended' })),
      },
    };
    const internal = { execute: jest.fn(async () => ({})) };
    const external = { execute: jest.fn(async () => ({})) };
    const logger = makeLogger();
    const runner = new ToolRunner(
      internal as never,
      external as never,
      logger as never,
      undefined,
      prisma as never,
    );

    await runWithTenant('tenant-1', async () => {
      await expect(
        runner.execute(
          'run-1',
          makeCall() as never,
          [makeTool()] as never,
          { conversationId: 'conv-1', correlationId: 'corr-1' } as never,
        ),
      ).rejects.toThrow(/Tenant is suspended/);
    });
    expect(internal.execute).not.toHaveBeenCalled();
  });
});
