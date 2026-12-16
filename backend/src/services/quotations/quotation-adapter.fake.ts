import { hashJson } from './quotation.canonical';
import {
  QUOTATION_ADAPTER_ID,
  QUOTATION_ADAPTER_VERSION,
} from './quotation.contract';
import {
  QuotationAdapterRecoverableError,
  QuotationAdapterTimeoutError,
  type QuotationAdapter,
  type QuotationAdapterRequest,
  type QuotationAdapterResponse,
} from './quotation-adapter.port';

/**
 * Deterministic fake multicotizador.
 *
 * - It never opens a socket, reads a credential or renders a browser.
 * - Every amount is explicitly marked `simulated: true` and labelled as a
 *   synthetic offer, never as a real insurer quote.
 * - Replaying the same idempotency key with the same request hash returns the
 *   same bytes; the same key with a different hash is an incompatible replay.
 */
export type FakeQuotationScenario =
  | 'success'
  | 'invalid_data'
  | 'commercial_rejection'
  | 'timeout'
  | 'recoverable_failure'
  | 'uncertain';

export class FakeQuotationAdapter implements QuotationAdapter {
  readonly id = QUOTATION_ADAPTER_ID;
  readonly version = QUOTATION_ADAPTER_VERSION;
  private readonly seen = new Map<string, { requestHash: string; response: QuotationAdapterResponse }>();

  constructor(private readonly scenario: FakeQuotationScenario = 'success') {}

  quote(request: QuotationAdapterRequest): Promise<QuotationAdapterResponse> {
    return Promise.resolve().then(() => this.quoteDeterministically(request));
  }

  private quoteDeterministically(request: QuotationAdapterRequest): QuotationAdapterResponse {
    const prior = this.seen.get(request.idempotencyKey);
    if (prior) {
      if (prior.requestHash !== request.requestHash) {
        return this.response(request, 'rejected', {
          warnings: ['REPLAY_INCOMPATIBLE'],
          evidence: { replay: 'incompatible', priorRequestHash: prior.requestHash },
        });
      }
      return prior.response;
    }

    if (this.scenario === 'timeout') throw new QuotationAdapterTimeoutError(this.id);
    if (this.scenario === 'recoverable_failure') {
      throw new QuotationAdapterRecoverableError(this.id, 'FAKE_TRANSIENT_FAILURE');
    }

    let response: QuotationAdapterResponse;
    switch (this.scenario) {
      case 'invalid_data':
        response = this.response(request, 'rejected', {
          warnings: ['INVALID_INPUT'],
          evidence: { reason: 'synthetic_invalid_input' },
        });
        break;
      case 'commercial_rejection':
        response = this.response(request, 'rejected', {
          warnings: ['COMMERCIAL_REJECTION'],
          evidence: { reason: 'synthetic_underwriting_rejection' },
        });
        break;
      case 'uncertain':
        response = this.response(request, 'uncertain', {
          warnings: ['SIMULATED_TIMEOUT_AFTER_SEND'],
          evidence: { reason: 'synthetic_uncertain', mayHaveProducedOffer: true },
        });
        break;
      case 'success':
      default:
        response = this.response(request, 'quoted', {});
        break;
    }
    this.seen.set(request.idempotencyKey, { requestHash: request.requestHash, response });
    return response;
  }

  private response(
    request: QuotationAdapterRequest,
    status: QuotationAdapterResponse['status'],
    overrides: {
      warnings?: string[];
      evidence?: Record<string, unknown>;
    },
  ): QuotationAdapterResponse {
    const syntheticInputHash = hashJson(request.inputSnapshot).slice(0, 16);
    const base = 8_400;
    const options =
      status === 'quoted'
        ? [
            {
              optionId: 'fake-basic',
              coverage: 'Cobertura amplia simulada',
              premiumAmount: base,
              currency: 'MXN',
              simulated: true as const,
            },
            {
              optionId: 'fake-plus',
              coverage: 'Cobertura premium simulada',
              premiumAmount: base + 2_600,
              currency: 'MXN',
              simulated: true as const,
            },
          ]
        : [];
    return {
      status,
      options,
      amounts:
        status === 'quoted'
          ? { annualPremium: base, deductiblePercent: 5, simulated: 1 }
          : {},
      warnings: ['SIMULATED_RESULT', ...(overrides.warnings ?? [])],
      evidence: {
        simulated: true,
        provider: 'fake-multiquoter',
        inputHash: syntheticInputHash,
        requestHash: request.requestHash,
        ...(overrides.evidence ?? {}),
      },
      adapterId: this.id,
      adapterVersion: this.version,
      simulated: true,
    };
  }
}
