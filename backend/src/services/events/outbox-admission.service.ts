/**
 * Admisión atómica de intenciones outbound por tenant (Fase 2.7D).
 *
 * La profundidad de cola NO se guarda en un contador duplicado: se deriva de
 * `outbox_events` dentro de la misma transacción que crea la intención, bajo un
 * advisory lock por tenant. Dos productores concurrentes no pueden superar el
 * límite con un `count` seguido de `create` sin coordinación, y un rollback no
 * consume capacidad permanente porque no hay contador que reparar.
 *
 * Estados que cuentan como pendientes: `pending`, `failed` (incluye
 * diferimientos por rate limit/concurrencia) y `sending` (en vuelo).
 * Estados que liberan capacidad: `sent`, `dead_lettered`, `cancelled` y
 * `uncertain` (cuarentena: no se reenvía automáticamente, no es cola activa).
 *
 * Un trabajo aceptado nunca se elimina para liberar capacidad.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { createStructuredLogger } from '../../utils/structured-logger';

const log = createStructuredLogger('OutboxAdmission');

export const OUTBOX_PENDING_STATUSES = ['pending', 'failed', 'sending'] as const;

export class OutboxQueueSaturatedError extends Error {
  readonly code = 'OUTBOUND_QUEUE_SATURATED';
  readonly retryAfterSeconds = 30;

  constructor(
    readonly tenantId: string,
    readonly pending: number,
    readonly limit: number,
  ) {
    super('Outbound queue is saturated for this tenant');
    this.name = 'OutboxQueueSaturatedError';
  }
}

type AdmissionClient = {
  $executeRaw: PrismaClient['$executeRaw'];
  $queryRaw: PrismaClient['$queryRaw'];
};

export class OutboxAdmissionService {
  readonly limit: number;

  constructor(
    private readonly prisma: PrismaClient,
    options: { limit: number },
  ) {
    if (!Number.isInteger(options.limit) || options.limit <= 0 || options.limit > 1_000_000) {
      throw new Error('outbox admission limit must be an integer between 1 and 1000000');
    }
    this.limit = options.limit;
  }

  /**
   * Debe invocarse dentro de la transacción que crea la intención. Lanza
   * `OutboxQueueSaturatedError` si el tenant ya alcanzó el límite; la
   * transacción del productor se revierte completa.
   */
  async assertTenantCapacity(tx: AdmissionClient, tenantId: string): Promise<number> {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`outbox-admission:${tenantId}`}, 0)
      )
    `;
    const pending = await this.countPending(tx, tenantId);
    if (pending >= this.limit) {
      log('info', 'outbox.admission_rejected', undefined, {
        tenantId,
        pending,
        limit: this.limit,
      });
      throw new OutboxQueueSaturatedError(tenantId, pending, this.limit);
    }
    return pending;
  }

  /** Profundidad actual sin lock (observabilidad, no decide admisión). */
  async queueDepth(tenantId: string): Promise<number> {
    return this.countPending(this.prisma, tenantId);
  }

  private async countPending(client: AdmissionClient, tenantId: string): Promise<number> {
    const statuses = Prisma.join(
      OUTBOX_PENDING_STATUSES.map((status) => Prisma.sql`${status}`),
    );
    const [row] = await client.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count
      FROM outbox_events
      WHERE tenant_id = ${tenantId}::uuid
        AND status::text IN (${statuses})
    `;
    return Number(row?.count ?? 0);
  }
}
