import { describe, expect, it } from '@jest/globals';
import {
  FakeQuotationAdapter,
  type FakeQuotationScenario,
} from '../../../services/quotations/quotation-adapter.fake';
import {
  QuotationAdapterRecoverableError,
  QuotationAdapterTimeoutError,
  type QuotationAdapterRequest,
} from '../../../services/quotations/quotation-adapter.port';

function request(overrides: Partial<QuotationAdapterRequest> = {}): QuotationAdapterRequest {
  return {
    tenantId: '00000000-0000-4000-8000-000000000010',
    quotationCaseId: '00000000-0000-4000-8000-000000000011',
    requestId: '00000000-0000-4000-8000-000000000012',
    idempotencyKey: 'idem-key-0123456789',
    schemaId: 'vehicle-quotation',
    schemaVersion: 1,
    inputSnapshot: { make: 'Nexo', model: 'Sedan' },
    requestHash: 'a'.repeat(64),
    correlationId: '00000000-0000-4000-8000-000000000013',
    ...overrides,
  };
}

async function quote(scenario: FakeQuotationScenario, input = request()) {
  return new FakeQuotationAdapter(scenario).quote(input);
}

describe('fake multicotizador adapter', () => {
  it('marks every result as simulated and never as a real insurer offer', async () => {
    const response = await quote('success');
    expect(response.simulated).toBe(true);
    expect(response.status).toBe('quoted');
    expect(response.warnings).toContain('SIMULATED_RESULT');
    expect(response.options.every((option) => option.simulated)).toBe(true);
    expect(response.evidence).toMatchObject({ simulated: true, provider: 'fake-multiquoter' });
  });

  it('replays the same key and hash with the same deterministic bytes', async () => {
    const adapter = new FakeQuotationAdapter('success');
    const first = await adapter.quote(request());
    const second = await adapter.quote(request());
    expect(second).toEqual(first);
  });

  it('rejects a replay of the same key with a different request hash', async () => {
    const adapter = new FakeQuotationAdapter('success');
    await adapter.quote(request());
    const incompatible = await adapter.quote(request({ requestHash: 'c'.repeat(64) }));
    expect(incompatible.status).toBe('rejected');
    expect(incompatible.warnings).toContain('REPLAY_INCOMPATIBLE');
    expect(incompatible.options).toEqual([]);
  });

  it('simulates invalid data and a commercial rejection without a network call', async () => {
    expect((await quote('invalid_data')).warnings).toContain('INVALID_INPUT');
    expect((await quote('commercial_rejection')).warnings).toContain('COMMERCIAL_REJECTION');
  });

  it('simulates an uncertain outcome without claiming success', async () => {
    const response = await quote('uncertain');
    expect(response.status).toBe('uncertain');
    expect(response.options).toEqual([]);
    expect(response.evidence).toMatchObject({ mayHaveProducedOffer: true });
  });

  it('throws a typed timeout and a typed recoverable failure', async () => {
    await expect(quote('timeout')).rejects.toBeInstanceOf(QuotationAdapterTimeoutError);
    await expect(quote('recoverable_failure')).rejects.toBeInstanceOf(
      QuotationAdapterRecoverableError,
    );
  });
});
