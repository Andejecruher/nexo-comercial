import { describe, expect, it } from '@jest/globals';
import {
  classifyIp,
  isBlockedHostname,
} from '../../../services/external/address.policy';
import {
  DestinationPolicyError,
  resolveAndPinDestination,
  type DnsLookup,
} from '../../../services/external/destination.resolver';
import {
  ExternalEffectError,
  type ExternalEffectAuthorizationPort,
  type ExternalEffectBindingPort,
  type ExternalEffectBudgetPort,
  type ExternalEffectCredentialPort,
  type ExternalEffectExecuteResult,
  type ExternalEffectTransport,
  type ExternalTransportRequest,
  type OpenBindingRecord,
  type OpenDispatchCommand,
} from '../../../services/external/external-effect.contracts';
import {
  ExternalEffectGateway,
  type ExternalEffectGatewayDeps,
} from '../../../services/external/external-effect.gateway';
import {
  PRODUCTION_EXTERNAL_OPERATION_CATALOG,
  PRODUCTION_EXTERNAL_OPERATIONS,
  createExternalOperationCatalog,
  type ExternalOperationDefinition,
} from '../../../services/external/external-operation.catalog';
import {
  RequestPolicyError,
  assertControlledHeaders,
  buildControlledRequestBody,
} from '../../../services/external/external-transport.policy';
import {
  OutputPolicyError,
  parseUntrustedJson,
  stripAuthorityFields,
  validateProviderOutput,
} from '../../../services/external/external-output.guard';
import { CredentialResolutionError } from '../../../services/credentials/credential-errors';
import { ResourceBudgetError } from '../../../services/budgets/resource-budget.service';
import { ExternalTransportError } from '../../../services/external/controlled-https.transport';

const TENANT = '11111111-1111-4111-8111-111111111111';
const EFFECT_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_EFFECT_ID = '33333333-3333-4333-8333-333333333333';
const SENTINEL_SECRET = 'SYNTHETIC_SENTINEL_F3_SECRET_4b2c';

const DESTINATION = {
  method: 'POST' as const,
  url: 'https://api.provider.test/v1/effect',
  authScheme: 'bearer' as const,
  authHeaderName: null,
  maxRequestBytes: 512,
  maxResponseBytes: 1024,
  timeoutMs: 2000,
};

const OUTPUT_SCHEMA = {
  type: 'object' as const,
  properties: {
    accepted: { type: 'boolean' as const },
    echo: { type: 'string' as const, maxLength: 64 },
  },
  required: ['accepted'] as const,
};

function enabledDefinition(
  overrides: Partial<ExternalOperationDefinition> = {},
): ExternalOperationDefinition {
  return {
    providerId: 'openai',
    operation: 'test.effect',
    purpose: 'llm',
    credentialOperation: 'llm.generate',
    budgetOperation: 'ai.generate',
    budget: [
      { unit: 'input_tokens', quantity: 5 },
      { unit: 'output_tokens', quantity: 2 },
    ],
    idempotencyMode: 'provider_key',
    transportProfile: 'https_json',
    availability: 'enabled',
    requiresHumanApproval: false,
    destination: DESTINATION,
    outputSchema: OUTPUT_SCHEMA,
    ...overrides,
  };
}

function testCatalog(overrides: Partial<ExternalOperationDefinition> = {}) {
  return createExternalOperationCatalog('test', [enabledDefinition(overrides)]);
}

const publicLookup: DnsLookup = async () => [
  { address: '93.184.216.34', family: 4 },
];

class FakeAuthorization implements ExternalEffectAuthorizationPort {
  decisions: boolean[] = [true];
  calls = 0;
  async authorize() {
    const decision = this.decisions[Math.min(this.calls, this.decisions.length - 1)]!;
    this.calls += 1;
    return { authorized: decision, reason: decision ? undefined : 'denied_by_test' };
  }
}

class FakeCredentialPort implements ExternalEffectCredentialPort {
  mode: 'ok' | 'deny' | 'rotate_on_revalidate' = 'ok';
  resolveCalls: boolean[] = [];
  uses = 0;
  disposed = 0;

  async resolve(input: { bypassCache?: boolean }) {
    this.resolveCalls.push(input.bypassCache === true);
    if (this.mode === 'deny') {
      throw new CredentialResolutionError('no_active_credential', 'No active credential');
    }
    if (this.mode === 'rotate_on_revalidate' && input.bypassCache) {
      throw new CredentialResolutionError('version_not_active', 'Credential was revoked');
    }
    let disposed = false;
    return {
      metadata: {
        referenceId: 'cred-ref-1',
        version: 1,
        providerId: 'openai',
        purpose: 'llm',
        operation: 'llm.generate',
        owner: { scope: 'tenant' as const, tenantId: TENANT },
        correlationId: 'corr-1',
        expiresAt: new Date(Date.now() + 60_000),
      },
      use: async <T>(fn: (secret: string) => Promise<T>): Promise<T> => {
        if (disposed) throw new Error('lease disposed');
        this.uses += 1;
        return fn(SENTINEL_SECRET);
      },
      dispose: () => {
        disposed = true;
        this.disposed += 1;
      },
    };
  }
}

type MutableBindingRecord = {
  -readonly [K in keyof OpenBindingRecord]: OpenBindingRecord[K];
} & { snapshot?: Record<string, unknown> };

interface StoredReservation {
  reservationId: string;
  unit: string;
  logicalRequestId: string;
  attemptOrdinal: number;
  requestHash: string;
  status: 'reserved' | 'settled' | 'released' | 'uncertain';
}

class FakeBudget implements ExternalEffectBudgetPort {
  reservations = new Map<string, StoredReservation>();
  reserveCalls = 0;
  settleCalls: Array<{ reservationId: string; outcome: string; reason: string }> = [];
  deny = false;

  async reserve(input: {
    logicalRequestId: string;
    attemptOrdinal: number;
    requestHash: string;
    units: readonly { unit: string; quantity: number }[];
  }) {
    this.reserveCalls += 1;
    if (this.deny) {
      throw new ResourceBudgetError('insufficient_budget', 'Budget denied');
    }
    let replayed = true;
    const reservationIds: string[] = [];
    for (const unit of input.units) {
      const key = `${input.logicalRequestId}:${input.attemptOrdinal}:${unit.unit}`;
      const existing = this.reservations.get(key);
      if (existing) {
        if (existing.requestHash !== input.requestHash) {
          throw new ResourceBudgetError('incompatible_replay', 'Incompatible replay');
        }
        reservationIds.push(existing.reservationId);
        continue;
      }
      replayed = false;
      const reservationId = `res-${this.reservations.size + 1}`;
      this.reservations.set(key, {
        reservationId,
        unit: unit.unit,
        logicalRequestId: input.logicalRequestId,
        attemptOrdinal: input.attemptOrdinal,
        requestHash: input.requestHash,
        status: 'reserved',
      });
      reservationIds.push(reservationId);
    }
    return { reservationIds, replayed };
  }

  async settle(input: { reservationId: string; outcome: string; reason: string }) {
    this.settleCalls.push({
      reservationId: input.reservationId,
      outcome: input.outcome,
      reason: input.reason,
    });
    for (const reservation of this.reservations.values()) {
      if (reservation.reservationId === input.reservationId) {
        reservation.status = input.outcome as StoredReservation['status'];
      }
    }
    return { status: input.outcome, replayed: false };
  }
}

class FakeBindingRepository implements ExternalEffectBindingPort {
  rows = new Map<string, MutableBindingRecord>();
  commands: OpenDispatchCommand[] = [];
  forceStale = false;
  private sequence = 0;

  seed(record: Partial<OpenBindingRecord> & { idempotencyKey: string }) {
    const bindingId = record.bindingId ?? `binding-seed-${++this.sequence}`;
    const full: OpenBindingRecord = {
      bindingId,
      tenantId: TENANT,
      effectKind: 'outbox_event',
      effectId: EFFECT_ID,
      providerId: 'openai',
      operation: 'test.effect',
      credentialReferenceId: 'cred-ref-1',
      credentialVersion: 1,
      attemptToken: 'seed-token',
      attemptOrdinal: 1,
      idempotencyMode: 'provider_key',
      requestHash: 'a'.repeat(64),
      status: 'confirmed',
      resultHash: 'b'.repeat(64),
      errorCode: null,
      ...record,
    };
    this.rows.set(bindingId, full);
    return full;
  }

  async openDispatch(input: OpenDispatchCommand) {
    this.commands.push(input);
    const existing = [...this.rows.values()].find(
      (row) =>
        row.tenantId === input.tenantId &&
        row.providerId === input.providerId &&
        row.operation === input.operation &&
        row.idempotencyKey === input.idempotencyKey,
    );
    if (existing) return { kind: 'existing' as const, record: existing };
    const bindingId = `binding-${++this.sequence}`;
    const record: OpenBindingRecord = {
      bindingId,
      tenantId: input.tenantId,
      effectKind: input.effectKind,
      effectId: input.effectId,
      providerId: input.providerId,
      operation: input.operation,
      credentialReferenceId: input.credentialReferenceId,
      credentialVersion: input.credentialVersion,
      attemptToken: input.attemptToken,
      attemptOrdinal: input.attemptOrdinal,
      idempotencyMode: input.idempotencyMode,
      idempotencyKey: input.idempotencyKey,
      requestHash: input.requestHash,
      status: 'in_flight',
      resultHash: null,
      errorCode: null,
    };
    this.rows.set(bindingId, { ...record, snapshot: { ...input.intentSnapshot } });
    return { kind: 'dispatched' as const, bindingId };
  }

  async completeInFlight(input: {
    bindingId: string;
    attemptToken: string;
    status: 'confirmed' | 'failed' | 'uncertain';
    errorCode?: string;
    resultHash?: string;
  }) {
    if (this.forceStale) return { applied: false };
    const row = this.rows.get(input.bindingId);
    if (!row || row.status !== 'in_flight' || row.attemptToken !== input.attemptToken) {
      return { applied: false };
    }
    row.status = input.status;
    row.resultHash = input.resultHash ?? null;
    row.errorCode = input.errorCode ?? null;
    return { applied: true };
  }
}

class FakeTransport implements ExternalEffectTransport {
  requests: ExternalTransportRequest[] = [];
  response: { status: number; contentType?: string; body: string; bytes?: number } = {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ accepted: true, echo: 'ok' }),
  };
  error: unknown;
  onSend?: (request: ExternalTransportRequest) => void;

  async send(request: ExternalTransportRequest) {
    this.requests.push(request);
    this.onSend?.(request);
    if (this.error instanceof Error) throw this.error;
    if (this.error) throw new Error('synthetic transport failure');
    return {
      status: this.response.status,
      contentType: this.response.contentType ?? 'application/json',
      body: this.response.body,
      bytes: this.response.bytes ?? Buffer.byteLength(this.response.body, 'utf8'),
    };
  }
}

function setup(
  options: {
    catalog?: ReturnType<typeof createExternalOperationCatalog>;
    dnsLookup?: DnsLookup;
    enabled?: boolean;
  } = {},
) {
  const authorization = new FakeAuthorization();
  const credentials = new FakeCredentialPort();
  const budgets = new FakeBudget();
  const repository = new FakeBindingRepository();
  const transport = new FakeTransport();
  const lookupCalls: string[] = [];
  const dnsLookup =
    options.dnsLookup ??
    (async (hostname: string) => {
      lookupCalls.push(hostname);
      return publicLookup(hostname);
    });
  const deps: ExternalEffectGatewayDeps = {
    repository,
    catalog: options.catalog ?? testCatalog(),
    credentials,
    budgets,
    authorization,
    transport,
    dnsLookup,
    externalEffectsEnabled: () => options.enabled ?? true,
    now: () => new Date('2026-01-01T00:00:00Z'),
    newAttemptToken: () => '44444444-4444-4444-8444-444444444444',
  };
  const gateway = new ExternalEffectGateway(deps);
  return { gateway, authorization, credentials, budgets, repository, transport, lookupCalls };
}

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: TENANT,
    principal: { kind: 'user' as const, id: 'user-1' },
    credentialOwner: { scope: 'tenant' as const, tenantId: TENANT },
    effect: { kind: 'outbox_event' as const, id: EFFECT_ID },
    operation: 'test.effect',
    payload: { prompt: 'hello' },
    attemptOrdinal: 1,
    correlationId: 'corr-1',
    explicitIdempotencyKey: 'idem-key-0001',
    ...overrides,
  } as Parameters<ExternalEffectGateway['execute']>[0];
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<ExternalEffectError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ExternalEffectError);
    expect((error as ExternalEffectError).code).toBe(code);
    return error as ExternalEffectError;
  }
  throw new Error(`Expected rejection with ${code}`);
}

describe('address policy', () => {
  it.each([
    ['127.0.0.1', 'private'],
    ['10.1.2.3', 'private'],
    ['172.16.5.4', 'private'],
    ['192.168.0.1', 'private'],
    ['169.254.169.254', 'private'],
    ['100.64.0.1', 'private'],
    ['0.0.0.0', 'private'],
    ['224.0.0.1', 'private'],
    ['255.255.255.255', 'private'],
    ['::1', 'private'],
    ['::', 'private'],
    ['fe80::1', 'private'],
    ['fd00::1', 'private'],
    ['::ffff:127.0.0.1', 'private'],
    ['::ffff:7f00:1', 'private'],
    ['64:ff9b::7f00:1', 'private'],
    ['93.184.216.34', 'public'],
    ['8.8.8.8', 'public'],
    ['2606:2800:220:1:248:1893:25c8:1946', 'public'],
    ['not-an-ip', 'invalid'],
    ['999.1.1.1', 'invalid'],
  ])('classifies %s as %s', (address, expected) => {
    expect(classifyIp(address)).toBe(expected);
  });

  it('blocks internal hostnames and suffixes', () => {
    expect(isBlockedHostname('localhost')).toBe(true);
    expect(isBlockedHostname('metadata.google.internal')).toBe(true);
    expect(isBlockedHostname('printer.local')).toBe(true);
    expect(isBlockedHostname('api.example.test')).toBe(false);
  });
});

describe('connect-time destination resolver', () => {
  it('pins the resolved public address and returns every validated address', async () => {
    const calls: string[] = [];
    const pinned = await resolveAndPinDestination('https://api.provider.test/v1/effect', async (host) => {
      calls.push(host);
      return [
        { address: '93.184.216.34', family: 4 },
        { address: '93.184.216.35', family: 4 },
      ];
    });
    expect(calls).toEqual(['api.provider.test']);
    expect(pinned.pinnedAddress).toBe('93.184.216.34');
    expect(pinned.addresses).toEqual(['93.184.216.34', '93.184.216.35']);
  });

  it('refuses a destination when ANY resolved address is private', async () => {
    await expect(
      resolveAndPinDestination('https://api.provider.test/x', async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ]),
    ).rejects.toMatchObject({ code: 'blocked_address' });
  });

  it.each([
    ['http://api.provider.test/x', 'https_required'],
    ['https://user:pass@api.provider.test/x', 'credentials_in_url'],
    ['https://api.provider.test:8443/x', 'port_not_allowed'],
    ['https://localhost/x', 'blocked_hostname'],
    ['https://api.internal/x', 'blocked_hostname'],
    ['https://127.0.0.1/x', 'blocked_address'],
    ['https://[::1]/x', 'blocked_address'],
    ['https://169.254.169.254/latest/meta-data', 'blocked_address'],
  ])('refuses %s with %s', async (url, code) => {
    await expect(
      resolveAndPinDestination(url, async () => [{ address: '93.184.216.34', family: 4 }]),
    ).rejects.toMatchObject({ code });
  });

  it('refuses a hostname that resolves to no address', async () => {
    await expect(
      resolveAndPinDestination('https://api.provider.test/x', async () => []),
    ).rejects.toBeInstanceOf(DestinationPolicyError);
  });
});

describe('request and header policy', () => {
  it.each([
    'url',
    'endpoint',
    'headers',
    'authorization',
    'providerId',
    'operation',
    'tenant_id',
    'idempotencyKey',
    'callbackUrl',
  ])('rejects authority field %s', (key) => {
    expect(() => buildControlledRequestBody({ nested: { [key]: 'x' } }, DESTINATION)).toThrow(
      RequestPolicyError,
    );
  });

  it('rejects oversized and too-deep payloads', () => {
    expect(() =>
      buildControlledRequestBody({ blob: 'x'.repeat(600) }, DESTINATION),
    ).toThrow(/exceeds/);
    expect(() =>
      buildControlledRequestBody({ a: { b: { c: { d: { e: 1 } } } } }, DESTINATION),
    ).not.toThrow();
    let deep: Record<string, unknown> = { end: true };
    for (let i = 0; i < 12; i += 1) deep = { level: deep };
    expect(() => buildControlledRequestBody(deep, DESTINATION)).toThrow(/depth/);
  });

  it('allows only closed headers and refuses injection', () => {
    expect(() =>
      assertControlledHeaders({ 'content-type': 'application/json', accept: 'application/json' }),
    ).not.toThrow();
    expect(() => assertControlledHeaders({ 'x-tenant': 'other' })).toThrow(/not allowed/);
    expect(() =>
      assertControlledHeaders({ authorization: 'Bearer ok\r\nX-Injected: 1' }),
    ).toThrow(/forbidden/);
  });
});

describe('untrusted output guard', () => {
  it('strips authority fields recursively and validates the closed schema', () => {
    const { value, strippedAuthorityFields } = validateProviderOutput(
      {
        accepted: true,
        echo: 'hello',
        tenantId: 'attacker-tenant',
        operation: 'other.op',
        reservationId: 'res-1',
      },
      OUTPUT_SCHEMA,
    );
    expect(strippedAuthorityFields).toBe(true);
    expect(value).toEqual({ accepted: true, echo: 'hello' });
  });

  it('rejects unknown keys and wrong types without stripping them silently', () => {
    expect(() =>
      validateProviderOutput({ accepted: true, extra: 1 }, OUTPUT_SCHEMA),
    ).toThrow(OutputPolicyError);
    expect(() => validateProviderOutput({ accepted: 'yes' }, OUTPUT_SCHEMA)).toThrow(
      OutputPolicyError,
    );
    expect(() => parseUntrustedJson('[1,2]')).toThrow(OutputPolicyError);
    expect(() => parseUntrustedJson('not json')).toThrow(OutputPolicyError);
  });

  it('removes authority fields before validation so no injected field survives', () => {
    const stripped = stripAuthorityFields({
      data: { reservationId: 'res-1', secret: 'x', payload: 'kept' },
      role: 'admin',
    });
    expect(stripped.stripped).toBe(true);
    expect(stripped.value).toEqual({ data: { payload: 'kept' } });
  });
});

describe('production catalogue', () => {
  it('keeps every production operation blocked with no destination or output schema', () => {
    // Phase 2.8F.5.4.1 adds one BLOCKED OpenAI Responses extraction operation.
    expect(PRODUCTION_EXTERNAL_OPERATIONS.length).toBe(12);
    for (const definition of PRODUCTION_EXTERNAL_OPERATION_CATALOG.list()) {
      expect(definition.availability).toBe('blocked');
      expect(definition.destination).toBeNull();
      expect(definition.outputSchema).toBeNull();
      expect(definition.requiresHumanApproval).toBe(true);
      expect(definition.idempotencyMode).not.toBe('internal_only');
    }
  });

  it('refuses an enabled definition without destination or an approval policy', () => {
    expect(() =>
      createExternalOperationCatalog('test', [
        enabledDefinition({ destination: null }),
      ]),
    ).toThrow(/destination/);
    // Phase 2.8F.4 implements approval for test catalogues, so an enabled test
    // definition may require it; production coverage is asserted separately.
    expect(() =>
      createExternalOperationCatalog('production', [
        enabledDefinition({ requiresHumanApproval: true, operation: 'uncovered.effect' }),
      ]),
    ).toThrow(/approval policy/);
    expect(() =>
      createExternalOperationCatalog('test', [
        enabledDefinition({ idempotencyMode: 'internal_only' }),
      ]),
    ).toThrow(/idempotency/);
  });
});

describe('external effect gateway', () => {
  it('denies by default when the global gate is off', async () => {
    const ctx = setup({ enabled: false });
    await expectCode(ctx.gateway.execute(baseInput()), 'gate_disabled');
    expect(ctx.budgets.reserveCalls).toBe(0);
    expect(ctx.transport.requests.length).toBe(0);
  });

  it('denies production operations as blocked even when the gate is on', async () => {
    const ctx = setup({ catalog: PRODUCTION_EXTERNAL_OPERATION_CATALOG });
    await expectCode(
      ctx.gateway.execute(baseInput({ operation: 'quotation.request' })),
      'operation_blocked',
    );
    await expectCode(
      ctx.gateway.execute(baseInput({ operation: 'not.in.catalogue' })),
      'operation_unknown',
    );
    expect(ctx.transport.requests.length).toBe(0);
  });

  it('validates tenant, effect, principal, correlation and owner', async () => {
    const ctx = setup();
    await expectCode(
      ctx.gateway.execute(baseInput({ credentialOwner: { scope: 'tenant', tenantId: OTHER_EFFECT_ID } })),
      'invalid_request',
    );
    await expectCode(ctx.gateway.execute(baseInput({ correlationId: 'bad id' })), 'invalid_request');
    await expectCode(ctx.gateway.execute(baseInput({ attemptOrdinal: 0 })), 'invalid_request');
  });

  it('denies before resolving budget when authorization fails', async () => {
    const ctx = setup();
    ctx.authorization.decisions = [false];
    await expectCode(ctx.gateway.execute(baseInput()), 'unauthorized');
    expect(ctx.credentials.resolveCalls.length).toBe(0);
    expect(ctx.budgets.reserveCalls).toBe(0);
    expect(ctx.transport.requests.length).toBe(0);
  });

  it('rejects hostile payload fields before any credential, budget or DNS use', async () => {
    const ctx = setup();
    for (const payload of [
      { url: 'https://evil.test' },
      { headers: { authorization: 'Bearer x' } },
      { nested: { providerId: 'other' } },
    ]) {
      await expectCode(ctx.gateway.execute(baseInput({ payload })), 'request_rejected');
    }
    expect(ctx.credentials.resolveCalls.length).toBe(0);
    expect(ctx.budgets.reserveCalls).toBe(0);
    expect(ctx.lookupCalls.length).toBe(0);
    expect(ctx.transport.requests.length).toBe(0);
  });

  it.each(['127.0.0.1', '169.254.169.254', '::1', '::ffff:127.0.0.1'])(
    'refuses a hostname that resolves to %s before spending budget',
    async (address) => {
      const ctx = setup({
        dnsLookup: async () => [{ address, family: address.includes(':') ? 6 : 4 }],
      });
      await expectCode(ctx.gateway.execute(baseInput()), 'destination_blocked');
      expect(ctx.budgets.reserveCalls).toBe(0);
      expect(ctx.transport.requests.length).toBe(0);
    },
  );

  it('resolves DNS once and pins the validated address (no rebinding re-lookup)', async () => {
    let lookups = 0;
    const ctx = setup({
      dnsLookup: async () => {
        lookups += 1;
        // A hostile resolver would return a private address on the second call.
        return lookups === 1
          ? [{ address: '93.184.216.34', family: 4 }]
          : [{ address: '127.0.0.1', family: 4 }];
      },
    });
    const result = await ctx.gateway.execute(baseInput());
    expect(result.status).toBe('confirmed');
    expect(lookups).toBe(1);
    expect(ctx.transport.requests[0]!.pinnedAddress).toBe('93.184.216.34');
  });

  it('fails closed when a credential cannot be resolved', async () => {
    const ctx = setup();
    ctx.credentials.mode = 'deny';
    await expectCode(ctx.gateway.execute(baseInput()), 'credential_unavailable');
    expect(ctx.budgets.reserveCalls).toBe(0);
    expect(ctx.transport.requests.length).toBe(0);
  });

  it('denies before dispatch when the budget refuses the hold', async () => {
    const ctx = setup();
    ctx.budgets.deny = true;
    await expectCode(ctx.gateway.execute(baseInput()), 'budget_denied');
    expect(ctx.repository.commands.length).toBe(0);
    expect(ctx.transport.requests.length).toBe(0);
  });

  it('commits the budget hold and durable binding before the provider call, then validates and settles', async () => {
    const ctx = setup();
    const timeline: string[] = [];
    const originalOpen = ctx.repository.openDispatch.bind(ctx.repository);
    ctx.repository.openDispatch = async (input) => {
      timeline.push('open');
      return originalOpen(input);
    };
    let reservationStatusAtSend: string | undefined;
    let bindingStatusAtSend: string | undefined;
    ctx.transport.onSend = () => {
      timeline.push('send');
      reservationStatusAtSend = [...ctx.budgets.reservations.values()][0]!.status;
      bindingStatusAtSend = [...ctx.repository.rows.values()][0]!.status;
    };
    ctx.transport.response = {
      status: 200,
      body: JSON.stringify({
        accepted: true,
        echo: 'ok',
        tenantId: 'attacker',
        permissions: ['*'],
      }),
    };
    const result = await ctx.gateway.execute(baseInput({ payload: { b: 2, a: 1 } }));
    expect(timeline).toEqual(['open', 'send']);
    expect(reservationStatusAtSend).toBe('reserved');
    expect(bindingStatusAtSend).toBe('in_flight');
    expect(result).toEqual({
      status: 'confirmed',
      bindingId: 'binding-1',
      replayed: false,
      output: { accepted: true, echo: 'ok' },
      strippedAuthorityFields: true,
    });
    expect(ctx.budgets.settleCalls).toEqual([
      { reservationId: 'res-1', outcome: 'settled', reason: 'effect_confirmed' },
      { reservationId: 'res-2', outcome: 'settled', reason: 'effect_confirmed' },
    ]);
    const request = ctx.transport.requests[0]!;
    expect(request.headers.authorization).toBe(`Bearer ${SENTINEL_SECRET}`);
    expect(request.headers['x-tenant']).toBeUndefined();
    // The secret never escapes into results, snapshots or evidence.
    expect(JSON.stringify(result)).not.toContain(SENTINEL_SECRET);
    expect(JSON.stringify(ctx.repository.commands)).not.toContain(SENTINEL_SECRET);
    expect(JSON.stringify(ctx.repository.rows.get('binding-1'))).not.toContain(SENTINEL_SECRET);
  });

  it('revalidates the exact credential version before use and stops on revocation', async () => {
    const ctx = setup();
    ctx.credentials.mode = 'rotate_on_revalidate';
    const result = await ctx.gateway.execute(baseInput());
    expect(result).toMatchObject({ status: 'failed', errorCode: 'credential_revoked' });
    expect(ctx.credentials.resolveCalls).toEqual([false, true]);
    expect(ctx.transport.requests.length).toBe(0);
    expect(ctx.budgets.settleCalls.every((call) => call.outcome === 'released')).toBe(true);
  });

  it('revalidates authorization before the provider call', async () => {
    const ctx = setup();
    ctx.authorization.decisions = [true, false];
    const result = await ctx.gateway.execute(baseInput());
    expect(result).toMatchObject({ status: 'failed', errorCode: 'authorization_revoked' });
    expect(ctx.transport.requests.length).toBe(0);
    expect(ctx.budgets.settleCalls.every((call) => call.outcome === 'released')).toBe(true);
  });

  it.each([500, 502, 408, 429])(
    'contains HTTP %s as uncertain and keeps the budget hold',
    async (status) => {
      const ctx = setup();
      ctx.transport.response = { status, body: 'error', contentType: 'text/plain' };
      const result = await ctx.gateway.execute(baseInput());
      expect(result).toEqual({
        status: 'uncertain',
        bindingId: 'binding-1',
        replayed: false,
        errorCode: `http_${status}`,
      });
      expect(ctx.budgets.settleCalls.every((call) => call.outcome === 'uncertain')).toBe(true);
      expect([...ctx.repository.rows.values()][0]!.status).toBe('uncertain');
    },
  );

  it.each([
    ['timeout', new ExternalTransportError('timeout', 'timed out')],
    ['redirect', new ExternalTransportError('redirect_refused', 'redirect')],
    ['compressed', new ExternalTransportError('compressed_response_refused', 'gzip')],
    ['network', new ExternalTransportError('network_error', 'reset')],
  ])('contains transport %s as uncertain', async (_label, failure) => {
    const ctx = setup();
    ctx.transport.error = failure;
    const result = await ctx.gateway.execute(baseInput());
    expect(result.status).toBe('uncertain');
    expect(ctx.budgets.settleCalls.every((call) => call.outcome === 'uncertain')).toBe(true);
  });

  it('treats a definitive 4xx as failed and releases the hold', async () => {
    const ctx = setup();
    ctx.transport.response = { status: 400, body: '{}', contentType: 'application/json' };
    const result = await ctx.gateway.execute(baseInput());
    expect(result).toEqual({
      status: 'failed',
      bindingId: 'binding-1',
      replayed: false,
      errorCode: 'http_400',
    });
    expect(ctx.budgets.settleCalls.every((call) => call.outcome === 'released')).toBe(true);
  });

  it.each([
    ['invalid JSON', 'not-json'],
    ['schema violation', JSON.stringify({ accepted: true, extra: 'x' })],
    ['non-object JSON', JSON.stringify([1, 2])],
  ])('contains a 2xx with %s as uncertain', async (_label, body) => {
    const ctx = setup();
    ctx.transport.response = { status: 200, body };
    const result = await ctx.gateway.execute(baseInput());
    expect(result.status).toBe('uncertain');
    expect(ctx.budgets.settleCalls.every((call) => call.outcome === 'uncertain')).toBe(true);
  });

  it('replays a confirmed idempotency identity without a second call, hold or settlement', async () => {
    const first = setup();
    const confirmed = await first.gateway.execute(baseInput());
    expect(confirmed.status).toBe('confirmed');
    const callsAfterFirst = first.transport.requests.length;
    const reopen = new ExternalEffectGateway({
      repository: first.repository,
      catalog: testCatalog(),
      credentials: first.credentials,
      budgets: first.budgets,
      authorization: first.authorization,
      transport: first.transport,
      dnsLookup: publicLookup,
      externalEffectsEnabled: () => true,
      newAttemptToken: () => '55555555-5555-4555-8555-555555555555',
    });
    const replay = await reopen.execute(baseInput());
    expect(replay).toMatchObject({ status: 'confirmed', replayed: true });
    expect(first.transport.requests.length).toBe(callsAfterFirst);
    // The idempotent reserve replay added no hold and no second settlement.
    expect([...first.budgets.reservations.values()].length).toBe(2);
    expect(first.budgets.settleCalls.length).toBe(2);
  });

  it('replays an uncertain identity as uncertain and never retries or releases', async () => {
    const ctx = setup();
    ctx.transport.error = new ExternalTransportError('timeout', 'timed out');
    const first = await ctx.gateway.execute(baseInput());
    expect(first.status).toBe('uncertain');
    const sendsBefore = ctx.transport.requests.length;
    const settlesBefore = ctx.budgets.settleCalls.length;
    const replay = await ctx.gateway.execute(baseInput());
    expect(replay).toEqual({
      status: 'uncertain',
      bindingId: 'binding-1',
      replayed: true,
      errorCode: 'timeout',
    });
    expect(ctx.transport.requests.length).toBe(sendsBefore);
    expect(ctx.budgets.settleCalls.length).toBe(settlesBefore);
  });

  it('refuses to start a second dispatch while an attempt is in flight', async () => {
    const live = setup();
    const first = await live.gateway.execute(baseInput());
    expect(first.status).toBe('confirmed');
    // Force the durable row back to in_flight to emulate a concurrent dispatch
    // that committed intent but has not settled yet.
    const row = [...live.repository.rows.values()][0]!;
    row.status = 'in_flight';
    await expectCode(live.gateway.execute(baseInput()), 'in_flight_conflict');
    expect(live.transport.requests.length).toBe(1);
  });

  it('throws fencing_rejected and never settles when the attempt token is stale', async () => {
    const ctx = setup();
    ctx.repository.forceStale = true;
    await expectCode(ctx.gateway.execute(baseInput()), 'fencing_rejected');
    expect(ctx.budgets.settleCalls.length).toBe(0);
  });

  it('requires a bounded idempotency key for provider_key and derives natural keys', async () => {
    const ctx = setup();
    await expectCode(
      ctx.gateway.execute(baseInput({ explicitIdempotencyKey: undefined })),
      'invalid_request',
    );
    const natural = setup({
      catalog: testCatalog({ idempotencyMode: 'provider_natural' }),
    });
    await natural.gateway.execute(baseInput({ explicitIdempotencyKey: undefined }));
    expect(natural.repository.commands[0]!.idempotencyKey).toMatch(/^[0-9a-f]{64}$/);
    const none = setup({
      catalog: testCatalog({ idempotencyMode: 'none' }),
    });
    await none.gateway.execute(baseInput({ explicitIdempotencyKey: undefined }));
    expect(none.repository.commands[0]!.idempotencyKey).toBe(
      'attempt:44444444-4444-4444-8444-444444444444',
    );
  });

  it('maps a different request hash for an existing idempotency key to incompatible_replay', async () => {
    const ctx = setup();
    await ctx.gateway.execute(baseInput());
    const records = await expectCode(
      ctx.gateway.execute(baseInput({ payload: { prompt: 'different' } })),
      'incompatible_replay',
    );
    expect(records.details).toBeDefined();
    expect(ctx.transport.requests.length).toBe(1);
  });

  it('reports a failed replay without a second provider call', async () => {
    const ctx = setup();
    ctx.transport.response = { status: 400, body: '{}', contentType: 'application/json' };
    const first = await ctx.gateway.execute(baseInput());
    expect(first.status).toBe('failed');
    const replay = await ctx.gateway.execute(baseInput());
    expect(replay).toMatchObject({ status: 'failed', replayed: true });
    expect(ctx.transport.requests.length).toBe(1);
  });
});

// Keep the type import used for consumers that read the result union.
export type _ResultShape = ExternalEffectExecuteResult;
