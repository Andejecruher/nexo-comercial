import {
  CONCURRENCY_RESOURCE,
  ConcurrencyConfigurationError,
  assertConcurrencyKey,
  capacityForResource,
  orderConcurrencyResources,
  parkedBackoffSeconds,
  tenantCapacityRetryAfterSeconds,
  validateConcurrencyPolicy,
} from '../../services/concurrency/concurrency-policy';

const valid = {
  globalCapacity: 10,
  tenantCapacity: 4,
  lineCapacity: 2,
  leaseSeconds: 60,
};

describe('concurrency policy', () => {
  it('accepts a coherent policy and rejects impossible ones', () => {
    expect(validateConcurrencyPolicy(valid)).toEqual([]);
    expect(validateConcurrencyPolicy({ ...valid, tenantCapacity: 0 })).not.toEqual([]);
    expect(validateConcurrencyPolicy({ ...valid, tenantCapacity: 11 })).not.toEqual([]);
    expect(validateConcurrencyPolicy({ ...valid, lineCapacity: 11 })).not.toEqual([]);
    expect(validateConcurrencyPolicy({ ...valid, leaseSeconds: 0 })).not.toEqual([]);
    expect(validateConcurrencyPolicy({ ...valid, leaseSeconds: 3_601 })).not.toEqual([]);
    expect(validateConcurrencyPolicy({ ...valid, operationCapacity: -1 })).not.toEqual([]);
  });

  it('resolves capacity per resource and rejects an unconfigured operation', () => {
    expect(capacityForResource(valid, CONCURRENCY_RESOURCE.global)).toBe(10);
    expect(capacityForResource(valid, CONCURRENCY_RESOURCE.tenant)).toBe(4);
    expect(capacityForResource(valid, CONCURRENCY_RESOURCE.line)).toBe(2);
    expect(() =>
      capacityForResource(valid, CONCURRENCY_RESOURCE.operation),
    ).toThrow(ConcurrencyConfigurationError);
    expect(
      capacityForResource(
        { ...valid, operationCapacity: 3 },
        CONCURRENCY_RESOURCE.operation,
      ),
    ).toBe(3);
  });

  it('orders resources deterministically regardless of input order', () => {
    const input = [
      { resourceType: CONCURRENCY_RESOURCE.tenant, resourceKey: 'b' },
      { resourceType: CONCURRENCY_RESOURCE.global, resourceKey: 'z' },
      { resourceType: CONCURRENCY_RESOURCE.tenant, resourceKey: 'a' },
      { resourceType: CONCURRENCY_RESOURCE.line, resourceKey: 'c' },
    ] as const;
    const first = orderConcurrencyResources([...input]);
    const second = orderConcurrencyResources([...input].reverse());
    expect(first).toEqual(second);
    expect(first.map((resource) => resource.resourceType)).toEqual([
      'global',
      'line',
      'tenant',
      'tenant',
    ]);
  });

  it('validates bounded resource keys', () => {
    expect(() => assertConcurrencyKey(CONCURRENCY_RESOURCE.tenant, 'a-1_b:c')).not.toThrow();
    expect(() => assertConcurrencyKey(CONCURRENCY_RESOURCE.tenant, '')).toThrow();
    expect(() => assertConcurrencyKey(CONCURRENCY_RESOURCE.tenant, 'has space')).toThrow();
    expect(() => assertConcurrencyKey(CONCURRENCY_RESOURCE.tenant, 'x'.repeat(201))).toThrow();
  });

  it('grows parking backoff exponentially with a hard ceiling and bounded jitter', () => {
    const base = 30;
    const max = 300;
    const zero = parkedBackoffSeconds({ parkCount: 0, baseSeconds: base, maxSeconds: max, random: () => 0 });
    const one = parkedBackoffSeconds({ parkCount: 1, baseSeconds: base, maxSeconds: max, random: () => 0 });
    const many = parkedBackoffSeconds({ parkCount: 20, baseSeconds: base, maxSeconds: max, random: () => 0 });
    const jittered = parkedBackoffSeconds({ parkCount: 1, baseSeconds: base, maxSeconds: max, random: () => 1 });
    expect(zero).toBe(30);
    expect(one).toBe(60);
    expect(many).toBe(300);
    expect(jittered).toBeLessThanOrEqual(max);
    expect(jittered).toBeGreaterThan(one);
  });

  it('bounds the capacity retry-after and never returns zero', () => {
    for (const pending of [0, 1, 5, 1_000]) {
      const seconds = tenantCapacityRetryAfterSeconds({
        tenantCapacity: 5,
        pendingIntents: pending,
        random: () => 0,
      });
      expect(seconds).toBeGreaterThanOrEqual(1);
      expect(seconds).toBeLessThanOrEqual(31);
    }
  });
});
