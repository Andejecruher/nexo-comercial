/**
 * Rate limiter con ventana fija sobre PostgreSQL.
 *
 * Reemplaza los contadores INCR/EXPIRE de Redis por filas en `rate_limit_counters`:
 * una fila por (scope, bucketKey, windowStart). El upsert con
 * `count + 1` es atómico en Postgres (INSERT ... ON CONFLICT DO UPDATE),
 * por lo que es seguro usarlo desde múltiples instancias concurrentes.
 */
import type { PrismaClient } from '@prisma/client';
import { assertAdmissionOpen } from '../utils/process-lifecycle';

export class PostgresRateLimiter {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Incrementa el contador de (scope, bucketKey) en la ventana fija actual
   * y devuelve el conteo resultante.
   */
  async increment(scope: string, bucketKey: string, windowSeconds: number): Promise<number> {
    const windowStart = this.windowStart(windowSeconds);
    const { count } = await this.prisma.rateLimitCounter.upsert({
      where: {
        scope_bucketKey_windowStart: { scope, bucketKey, windowStart },
      },
      create: { scope, bucketKey, windowStart, count: 1 },
      update: { count: { increment: 1 } },
      select: { count: true },
    });
    return count;
  }

  /** Segundos restantes de la ventana actual para encabezado/error "intentá nuevamente". */
  remainingSeconds(_scope: string, _bucketKey: string, windowSeconds: number): number {
    const windowStart = this.windowStart(windowSeconds);
    const end = windowStart.getTime() + windowSeconds * 1000;
    return Math.max(1, Math.ceil((end - Date.now()) / 1000));
  }

  /**
   * Purguea buckets viejos de un scope. Devuelve la cantidad de filas borradas.
   * Usa el reloj de la base de datos para evitar desfases de reloj.
   * El cutoff por defecto es 24 h, ampliamente superior a cualquier ventana
   * de rate limit utilizada (máxima ~15 min).
   */
  async prune(scope: string, olderThanHours = 24, limit = 1000): Promise<number> {
    assertAdmissionOpen();
    const rows = await this.prisma.$queryRaw<Array<{ now: Date }>>`
      SELECT clock_timestamp() AS now
    `;
    const now = rows[0].now;
    const cutoff = new Date(now.getTime() - olderThanHours * 3_600_000);
    // Acotar por lote usando una subconsulta para evitar escaneos globales.
    const candidates = await this.prisma.rateLimitCounter.findMany({
      where: { scope, windowStart: { lt: cutoff } },
      select: { scope: true, bucketKey: true, windowStart: true },
      orderBy: { windowStart: 'asc' },
      take: limit,
    });
    if (candidates.length === 0) return 0;
    const deleted = await this.prisma.rateLimitCounter.deleteMany({
      where: {
        OR: candidates.map((c) => ({
          scope: c.scope,
          bucketKey: c.bucketKey,
          windowStart: c.windowStart,
        })),
      },
    });
    return deleted.count;
  }

  /**
   * Purguea contadores viejos de todos los scopes. Acotado por lote.
   * Reutiliza el cutoff de 24 h. Idempotente y seguro para ejecución concurrente.
   */
  async pruneAll(olderThanHours = 24, limit = 1000): Promise<number> {
    assertAdmissionOpen();
    const rows = await this.prisma.$queryRaw<Array<{ now: Date }>>`
      SELECT clock_timestamp() AS now
    `;
    const now = rows[0].now;
    const cutoff = new Date(now.getTime() - olderThanHours * 3_600_000);
    const candidates = await this.prisma.rateLimitCounter.findMany({
      where: { windowStart: { lt: cutoff } },
      select: { scope: true, bucketKey: true, windowStart: true },
      orderBy: { windowStart: 'asc' },
      take: limit,
    });
    if (candidates.length === 0) return 0;
    const deleted = await this.prisma.rateLimitCounter.deleteMany({
      where: {
        OR: candidates.map((c) => ({
          scope: c.scope,
          bucketKey: c.bucketKey,
          windowStart: c.windowStart,
        })),
      },
    });
    return deleted.count;
  }

  private windowStart(windowSeconds: number): Date {
    const now = Date.now();
    const start = Math.floor(now / (windowSeconds * 1000)) * (windowSeconds * 1000);
    return new Date(start);
  }
}