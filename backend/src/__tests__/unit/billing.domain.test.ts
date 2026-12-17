import { canTransition, formatMinorUnits, periodEnd } from '../../services/billing/billing.domain';
import { FakePaymentProvider, fakePaymentsEnabled } from '../../services/billing/payment-provider';
import { COMMERCIAL_LIMIT_KEYS, COMMERCIAL_MODULE_KEYS } from '../../services/billing/billing.contract';
import { TENANT_CAPABILITY_KEYS } from '../../services/tenants/tenant-capability.catalog';

describe('billing domain (Phase 4)', () => {
  test('period math is calendar-based in UTC', () => {
    const start = new Date('2026-01-15T10:00:00.000Z');
    expect(periodEnd(start, 'monthly').toISOString()).toBe('2026-02-15T10:00:00.000Z');
    expect(periodEnd(start, 'annual').toISOString()).toBe('2027-01-15T10:00:00.000Z');
  });

  test('lifecycle rejects incompatible transitions', () => {
    expect(canTransition('pending', 'active')).toBe(true);
    expect(canTransition('active', 'past_due')).toBe(true);
    expect(canTransition('canceled', 'active')).toBe(true);
    expect(canTransition('expired', 'active')).toBe(false);
    expect(canTransition('expired', 'canceled')).toBe(false);
    expect(canTransition('pending', 'past_due')).toBe(false);
  });

  test('minor-unit formatting uses exact integer math', () => {
    expect(formatMinorUnits(49900n)).toBe('499.00');
    expect(formatMinorUnits(5n)).toBe('0.05');
    expect(formatMinorUnits(0n)).toBe('0.00');
    expect(formatMinorUnits(123456789n)).toBe('1234567.89');
  });

  test('closed catalogues: limits and future modules are explicit', () => {
    expect(COMMERCIAL_LIMIT_KEYS).toContain('users');
    expect(COMMERCIAL_MODULE_KEYS).toEqual(['inventory', 'catalog']);
    expect(TENANT_CAPABILITY_KEYS.length).toBeGreaterThan(0);
  });

  test('fake provider derives amounts server-side and is enabled in test', () => {
    expect(fakePaymentsEnabled()).toBe(true);
    const provider = new FakePaymentProvider();
    const result = provider.charge(
      { checkoutId: 'any', amountMinor: 49900n, currency: 'MXN', billingPeriod: 'monthly' },
      'approved',
    );
    expect(result.amountMinor).toBe(49900n);
    expect(result.currency).toBe('MXN');
    expect(result.providerEventId).toMatch(/^fake_evt_/);
  });
});
