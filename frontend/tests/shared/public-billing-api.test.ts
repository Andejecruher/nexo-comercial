import { describe, expect, it } from 'vitest';
import { formatMinorUnits, majorToMinor, publicPlanSchema } from '@/lib/shared/public-billing-api';

describe('Phase 4 public billing helpers', () => {
  it('formats minor units with exact integer math', () => {
    expect(formatMinorUnits('49900', 'MXN')).toBe('499.00 MXN');
    expect(formatMinorUnits('5', 'MXN')).toBe('0.05 MXN');
    expect(formatMinorUnits('0', 'USD')).toBe('0.00 USD');
    expect(formatMinorUnits('123456789', 'MXN')).toBe('1234567.89 MXN');
  });

  it('converts major-unit input to minor units without floats', () => {
    expect(majorToMinor('499')).toBe('49900');
    expect(majorToMinor('499.5')).toBe('49950');
    expect(majorToMinor('499.05')).toBe('49905');
    expect(majorToMinor('0.01')).toBe('1');
    expect(majorToMinor('499.999')).toBeUndefined();
    expect(majorToMinor('-5')).toBeUndefined();
    expect(majorToMinor('abc')).toBeUndefined();
  });

  it('public plan schema keeps amounts as strings', () => {
    const parsed = publicPlanSchema.parse({
      id: 'p1',
      slug: 'demo-basico',
      name: 'Básico',
      description: null,
      sortOrder: 1,
      version: { id: 'v1', version: 1 },
      prices: [{ id: 'pr1', billingPeriod: 'monthly', currency: 'MXN', amountMinor: '49900' }],
      entitlements: [
        {
          kind: 'capability',
          capability: 'crm',
          limitKey: null,
          limitValue: null,
          moduleKey: null,
        },
        { kind: 'limit', capability: null, limitKey: 'users', limitValue: '5', moduleKey: null },
      ],
    });
    expect(parsed.prices[0]!.amountMinor).toBe('49900');
    expect(parsed.entitlements).toHaveLength(2);
  });
});
