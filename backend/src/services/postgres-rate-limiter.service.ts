/**
 * Rate limiter de ventana fija sobre PostgreSQL.
 *
 * Una fila por (scope, bucketKey, windowStart) en `rate_limit_counters`. La
 * ventana y el TTL se calculan SIEMPRE con `clock_timestamp()` de PostgreSQL:
 * el reloj de cada worker no participa del estado compartido (corrige la parte
 * de SI-11 relativa al reloj y la recarga negativa).
 *
 * Semántica (no es uniforme, y no debe serlo):
 *  - `increment`: cuenta intentos, incluidos los rechazados. Es la semántica
 *    correcta para autenticación, lockout y endpoints públicos: el intento
 *    fallido es precisamente el dato antiabuso que hay que contabilizar.
 *  - `tryConsume`: consume solo si el contador está por debajo del máximo. Un
 *    rechazo no incrementa ni prolonga el bloqueo. Es la semántica correcta
 *    para presupuestos de admisión (anti-spam por destino).
 *
 * Los presupuestos de envío de mensajería/campañas usan `DistributedRateLimiter`
 * (token bucket), no esta ventana.
 */
import type { PrismaClient } from '@prisma/client';

export interface WindowAttempt {
  count: number;
  windowStart: Date;
}

export interface WindowConsumption {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

const DEFAULT_PRUNE_BATCH = 1000;

export class PostgresRateLimiter {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Incrementa el contador de (scope, bucketKey) en la ventana fija actual y
   * devuelve el conteo resultante. Cuenta el intento aunque luego sea
   * rechazado: es un contador de intentos, no un presupuesto.
   */
  async increment(scope: string, bucketKey: string, windowSeconds: number): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limit_counters (scope, bucket_key, window_start, count, updated_at)
      VALUES (
        ${scope},
        ${bucketKey},
        to_timestamp(
          floor(extract(epoch FROM clock_timestamp()) / ${windowSeconds}::numeric)
          * ${windowSeconds}::numeric
        ),
        1,
        clock_timestamp()
      )
      ON CONFLICT (scope, bucket_key, window_start)
      DO UPDATE SET
        count = rate_limit_counters.count + 1,
        updated_at = clock_timestamp()
      RETURNING count
    `;
    if (!row) throw new Error('rate limit counter upsert returned no row');
    return row.count;
  }

  /**
   * Consume una unidad solo si la ventana actual está por debajo de `max`.
   * Un rechazo no modifica el contador ni extiende la ventana.
   */
  async tryConsume(
    scope: string,
    bucketKey: string,
    windowSeconds: number,
    max: number,
  ): Promise<WindowConsumption> {
    const [row] = await this.prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limit_counters (scope, bucket_key, window_start, count, updated_at)
      VALUES (
        ${scope},
        ${bucketKey},
        to_timestamp(
          floor(extract(epoch FROM clock_timestamp()) / ${windowSeconds}::numeric)
          * ${windowSeconds}::numeric
        ),
        1,
        clock_timestamp()
      )
      ON CONFLICT (scope, bucket_key, window_start)
      DO UPDATE SET
        count = rate_limit_counters.count + 1,
        updated_at = clock_timestamp()
      WHERE rate_limit_counters.count < ${max}
      RETURNING count
    `;
    if (row) return { allowed: true, count: row.count, retryAfterSeconds: 0 };
    return {
      allowed: false,
      count: max,
      retryAfterSeconds: await this.remainingSeconds(scope, bucketKey, windowSeconds),
    };
  }

  /**
   * Segundos restantes de la ventana actual según el reloj de PostgreSQL.
   * Solo se consulta al rechazar (una lectura barata, sin lock).
   */
  async remainingSeconds(
    _scope: string,
    _bucketKey: string,
    windowSeconds: number,
  ): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ ttl: number }[]>`
      SELECT GREATEST(
        1,
        CEIL(
          EXTRACT(
            EPOCH FROM (
              to_timestamp(
                (floor(extract(epoch FROM clock_timestamp()) / ${windowSeconds}::numeric) + 1)
                * ${windowSeconds}::numeric
              ) - clock_timestamp()
            )
          )
        )
      )::int AS ttl
    `;
    return row?.ttl ?? 1;
  }

  /**
   * Purguea ventanas expiradas en lotes acotados. La retención debe superar la
   * ventana máxima configurada para no borrar contadores todavía efectivos.
   * Devuelve la cantidad de filas borradas.
   */
  async prune(olderThanHours = 24, batchSize = DEFAULT_PRUNE_BATCH): Promise<number> {
    let total = 0;
    for (;;) {
      const deleted = await this.prisma.$executeRaw`
        DELETE FROM rate_limit_counters
        WHERE ctid IN (
          SELECT ctid FROM rate_limit_counters
          WHERE window_start < clock_timestamp() - make_interval(hours => ${olderThanHours}::int)
          LIMIT ${batchSize}
        )
      `;
      total += deleted;
      if (deleted < batchSize) return total;
    }
  }
}
