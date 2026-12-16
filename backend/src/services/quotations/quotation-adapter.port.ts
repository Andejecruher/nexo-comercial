/**
 * Decoupled multicotizador port.
 *
 * It deliberately assumes no provider, API, browser or credential. A real
 * implementation would live in its own adapter package and would still be
 * called outside any database transaction.
 */

export interface QuotationAdapterRequest {
  tenantId: string;
  quotationCaseId: string;
  requestId: string;
  idempotencyKey: string;
  schemaId: string;
  schemaVersion: number;
  inputSnapshot: Record<string, unknown>;
  requestHash: string;
  correlationId: string;
}

export interface QuotationAdapterOption {
  optionId: string;
  coverage: string;
  premiumAmount: number;
  currency: string;
  simulated: true;
}

export interface QuotationAdapterResponse {
  status: 'quoted' | 'rejected' | 'uncertain';
  options: QuotationAdapterOption[];
  amounts: Record<string, number>;
  warnings: string[];
  evidence: Record<string, unknown>;
  adapterId: string;
  adapterVersion: string;
  simulated: true;
}

export interface QuotationAdapter {
  readonly id: string;
  readonly version: string;
  quote(request: QuotationAdapterRequest): Promise<QuotationAdapterResponse>;
}

export class QuotationAdapterTimeoutError extends Error {
  constructor(readonly adapterId: string) {
    super('QUOTATION_ADAPTER_TIMEOUT');
    this.name = 'QuotationAdapterTimeoutError';
  }
}

export class QuotationAdapterRecoverableError extends Error {
  constructor(
    readonly adapterId: string,
    readonly code: string,
  ) {
    super(code);
    this.name = 'QuotationAdapterRecoverableError';
  }
}
