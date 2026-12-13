/**
 * Mantenimiento de contadores de rate limiting (SI-06, alcance 2.7C).
 *
 * Reglas:
 *  - Ventanas (`rate_limit_counters`): se eliminan solo ventanas más viejas que
 *    la retención configurada, en lotes acotados. La retención debe superar la
 *    ventana máxima en uso.
 *  - Buckets (`rate_limit_buckets`): un bucket solo es elegible si su estado
 *    efectivo equivale a uno nuevo completamente recargado (tokens disponibles
 *    >= capacidad) y está inactivo desde hace la retención configurada. El
 *    borrado es condicional a `tokens` y `updated_at` observados: si una
 *    adquisición concurrente lo modificó, no se borra.
 *  - Nunca se reinicializa un presupuesto consumido mediante borrado prematuro.
 */
import type { PrismaClient } from '@prisma/client';
import { createStructuredLogger } from '../../utils/structured-logger';
import { availableMilliTokens, limitForDimension, toMilliTokens } from './rate-limit-policy';
import type { RateLimitDimension, TokenBucketPolicy } from './rate-limit-policy';

const log = createStructuredLogger('RateLimitMaintenance');

export interface RateLimitMaintenanceOptions {
  counterRetentionHours: number;
  bucketRetentionHours: number;
  batchSize: number;
}

interface BucketCandidate {
  policy: string;
  dimension: string;
  bucket_key: string;
  tokens: number;
  updated_at: Date;
}

export class RateLimitMaintenanceService {
  private readonly policies: ReadonlyMap<string, TokenBucketPolicy>;

  constructor(
    private readonly prisma: PrismaClient,
    policies: readonly TokenBucketPolicy[],
    private readonly options: RateLimitMaintenanceOptions,
  ) {
    this.policies = new Map(policies.map((policy) => [policy.id, policy]));
  }

  /** Elimina ventanas expiradas en lotes. Devuelve filas borradas. */
  async pruneCounters(): Promise<number> {
    let total = 0;
    for (;;) {
      const deleted = await this.prisma.$executeRaw`
        DELETE FROM rate_limit_counters
        WHERE ctid IN (
          SELECT ctid FROM rate_limit_counters
          WHERE window_start <
            clock_timestamp() - make_interval(hours => ${this.options.counterRetentionHours}::int)
          LIMIT ${this.options.batchSize}
        )
      `;
      total += deleted;
      if (deleted < this.options.batchSize) break;
    }
    if (total > 0) log('info', 'rate_limit.counters_pruned', undefined, { deleted: total });
    return total;
  }

  /** Elimina buckets totalmente recargados e inactivos. Devuelve filas borradas. */
  async pruneBuckets(): Promise<number> {
    let total = 0;
    for (;;) {
      const candidates = await this.prisma.$queryRaw<BucketCandidate[]>`
        SELECT policy, dimension, bucket_key, tokens, updated_at
        FROM rate_limit_buckets
        WHERE updated_at <
          clock_timestamp() - make_interval(hours => ${this.options.bucketRetentionHours}::int)
        ORDER BY updated_at
        LIMIT ${this.options.batchSize}
      `;
      if (candidates.length === 0) break;

      const [clock] = await this.prisma.$queryRaw<{ now: Date }[]>`
        SELECT clock_timestamp() AS now
      `;
      const nowMs = clock?.now?.getTime() ?? 0;
      let deletedInBatch = 0;

      for (const candidate of candidates) {
        const policy = this.policies.get(candidate.policy);
        // Una política desconocida (config vieja) nunca se borra: no podemos
        // demostrar que el bucket esté completamente recargado.
        if (!policy) continue;
        const limit = limitForDimension(policy, candidate.dimension as RateLimitDimension);
        const capacityMilli = toMilliTokens(limit.capacityTokens);
        const available = availableMilliTokens({
          storedMilli: candidate.tokens,
          updatedAtMs: candidate.updated_at.getTime(),
          nowMs,
          capacityMilli,
          refillMilliPerSecond: toMilliTokens(limit.refillPerSecond),
        });
        if (available < capacityMilli) continue;

        const deleted = await this.prisma.$executeRaw`
          DELETE FROM rate_limit_buckets
          WHERE policy = ${candidate.policy}
            AND dimension = ${candidate.dimension}
            AND bucket_key = ${candidate.bucket_key}
            AND tokens = ${candidate.tokens}
            AND date_trunc('milliseconds', updated_at) =
              date_trunc('milliseconds', ${candidate.updated_at}::timestamptz)
        `;
        deletedInBatch += deleted;
      }

      total += deletedInBatch;
      // Si nada fue elegible, el resto de la cola tampoco lo será: cortamos
      // para no escanear indefinidamente buckets activos.
      if (deletedInBatch === 0 || candidates.length < this.options.batchSize) break;
    }
    if (total > 0) log('info', 'rate_limit.buckets_pruned', undefined, { deleted: total });
    return total;
  }

  async run(): Promise<{ counters: number; buckets: number }> {
    const counters = await this.pruneCounters();
    const buckets = await this.pruneBuckets();
    return { counters, buckets };
  }
}
