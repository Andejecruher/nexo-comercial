import { describe, expect, it } from '@jest/globals';
import {
  PRODUCTION_EXTERNAL_OPERATION_CATALOG,
  createExternalOperationCatalog,
  type ExternalOperationDefinition,
} from '../../../services/external/external-operation.catalog';
import {
  ExternalEffectError,
  type ExternalEffectAuthorizationPort,
  type ExternalEffectBindingPort,
  type ExternalEffectBudgetPort,
  type ExternalEffectCredentialPort,
  type ExternalEffectTransport,
  type OpenBindingRecord,
  type OpenDispatchCommand,
} from '../../../services/external/external-effect.contracts';
import {
  ExternalEffectGateway,
  type ExternalEffectGatewayDeps,
} from '../../../services/external/external-effect.gateway';
import {
  approvalPolicyFor,
  computeExternalOperationIdentity,
  evaluateReconciliationEvidence,
  reconciliationPolicyFor,
  EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS,
  type ReconciliationEvidencePolicy,
} from '../../../services/external/external-approval-reconciliation.policy';

const TENANT = '11111111-1111-4111-8111-111111111111';
const EFFECT_ID = '22222222-2222-4222-8222-222222222222';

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
  properties: { accepted: { type: 'boolean' as const } },
  required: ['accepted'] as const,
};

function definition(
  overrides: Partial<ExternalOperationDefinition> = {},
): ExternalOperationDefinition {
  return {
    providerId: 'openai',
    operation: 'test.effect',
    purpose: 'llm',
    credentialOperation: 'llm.generate',
    budgetOperation: 'ai.generate',
    budget: [{ unit: 'input_tokens', quantity: 1 }],
    idempotencyMode: 'provider_key',
    transportProfile: 'https_json',
    availability: 'enabled',
    requiresHumanApproval: true,
    destination: DESTINATION,
    outputSchema: OUTPUT_SCHEMA,
    ...overrides,
  };
}

class AllowAuthorization implements ExternalEffectAuthorizationPort {
  allow = true;
  async authorize() {
    return { authorized: this.allow, reason: this.allow ? undefined : 'denied_by_test' };
  }
}

class Credentials implements ExternalEffectCredentialPort {
  async resolve() {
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
      use: async <T>(fn: (secret: string) => Promise<T>): Promise<T> => fn('synthetic-secret'),
      dispose: () => undefined,
    };
  }
}

class Budgets implements ExternalEffectBudgetPort {
  async reserve() {
    return { reservationIds: ['res-1'], replayed: false };
  }
  async settle() {
    return { status: 'settled', replayed: false };
  }
}

class Bindings implements ExternalEffectBindingPort {
  commands: OpenDispatchCommand[] = [];
  async openDispatch(input: OpenDispatchCommand) {
    this.commands.push(input);
    return { kind: 'dispatched' as const, bindingId: 'binding-1' };
  }
  async completeInFlight() {
    return { applied: true };
  }
  async findByIdempotencyKey(): Promise<OpenBindingRecord | null> {
    return null;
  }
  async markUncertainByFence() {
    return { applied: true };
  }
  async listUncertain(): Promise<OpenBindingRecord[]> {
    return [];
  }
}

class Transport implements ExternalEffectTransport {
  sent = 0;
  async send() {
    this.sent += 1;
    const body = JSON.stringify({ accepted: true });
    return { status: 200, contentType: 'application/json', body, bytes: body.length };
  }
}

function gateway(approval: {
  valid: boolean;
  reason?: string;
  calls?: Array<Record<string, unknown>>;
}) {
  const bindings = new Bindings();
  const authorization = new AllowAuthorization();
  const transport = new Transport();
  const calls = approval.calls ?? [];
  const deps: ExternalEffectGatewayDeps = {
    repository: bindings,
    catalog: createExternalOperationCatalog('test', [definition()]),
    credentials: new Credentials(),
    budgets: new Budgets(),
    authorization,
    transport,
    approvals: {
      async validateForExecution(input) {
        calls.push(input as unknown as Record<string, unknown>);
        return { valid: approval.valid, reason: approval.reason };
      },
    },
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    externalEffectsEnabled: () => true,
    now: () => new Date('2026-01-01T00:00:00Z'),
    newAttemptToken: () => '44444444-4444-4444-8444-444444444444',
  };
  return {
    gateway: new ExternalEffectGateway(deps),
    bindings,
    authorization,
    transport,
    calls,
  };
}

const input = (overrides: Record<string, unknown> = {}) => ({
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
});

async function rejection(promise: Promise<unknown>): Promise<ExternalEffectError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ExternalEffectError);
    return error as ExternalEffectError;
  }
  throw new Error('expected rejection');
}

describe('reconciliation permission separation', () => {
  it('never reuses the execution permission and grants nothing automatically', () => {
    const slugs = Object.values(EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS);
    expect(slugs).toContain('tenant.tools.external.reconcile');
    expect(slugs).toContain('tenant.tools.external.approve');
    expect(slugs).not.toContain('tenant.tools.external.execute');
    expect(new Set(slugs).size).toBe(slugs.length);
  });
});

describe('evidence evaluation is closed and deterministic', () => {
  const policy = reconciliationPolicyFor('openai', 'llm.generate')!;

  it('has a policy for every production operation', () => {
    for (const operation of PRODUCTION_EXTERNAL_OPERATION_CATALOG.list()) {
      expect(reconciliationPolicyFor(operation.providerId, operation.operation)).toBeDefined();
      expect(approvalPolicyFor(operation.providerId, operation.operation)).toBeDefined();
    }
  });

  it('never accepts an operator attestation alone as execution proof', () => {
    const result = evaluateReconciliationEvidence({
      policy,
      outcome: 'confirmed_executed',
      sources: ['operator_attestation'],
    });
    expect(result.sufficient).toBe(false);
  });

  it('accepts a provider receipt as execution proof', () => {
    expect(
      evaluateReconciliationEvidence({
        policy,
        outcome: 'confirmed_executed',
        sources: ['provider_receipt'],
      }),
    ).toEqual({ sufficient: true });
  });

  it('accepts a provider status or checkpoint as non-execution proof', () => {
    for (const source of ['provider_status_response', 'local_checkpoint'] as const) {
      expect(
        evaluateReconciliationEvidence({
          policy,
          outcome: 'confirmed_not_executed',
          sources: [source],
        }),
      ).toEqual({ sufficient: true });
    }
  });

  it('requires two distinct sources for a contradictory resolution', () => {
    expect(
      evaluateReconciliationEvidence({
        policy,
        outcome: 'contradictory_evidence',
        sources: ['provider_receipt', 'provider_receipt'],
      }),
    ).toEqual({ sufficient: false, reason: 'contradiction_requires_two_sources' });
    expect(
      evaluateReconciliationEvidence({
        policy,
        outcome: 'contradictory_evidence',
        sources: ['provider_receipt', 'local_checkpoint'],
      }),
    ).toEqual({ sufficient: true });
  });

  it('rejects an inadmissible source', () => {
    const restricted: ReconciliationEvidencePolicy = {
      ...policy,
      admissibleSources: ['provider_receipt'],
    };
    expect(
      evaluateReconciliationEvidence({
        policy: restricted,
        outcome: 'confirmed_executed',
        sources: ['local_checkpoint'],
      }),
    ).toEqual({ sufficient: false, reason: 'inadmissible_source' });
  });

  it('treats unavailable evidence as insufficient, not as a decision', () => {
    const result = evaluateReconciliationEvidence({
      policy,
      outcome: 'confirmed_executed',
      sources: ['unavailable'],
    });
    expect(result.sufficient).toBe(false);
  });
});

describe('operation identity', () => {
  const base = {
    tenantId: TENANT,
    effectKind: 'outbox_event' as const,
    effectId: EFFECT_ID,
    providerId: 'openai',
    operation: 'llm.generate',
    providerPolicyVersion: 1,
    payload: { prompt: 'hello', temperature: 0 },
  };

  it('is stable for logically equal payload key order', () => {
    const a = computeExternalOperationIdentity(base);
    const b = computeExternalOperationIdentity({
      ...base,
      payload: { temperature: 0, prompt: 'hello' },
    });
    expect(a).toEqual(b);
  });

  it('changes when the payload changes', () => {
    const a = computeExternalOperationIdentity(base);
    const b = computeExternalOperationIdentity({ ...base, payload: { prompt: 'changed' } });
    expect(a.requestHash).not.toBe(b.requestHash);
    expect(a.inputDigest).not.toBe(b.inputDigest);
  });

  it('changes when any identity field changes', () => {
    const a = computeExternalOperationIdentity(base);
    for (const override of [
      { tenantId: '33333333-3333-4333-8333-333333333333' },
      { effectId: '33333333-3333-4333-8333-333333333333' },
      { operation: 'smtp.send' },
      { providerPolicyVersion: 2 },
    ]) {
      expect(computeExternalOperationIdentity({ ...base, ...override }).requestHash).not.toBe(
        a.requestHash,
      );
    }
  });
});

describe('gateway approval precondition', () => {
  it('rejects an operation that requires approval when no approval is supplied', async () => {
    const { gateway: g } = gateway({ valid: true });
    const error = await rejection(g.execute(input() as never));
    expect(error.code).toBe('approval_required');
  });

  it('rejects an approval that the port reports unusable', async () => {
    const { gateway: g, bindings } = gateway({ valid: false, reason: 'expired' });
    const error = await rejection(
      g.execute(input({ approvalId: '55555555-5555-4555-8555-555555555555' }) as never),
    );
    expect(error.code).toBe('approval_rejected');
    expect(bindings.commands).toHaveLength(0);
  });

  it('passes the exact identity to the approval port and to the dispatch', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { gateway: g, bindings } = gateway({ valid: true, calls });
    const approvalId = '55555555-5555-4555-8555-555555555555';
    await g.execute(input({ approvalId }) as never);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.approvalId).toBe(approvalId);
    expect(calls[0]!.effectId).toBe(EFFECT_ID);
    expect(bindings.commands).toHaveLength(1);
    expect(bindings.commands[0]!.approvalId).toBe(approvalId);
    expect(typeof bindings.commands[0]!.approvalRequestHash).toBe('string');
    expect((bindings.commands[0]!.intentSnapshot as Record<string, unknown>).requiresHumanApproval).toBe(
      true,
    );
  });

  it('does not let a valid approval bypass a denied authorization', async () => {
    const { gateway: g, authorization } = gateway({ valid: true });
    authorization.allow = false;
    const error = await rejection(
      g.execute(input({ approvalId: '55555555-5555-4555-8555-555555555555' }) as never),
    );
    expect(error.code).not.toBe('approval_required');
    expect(error.code).not.toBe('approval_rejected');
  });

  it('rejects a malformed approvalId before doing any work', async () => {
    const { gateway: g, calls } = gateway({ valid: true });
    const error = await rejection(g.execute(input({ approvalId: 'not-a-uuid' }) as never));
    expect(error.code).toBe('invalid_request');
    expect(calls).toHaveLength(0);
  });

  it('keeps every production operation requiring human approval', () => {
    for (const operation of PRODUCTION_EXTERNAL_OPERATION_CATALOG.list()) {
      expect(operation.requiresHumanApproval).toBe(true);
    }
  });
});
