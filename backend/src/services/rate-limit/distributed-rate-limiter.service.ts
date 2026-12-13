/**
 * Limitador distribuido (Token Bucket) sobre PostgreSQL.
 *
 * Garantías:
 *  - El reloj autoritativo es `clock_timestamp()` de PostgreSQL. Cada
 *    adquisición captura un único instante y lo usa para todas sus
 *    dimensiones; el reloj del worker nunca escribe estado compartido.
 *  - La recarga se calcula con aritmética entera en mili-tokens, acotada a la
 *    capacidad del bucket y nunca negativa (un `updated_at` en el futuro por
 *    skew entre procesos no crea tokens).
 *  - Una adquisición multidimensional es atómica: si una dimensión no tiene
 *    capacidad, la transacción se revierte y ninguna otra dimensión consume.
 *  - Los buckets se bloquean en orden determinista para evitar interbloqueos.
 *  - Un fallo de PostgreSQL se propaga como error de coordinación: el call
 *    site debe fallar cerrado (no enviar), nunca caer a un limitador local.
 */
import type { PrismaClient } from '@prisma/client';
import { createStructuredLogger } from '../../utils/structured-logger';
import {
  RATE_LIMIT_DIMENSION,
  RateLimitConfigurationError,
  TOKEN_SCALE,
  availableMilliTokens,
  limitForDimension,
  retryAfterSeconds,
  toMilliTokens,
  validateTokenBucketPolicy,
  type RateLimitDimension,
  type RateLimitPolicyId,
  type TokenBucketPolicy,
} from './rate-limit-policy';

const log = createStructuredLogger('DistributedRateLimiter');

/** La base no está disponible o la transacción falló: el consumidor no debe enviar. */
export class RateLimitCoordinationError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'RateLimitCoordinationError';
  }
}

export interface RateLimitAcquisitionRequest {
  policy: RateLimitPolicyId;
  /** Claves derivadas de recursos persistidos, una por dimensión requerida. */
  dimensions: Partial<Record<RateLimitDimension, string>>;
  /** Coste en tokens; por defecto el de la política. */
  cost?: number;
}

export type RateLimitAcquisitionResult =
  | { admitted: true; retryAfterSeconds: 0; acquiredAtMs: number }
  | {
      admitted: false;
      reason: 'budget_exhausted';
      limitingDimension: RateLimitDimension;
      retryAfterSeconds: number;
    };

interface OrderedBucket {
  dimension: RateLimitDimension;
  key: string;
  capacityMilli: number;
  refillMilli: number;
}

interface BucketRow {
  tokens: number;
  updated_at: Date;
  capacity_milli?: number | null;
  refill_milli_per_second?: number | null;
}

class BudgetDenied extends Error {
  constructor(
    readonly dimension: RateLimitDimension,
    readonly retryAfter: number,
  ) {
    super('RATE_LIMIT_BUDGET_EXHAUSTED');
    this.name = 'BudgetDenied';
  }
}

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,199}$/;

export class DistributedRateLimiter {
  private readonly policies: ReadonlyMap<RateLimitPolicyId, TokenBucketPolicy>;

  constructor(
    private readonly prisma: PrismaClient,
    policies: readonly TokenBucketPolicy[],
  ) {
    const map = new Map<RateLimitPolicyId, TokenBucketPolicy>();
    for (const policy of policies) {
      const errors = validateTokenBucketPolicy(policy);
      if (errors.length > 0) {
        throw new RateLimitConfigurationError(errors.join('; '));
      }
      if (map.has(policy.id)) {
        throw new RateLimitConfigurationError(`duplicate rate limit policy ${policy.id}`);
      }
      map.set(policy.id, policy);
    }
    this.policies = map;
  }

  policyIds(): RateLimitPolicyId[] {
    return [...this.policies.keys()];
  }

  getPolicy(id: RateLimitPolicyId): TokenBucketPolicy {
    const policy = this.policies.get(id);
    if (!policy) throw new RateLimitConfigurationError(`unknown rate limit policy ${id}`);
    return policy;
  }

  async acquire(request: RateLimitAcquisitionRequest): Promise<RateLimitAcquisitionResult> {
    const policy = this.getPolicy(request.policy);
    const costMilli = toMilliTokens(request.cost ?? policy.costPerAcquisition);
    if (!Number.isSafeInteger(costMilli) || costMilli <= 0) {
      throw new RateLimitConfigurationError('acquisition cost must be a positive token amount');
    }

    const buckets = this.resolveBuckets(policy, request.dimensions);
    for (const bucket of buckets) {
      if (costMilli > bucket.capacityMilli) {
        throw new RateLimitConfigurationError(
          `acquisition cost cannot exceed capacity of dimension ${bucket.dimension}`,
        );
      }
    }
    const startedAt = process.hrtime.bigint();

    try {
      const result = await this.prisma.$transaction(
        async (tx) => {
          // Un único instante autoritativo para toda la adquisición.
          const [clock] = await tx.$queryRaw<{ now: Date }[]>`
            SELECT clock_timestamp() AS now
          `;
          const now = clock?.now;
          if (!(now instanceof Date)) {
            throw new Error('PostgreSQL did not return clock_timestamp()');
          }

          for (const bucket of buckets) {
            const rows = await tx.$queryRaw<BucketRow[]>`
              INSERT INTO rate_limit_buckets
                (policy, dimension, bucket_key, tokens, updated_at, created_at,
                 capacity_milli, refill_milli_per_second)
              VALUES
                (${policy.id}, ${bucket.dimension}, ${bucket.key}, ${bucket.capacityMilli - costMilli}, ${now}, ${now},
                 ${bucket.capacityMilli}, ${bucket.refillMilli})
              ON CONFLICT (policy, dimension, bucket_key) DO UPDATE
              SET tokens = LEAST(
                    LEAST(
                      COALESCE(rate_limit_buckets.capacity_milli, ${bucket.capacityMilli}),
                      ${bucket.capacityMilli}
                    )::numeric,
                    rate_limit_buckets.tokens::numeric + GREATEST(
                      0,
                      FLOOR(
                        EXTRACT(EPOCH FROM (${now}::timestamptz - rate_limit_buckets.updated_at))
                        * LEAST(
                            COALESCE(rate_limit_buckets.refill_milli_per_second, ${bucket.refillMilli}),
                            ${bucket.refillMilli}
                          )::numeric
                      )
                    )
                  )::int - ${costMilli}::int,
                  capacity_milli = LEAST(
                    COALESCE(rate_limit_buckets.capacity_milli, ${bucket.capacityMilli}),
                    ${bucket.capacityMilli}
                  ),
                  refill_milli_per_second = LEAST(
                    COALESCE(rate_limit_buckets.refill_milli_per_second, ${bucket.refillMilli}),
                    ${bucket.refillMilli}
                  ),
                  updated_at = ${now}
              WHERE LEAST(
                    LEAST(
                      COALESCE(rate_limit_buckets.capacity_milli, ${bucket.capacityMilli}),
                      ${bucket.capacityMilli}
                    )::numeric,
                    rate_limit_buckets.tokens::numeric + GREATEST(
                      0,
                      FLOOR(
                        EXTRACT(EPOCH FROM (${now}::timestamptz - rate_limit_buckets.updated_at))
                        * LEAST(
                            COALESCE(rate_limit_buckets.refill_milli_per_second, ${bucket.refillMilli}),
                            ${bucket.refillMilli}
                          )::numeric
                      )
                    )
                  ) >= ${costMilli}::int
              RETURNING tokens, updated_at
            `;
            if (rows.length === 0) {
              const [state] = await tx.$queryRaw<BucketRow[]>`
                SELECT tokens, updated_at, capacity_milli, refill_milli_per_second
                FROM rate_limit_buckets
                WHERE policy = ${policy.id}
                  AND dimension = ${bucket.dimension}
                  AND bucket_key = ${bucket.key}
              `;
              const effectiveCapacity = Math.min(
                state?.capacity_milli ?? bucket.capacityMilli,
                bucket.capacityMilli,
              );
              const effectiveRefill = Math.min(
                state?.refill_milli_per_second ?? bucket.refillMilli,
                bucket.refillMilli,
              );
              const available = state
                ? availableMilliTokens({
                    storedMilli: state.tokens,
                    updatedAtMs: state.updated_at.getTime(),
                    nowMs: now.getTime(),
                    capacityMilli: effectiveCapacity,
                    refillMilliPerSecond: effectiveRefill,
                  })
                : 0;
              // El throw revierte la transacción: ninguna dimensión queda consumida.
              throw new BudgetDenied(
                bucket.dimension,
                retryAfterSeconds(costMilli - available, effectiveRefill),
              );
            }
          }
          return { admitted: true as const, acquiredAtMs: now.getTime() };
        },
        { timeout: 10_000 },
      );

      const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
      if (elapsedMs > 250) {
        log('warn', 'rate_limit.slow_acquisition', undefined, {
          policy: policy.id,
          dimensions: buckets.map((bucket) => bucket.dimension),
          elapsedMs: Math.round(elapsedMs),
        });
      }
      return { admitted: true, retryAfterSeconds: 0, acquiredAtMs: result.acquiredAtMs };
    } catch (error) {
      if (error instanceof BudgetDenied) {
        log('info', 'rate_limit.denied', undefined, {
          policy: policy.id,
          limitingDimension: error.dimension,
          retryAfterSeconds: error.retryAfter,
        });
        return {
          admitted: false,
          reason: 'budget_exhausted',
          limitingDimension: error.dimension,
          retryAfterSeconds: error.retryAfter,
        };
      }
      log('error', 'rate_limit.coordination_failed', undefined, {
        policy: policy.id,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      throw new RateLimitCoordinationError('rate limit coordination unavailable', error);
    }
  }

  private resolveBuckets(
    policy: TokenBucketPolicy,
    dimensions: Partial<Record<RateLimitDimension, string>>,
  ): OrderedBucket[] {
    const allowed = new Set<RateLimitDimension>([
      ...policy.requiredDimensions,
      ...policy.optionalDimensions,
    ]);
    const buckets: OrderedBucket[] = [];

    for (const dimension of Object.keys(dimensions) as RateLimitDimension[]) {
      if (!allowed.has(dimension)) {
        throw new RateLimitConfigurationError(
          `policy ${policy.id} does not accept dimension ${dimension}`,
        );
      }
    }
    for (const dimension of policy.requiredDimensions) {
      const key = dimensions[dimension];
      if (typeof key !== 'string' || key.length === 0) {
        throw new RateLimitConfigurationError(
          `policy ${policy.id} requires dimension ${dimension}`,
        );
      }
    }
    for (const dimension of allowed) {
      const key = dimensions[dimension];
      if (key === undefined) continue;
      if (!KEY_PATTERN.test(key)) {
        throw new RateLimitConfigurationError(
          `invalid bucket key for dimension ${dimension}`,
        );
      }
      const limit = limitForDimension(policy, dimension);
      buckets.push({
        dimension,
        key,
        capacityMilli: toMilliTokens(limit.capacityTokens),
        refillMilli: toMilliTokens(limit.refillPerSecond),
      });
    }
    // Orden determinista de locks: dimensión y clave. Dos adquisiciones que
    // comparten buckets siempre los toman en el mismo orden.
    buckets.sort((a, b) =>
      a.dimension === b.dimension
        ? a.key.localeCompare(b.key)
        : a.dimension.localeCompare(b.dimension),
    );
    return buckets;
  }
}

/**
 * Configuración técnica del único consumidor habilitado: presupuesto de línea
 * compartido entre mensajería individual y campañas, más una cuota de tenant
 * que impide que un tenant monopolice todas sus líneas.
 *
 * Estas cifras son límites configurados internamente, NO límites oficiales del
 * proveedor: el límite contractual/observado de Meta permanece pendiente de
 * validación. La velocidad de línea usa el valor conservador que ya existía en
 * campañas (5/s) para no aumentar el caudal efectivo.
 */
export function outboundMessagePolicy(input: {
  linePerSecond: number;
  burst?: number;
  tenantPerSecond: number;
  tenantBurst?: number;
}): TokenBucketPolicy {
  return {
    id: 'outbound_message',
    capacityTokens: input.burst ?? input.linePerSecond,
    refillPerSecond: input.linePerSecond,
    costPerAcquisition: 1,
    requiredDimensions: [RATE_LIMIT_DIMENSION.tenant, RATE_LIMIT_DIMENSION.line],
    optionalDimensions: [RATE_LIMIT_DIMENSION.destination],
    dimensionLimits: {
      tenant: {
        capacityTokens: input.tenantBurst ?? input.tenantPerSecond,
        refillPerSecond: input.tenantPerSecond,
      },
    },
  };
}

export { TOKEN_SCALE };
