import { describe, expect, it } from '@jest/globals';
import { ExternalEffectGateway } from '../../../services/external/external-effect.gateway';
import {
  ExternalEffectError,
  type ExternalEffectAuthorizationPort,
  type ExternalEffectBindingPort,
  type ExternalEffectBudgetPort,
  type ExternalEffectCredentialPort,
  type ExternalEffectTransport,
  type ExternalEffectUsageMeter,
  type ExternalTransportRequest,
  type ExternalTransportResponse,
  type OpenDispatchCommand,
} from '../../../services/external/external-effect.contracts';
import {
  createExternalOperationCatalog,
  type ExternalOperationDefinition,
} from '../../../services/external/external-operation.catalog';
import type { DnsLookup } from '../../../services/external/destination.resolver';
import {
  createOpenAiResponsesProjector,
  createOpenAiResponsesUsageMeter,
} from '../../../services/extraction/openai-structured-extraction.provider';
import {
  OPENAI_RESPONSES_OPERATION,
} from '../../../services/extraction/openai-responses.contract';

/**
 * Phase 2.8F.5.4.1 - measured usage settlement at the gateway.
 * Fakes only: no network, database or secret.
 */

const DESTINATION = {
  method: 'POST' as const,
  url: 'https://api.provider.test/v1/responses',
  authScheme: 'bearer' as const,
  authHeaderName: null,
  maxRequestBytes: 64 * 1024,
  maxResponseBytes: 64 * 1024,
  timeoutMs: 2_000,
};

const OUTPUT_SCHEMA = {
  type: 'object' as const,
  properties: {
    status: { type: 'string' as const, maxLength: 32 },
    id: { type: 'string' as const, maxLength: 128 },
    model: { type: 'string' as const, maxLength: 64 },
    output_text: { type: 'string' as const, maxLength: 10_000 },
    usage: {
      type: 'object' as const,
      properties: {
        input_tokens: { type: 'number' as const },
        output_tokens: { type: 'number' as const },
        total_tokens: { type: 'number' as const },
        cached_tokens: { type: 'number' as const },
        reasoning_tokens: { type: 'number' as const },
      },
    },
  },
  required: ['status'] as const,
};

function definition(): ExternalOperationDefinition {
  return {
    providerId: 'openai',
    operation: OPENAI_RESPONSES_OPERATION,
    purpose: 'llm',
    credentialOperation: 'llm.openai.structured_extract',
    budgetOperation: 'extraction.structured',
    budget: [
      { unit: 'input_tokens', quantity: 5 },
      { unit: 'output_tokens', quantity: 2 },
      { unit: 'requests', quantity: 1 },
    ],
    idempotencyMode: 'none',
    transportProfile: 'https_json',
    availability: 'enabled',
    requiresHumanApproval: false,
    destination: DESTINATION,
    outputSchema: OUTPUT_SCHEMA,
  };
}

const CATALOG = createExternalOperationCatalog('test', [definition()]);
const PUBLIC_LOOKUP: DnsLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const CORRELATION = 'corr-1';
const TENANT = '11111111-1111-4111-8111-111111111111';
const JOB = '22222222-2222-4222-8222-222222222222';
const PRINCIPAL = { kind: 'user' as const, id: 'user-1' };
const OWNER = { scope: 'tenant' as const, tenantId: TENANT };

class Allow implements ExternalEffectAuthorizationPort {
  async authorize() {
    return { authorized: true };
  }
}

class FakeTransport implements ExternalEffectTransport {
  calls: ExternalTransportRequest[] = [];
  response: ExternalTransportResponse = {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      id: 'resp_1',
      model: 'gpt-5.4-mini-2026-03-17',
      status: 'completed',
      output: [
        { type: 'message', content: [{ type: 'output_text', text: '{"a":1}' }] },
      ],
      usage: {
        input_tokens: 5,
        output_tokens: 2,
        total_tokens: 7,
        input_tokens_details: { cached_tokens: 2 },
        output_tokens_details: { reasoning_tokens: 1 },
      },
    }),
    bytes: 0,
  };
  error: unknown;

  async send(request: ExternalTransportRequest): Promise<ExternalTransportResponse> {
    this.calls.push(request);
    if (this.error instanceof Error) throw this.error;
    if (this.error !== undefined) throw new Error('synthetic transport failure');
    return { ...this.response, bytes: Buffer.byteLength(this.response.body, 'utf8') };
  }
}

class FakeCredentials implements ExternalEffectCredentialPort {
  async resolve() {
    return {
      metadata: {
        referenceId: '33333333-3333-4333-8333-333333333333',
        version: 1,
        providerId: 'openai',
        purpose: 'llm',
        operation: 'llm.openai.structured_extract',
        owner: OWNER,
        correlationId: CORRELATION,
        expiresAt: new Date('2027-01-01T00:00:00.000Z'),
      },
      use: async <T>(fn: (secret: string) => Promise<T>) => fn('SYNTHETIC'),
      dispose: () => undefined,
    };
  }
}

class FakeBudgets implements ExternalEffectBudgetPort {
  reserveInputs: unknown[] = [];
  settled: Array<Record<string, unknown>> = [];
  batches: Array<Record<string, unknown>> = [];
  batch = true;

  async reserve(input: Parameters<ExternalEffectBudgetPort['reserve']>[0]) {
    this.reserveInputs.push(input);
    return {
      reservationIds: input.units.map((_unit, index) => `res-${index + 1}`),
      replayed: false,
    };
  }

  async settle(input: Parameters<ExternalEffectBudgetPort['settle']>[0]) {
    this.settled.push(input as unknown as Record<string, unknown>);
    return { status: input.outcome, replayed: false };
  }

  async settleBatch(input: Parameters<NonNullable<ExternalEffectBudgetPort['settleBatch']>>[0]) {
    this.batches.push(input as unknown as Record<string, unknown>);
    return { replayed: false };
  }
}

class FakeRepository implements ExternalEffectBindingPort {
  completed: Array<Record<string, unknown>> = [];
  async openDispatch(_input: OpenDispatchCommand) {
    return { kind: 'dispatched' as const, bindingId: '44444444-4444-4444-8444-444444444444' };
  }
  async completeInFlight(input: Parameters<ExternalEffectBindingPort['completeInFlight']>[0]) {
    this.completed.push(input as unknown as Record<string, unknown>);
    return { applied: true };
  }
}

function setup(options: { meter?: ExternalEffectUsageMeter; projector?: ReturnType<typeof createOpenAiResponsesProjector> } = {}) {
  const transport = new FakeTransport();
  const budgets = new FakeBudgets();
  const repository = new FakeRepository();
  const gateway = new ExternalEffectGateway({
    repository,
    catalog: CATALOG,
    credentials: new FakeCredentials(),
    budgets,
    authorization: new Allow(),
    transport,
    dnsLookup: PUBLIC_LOOKUP,
    externalEffectsEnabled: () => true,
    now: () => new Date('2026-12-15T12:00:00.000Z'),
    newAttemptToken: () => '55555555-5555-4555-8555-555555555555',
    ...(options.meter ? { usageMeter: options.meter } : {}),
    // A minimal closed projection for tests that do not exercise the envelope.
    responseProjector:
      options.projector ??
      ((_definition, raw) => ({
        status: typeof raw.status === 'string' ? raw.status : 'completed',
      })),
  });
  return { gateway, transport, budgets, repository };
}

function execute(gateway: ExternalEffectGateway, overrides: Record<string, unknown> = {}) {
  return gateway.execute({
    tenantId: TENANT,
    principal: PRINCIPAL,
    credentialOwner: OWNER,
    effect: { kind: 'structured_extraction_job', id: JOB },
    operation: OPENAI_RESPONSES_OPERATION,
    payload: { input: 'synthetic document text' },
    attemptOrdinal: 1,
    correlationId: CORRELATION,
    ...overrides,
  });
}

describe('ExternalEffectGateway measured usage', () => {
  it('settles reported dimensions below the hold without inventing the rest', async () => {
    const { gateway, budgets } = setup({
      meter: () => ({ inputTokens: 3, outputTokens: 1, requests: 1 }),
    });
    const result = await execute(gateway);
    expect(result.status).toBe('confirmed');
    expect(budgets.batches).toHaveLength(1);
    const entries = (budgets.batches[0] as { entries: Array<Record<string, unknown>> }).entries;
    expect(entries).toEqual([
      expect.objectContaining({ outcome: 'settled', confirmedQuantity: 3 }),
      expect.objectContaining({ outcome: 'settled', confirmedQuantity: 1 }),
      expect.objectContaining({ outcome: 'settled', confirmedQuantity: 1 }),
    ]);
  });

  it('records overage instead of truncating a measured quantity above the hold', async () => {
    const { gateway, budgets } = setup({
      meter: () => ({ inputTokens: 9, outputTokens: 2, requests: 1 }),
    });
    await execute(gateway);
    const entries = (budgets.batches[0] as { entries: Array<Record<string, unknown>> }).entries;
    expect(entries[0]).toMatchObject({ outcome: 'settled', confirmedQuantity: 9 });
  });

  it('keeps every dimension uncertain when usage metadata is missing', async () => {
    const { gateway, budgets } = setup({ meter: () => 'unknown' });
    await execute(gateway);
    const entries = (budgets.batches[0] as { entries: Array<Record<string, unknown>> }).entries;
    expect(entries.every((entry) => entry.outcome === 'uncertain')).toBe(true);
  });

  it('keeps missing dimensions uncertain while settling the reported ones', async () => {
    const { gateway, budgets } = setup({ meter: () => ({ inputTokens: 3 }) });
    await execute(gateway);
    const entries = (budgets.batches[0] as { entries: Array<Record<string, unknown>> }).entries;
    expect(entries.map((entry) => entry.outcome)).toEqual(['settled', 'uncertain', 'uncertain']);
  });

  it('accounts measured usage even when the provider output is rejected', async () => {
    const { gateway, budgets, repository } = setup({
      meter: () => ({ inputTokens: 4, outputTokens: 2, requests: 1 }),
      projector: () => ({ status: 'completed', unexpected: true }),
    });
    const result = await execute(gateway);
    expect(result.status).toBe('uncertain');
    expect(repository.completed[0]).toMatchObject({ status: 'uncertain' });
    const entries = (budgets.batches[0] as { entries: Array<Record<string, unknown>> }).entries;
    expect(entries[0]).toMatchObject({ outcome: 'settled', confirmedQuantity: 4 });
  });

  it('uses the real meter: breakdowns are not double counted', async () => {
    const { gateway, budgets } = setup({ meter: createOpenAiResponsesUsageMeter() });
    await execute(gateway);
    const entries = (budgets.batches[0] as { entries: Array<Record<string, unknown>> }).entries;
    expect(entries[0]).toMatchObject({ confirmedQuantity: 5 });
    expect(entries[1]).toMatchObject({ confirmedQuantity: 2 });
  });

  it('uses the real projector and keeps the closed envelope', async () => {
    const { gateway } = setup({
      meter: createOpenAiResponsesUsageMeter(),
      projector: createOpenAiResponsesProjector(),
    });
    const result = await execute(gateway);
    expect(result.status).toBe('confirmed');
    if (result.status === 'confirmed') {
      expect(result.output).toMatchObject({ status: 'completed' });
      expect(result.usage).toMatchObject({ inputTokens: 5, outputTokens: 2, requests: 1 });
    }
  });

  it('does not dispatch when the signal is already aborted', async () => {
    const { gateway, transport } = setup({ meter: () => 'unknown' });
    const controller = new AbortController();
    controller.abort();
    await expect(execute(gateway, { signal: controller.signal })).rejects.toMatchObject({
      code: 'cancelled',
    });
    expect(transport.calls).toHaveLength(0);
  });

  it('makes exactly one transport call and never retries', async () => {
    const { gateway, transport } = setup({
      meter: () => ({ inputTokens: 5, outputTokens: 2, requests: 1 }),
    });
    await execute(gateway);
    expect(transport.calls).toHaveLength(1);
  });

  it('keeps a lost response uncertain and never releases the hold', async () => {
    const { gateway, transport, budgets } = setup({ meter: () => 'unknown' });
    transport.error = new Error('socket closed');
    const result = await execute(gateway);
    expect(result.status).toBe('uncertain');
    const entries = (budgets.batches[0] as { entries: Array<Record<string, unknown>> }).entries;
    expect(entries.every((entry) => entry.outcome === 'uncertain')).toBe(true);
  });

  it('falls back to sequential settlement without settleBatch, without claiming atomicity', async () => {
    const { gateway, budgets } = setup({
      meter: () => ({ inputTokens: 5, outputTokens: 2, requests: 1 }),
    });
    budgets.batch = false;
    // Simulate a legacy port that has no settleBatch.
    (budgets as { settleBatch?: unknown }).settleBatch = undefined;
    await execute(gateway);
    expect(budgets.settled).toHaveLength(3);
    expect(budgets.batches).toHaveLength(0);
  });

  it('does not invoke the provider when the receipt hook fails', async () => {
    const { gateway, transport, repository } = setup({ meter: () => 'unknown' });
    const result = await execute(gateway, {
      onDispatched: async () => {
        throw new Error('receipt unavailable');
      },
    });
    expect(result.status).toBe('failed');
    expect(transport.calls).toHaveLength(0);
    expect(repository.completed[0]).toMatchObject({ status: 'failed' });
  });
});
