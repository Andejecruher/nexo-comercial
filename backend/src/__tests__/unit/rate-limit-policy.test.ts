import {
  RATE_LIMIT_DIMENSION,
  RateLimitConfigurationError,
  availableMilliTokens,
  retryAfterSeconds,
  toMilliTokens,
  validateTokenBucketPolicy,
  type TokenBucketPolicy,
} from '../../services/rate-limit/rate-limit-policy';
import {
  DistributedRateLimiter,
  outboundMessagePolicy,
} from '../../services/rate-limit/distributed-rate-limiter.service';

function validPolicy(overrides: Partial<TokenBucketPolicy> = {}): TokenBucketPolicy {
  return {
    id: 'outbound_message',
    capacityTokens: 10,
    refillPerSecond: 5,
    costPerAcquisition: 1,
    requiredDimensions: [RATE_LIMIT_DIMENSION.line],
    optionalDimensions: [RATE_LIMIT_DIMENSION.destination],
    ...overrides,
  };
}

describe('rate limit policy validation', () => {
  it('accepts a well-formed policy', () => {
    expect(validateTokenBucketPolicy(validPolicy())).toEqual([]);
  });

  it('rejects a cost above capacity', () => {
    const errors = validateTokenBucketPolicy(validPolicy({ costPerAcquisition: 11 }));
    expect(errors.join(' ')).toMatch(/cannot exceed capacity/);
  });

  it('rejects non-positive refill', () => {
    expect(validateTokenBucketPolicy(validPolicy({ refillPerSecond: 0 })).length).toBeGreaterThan(0);
    expect(
      validateTokenBucketPolicy(validPolicy({ refillPerSecond: Number.NaN })).length,
    ).toBeGreaterThan(0);
  });

  it('rejects a dimension both required and optional', () => {
    const errors = validateTokenBucketPolicy(
      validPolicy({ optionalDimensions: [RATE_LIMIT_DIMENSION.line] }),
    );
    expect(errors.join(' ')).toMatch(/both required and optional/);
  });

  it('rejects a dimension limit whose capacity is below the cost', () => {
    const errors = validateTokenBucketPolicy(
      validPolicy({
        dimensionLimits: {
          line: { capacityTokens: 0.5, refillPerSecond: 1 },
        },
      }),
    );
    expect(errors.join(' ')).toMatch(/cost cannot exceed dimension capacity/);
  });

  it('converts tokens to integral milli-tokens', () => {
    expect(toMilliTokens(1)).toBe(1000);
    expect(toMilliTokens(0.125)).toBe(125);
    expect(Number.isInteger(toMilliTokens(0.1))).toBe(true);
  });
});

describe('retry-after computation', () => {
  it('is zero without deficit', () => {
    expect(retryAfterSeconds(0, 1000)).toBe(0);
    expect(retryAfterSeconds(-5, 1000)).toBe(0);
  });

  it('never returns a negative or sub-second wait', () => {
    expect(retryAfterSeconds(1, 1000)).toBe(1);
    expect(retryAfterSeconds(999, 1000)).toBe(1);
    expect(retryAfterSeconds(1500, 1000)).toBe(2);
  });

  it('rejects a non-positive refill instead of waiting forever', () => {
    expect(() => retryAfterSeconds(10, 0)).toThrow(RateLimitConfigurationError);
  });
});

describe('available tokens math', () => {
  const base = {
    capacityMilli: 10_000,
    refillMilliPerSecond: 5_000,
  };

  it('refills proportionally to elapsed database time', () => {
    expect(
      availableMilliTokens({
        ...base,
        storedMilli: 0,
        updatedAtMs: 1_000,
        nowMs: 2_000,
      }),
    ).toBe(5_000);
  });

  it('never exceeds capacity', () => {
    expect(
      availableMilliTokens({
        ...base,
        storedMilli: 9_000,
        updatedAtMs: 0,
        nowMs: 60_000,
      }),
    ).toBe(10_000);
  });

  it('never creates tokens when the stored timestamp is in the future', () => {
    expect(
      availableMilliTokens({
        ...base,
        storedMilli: 2_000,
        updatedAtMs: 5_000,
        nowMs: 1_000,
      }),
    ).toBe(2_000);
  });
});

describe('DistributedRateLimiter configuration boundary', () => {
  const prismaStub = {} as never;

  it('rejects an unknown policy', () => {
    const limiter = new DistributedRateLimiter(prismaStub, [validPolicy()]);
    expect(() => limiter.getPolicy('does_not_exist' as never)).toThrow(
      RateLimitConfigurationError,
    );
  });

  it('rejects invalid policies at construction', () => {
    expect(
      () => new DistributedRateLimiter(prismaStub, [validPolicy({ refillPerSecond: -1 })]),
    ).toThrow(RateLimitConfigurationError);
  });

  it('rejects a dimension the policy does not accept before touching the database', async () => {
    const limiter = new DistributedRateLimiter(prismaStub, [validPolicy()]);
    await expect(
      limiter.acquire({
        policy: 'outbound_message',
        dimensions: { tenant: 'tenant-a' },
      }),
    ).rejects.toThrow(/does not accept dimension tenant/);
  });

  it('rejects a missing required dimension before touching the database', async () => {
    const limiter = new DistributedRateLimiter(prismaStub, [validPolicy()]);
    await expect(
      limiter.acquire({ policy: 'outbound_message', dimensions: {} }),
    ).rejects.toThrow(/requires dimension line/);
  });

  it('rejects an arbitrary bucket key shape', async () => {
    const limiter = new DistributedRateLimiter(prismaStub, [validPolicy()]);
    await expect(
      limiter.acquire({
        policy: 'outbound_message',
        dimensions: { line: 'line with spaces and $ecrets' },
      }),
    ).rejects.toThrow(/invalid bucket key/);
  });

  it('builds the outbound policy with per-dimension limits', () => {
    const policy = outboundMessagePolicy({
      linePerSecond: 5,
      burst: 5,
      tenantPerSecond: 20,
      tenantBurst: 20,
    });
    expect(validateTokenBucketPolicy(policy)).toEqual([]);
    expect(policy.dimensionLimits?.tenant?.refillPerSecond).toBe(20);
    expect(policy.refillPerSecond).toBe(5);
  });
});
