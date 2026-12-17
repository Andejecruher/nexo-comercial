import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.config';
import { AppError } from '../../utils/app-error';

/**
 * Payment provider port (Phase 4). The domain depends only on this interface;
 * a real provider (future webhook-authenticated adapter) implements it without
 * touching checkout/subscription logic. `unavailable` is the safe default:
 * when no provider is authorized, charges fail closed.
 */

export type FakeOutcome = 'approved' | 'rejected' | 'pending';

export interface ProviderChargeIntent {
  checkoutId: string;
  amountMinor: bigint;
  currency: string;
  billingPeriod: string;
  correlationId?: string;
}

export interface ProviderChargeResult {
  providerPaymentId: string;
  providerEventId: string;
  outcome: FakeOutcome;
  amountMinor: bigint;
  currency: string;
  correlationId?: string;
}

export interface PaymentProvider {
  readonly kind: 'fake';
  charge(intent: ProviderChargeIntent, outcome: FakeOutcome): ProviderChargeResult;
}

export function fakePaymentsEnabled(): boolean {
  return env.BILLING_FAKE_PAYMENTS_ENABLED && env.NODE_ENV !== 'production';
}

export function unavailableError(): AppError {
  return new AppError(
    'Simulated payments are unavailable in this environment.',
    503,
    'PAYMENT_PROVIDER_UNAVAILABLE',
  );
}

/**
 * Local fake provider. It only runs outside production AND only when
 * BILLING_FAKE_PAYMENTS_ENABLED=true. It derives amount/currency from the
 * persisted checkout intent, never from client input, and never sees card data.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly kind = 'fake' as const;

  charge(intent: ProviderChargeIntent, outcome: FakeOutcome): ProviderChargeResult {
    if (!fakePaymentsEnabled()) throw unavailableError();
    return {
      providerPaymentId: `fake_pay_${randomUUID()}`,
      providerEventId: `fake_evt_${randomUUID()}`,
      outcome,
      amountMinor: intent.amountMinor,
      currency: intent.currency,
      ...(intent.correlationId !== undefined ? { correlationId: intent.correlationId } : {}),
    };
  }
}
