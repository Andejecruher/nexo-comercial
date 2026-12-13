/**
 * Cursor durable de scheduling por tenant (Fase 2.7D).
 *
 * Es un cursor de round-robin, no un contador de trabajo: `last_served_at`
 * indica a quién se atendió por última vez para que la siguiente ronda empiece
 * por otro tenant. `deferred_until` es un backoff acotado cuando el tenant no
 * puede ejecutar (rate limit o concurrencia agotada); nunca oculta ni elimina
 * trabajo, y expira solo.
 *
 * Todas las escrituras usan el reloj de PostgreSQL. El estado se puede perder
 * sin perder trabajo: la selección vuelve a un orden estable (NULLS FIRST) y el
 * outbox sigue siendo la fuente durable.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { createStructuredLogger } from '../../utils/structured-logger';

const log = createStructuredLogger('TenantWorkScheduler');

export class TenantWorkScheduler {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Registra que los tenants fueron atendidos. Se escalonan los timestamps
   * según el orden de servicio para conservar la rotación: si todos recibieran
   * el mismo instante, el desempate por UUID favorecería siempre al mismo.
   */
  async markServed(
    tenantIds: readonly string[],
    client: Pick<Prisma.TransactionClient, '$executeRaw'> = this.prisma,
  ): Promise<void> {
    if (tenantIds.length === 0) return;
    // Se conserva el orden recibido (orden de servicio del lote) y se
    // escalonan 1 ms por posición para que la rotación no dependa del UUID.
    const unique = [...new Set(tenantIds)];
    const values = Prisma.join(
      unique.map(
        (tenantId, position) => Prisma.sql`(${tenantId}::uuid, ${position}::int)`,
      ),
    );
    await client.$executeRaw`
      INSERT INTO tenant_work_scheduler
        (tenant_id, last_served_at, created_at, updated_at)
      SELECT
        served.tenant_id,
        clock_timestamp() + make_interval(secs => served.position * 0.001),
        clock_timestamp(),
        clock_timestamp()
      FROM (VALUES ${values}) AS served(tenant_id, position)
      ON CONFLICT (tenant_id) DO UPDATE
      SET last_served_at = EXCLUDED.last_served_at,
          updated_at = EXCLUDED.updated_at
    `;
  }

  /**
   * Difiera un tenant con un backoff acotado. Nunca reduce un diferimiento ya
   * vigente (GREATEST): dos workers no pueden acortar mutuamente la espera.
   */
  async deferTenant(tenantId: string, seconds: number, reason: string): Promise<void> {
    const bounded = Math.min(300, Math.max(1, Math.ceil(seconds)));
    await this.prisma.$executeRaw`
      INSERT INTO tenant_work_scheduler
        (tenant_id, deferred_until, last_defer_reason, created_at, updated_at)
      VALUES
        (${tenantId}::uuid,
         clock_timestamp() + make_interval(secs => ${bounded}),
         ${reason.slice(0, 100)},
         clock_timestamp(),
         clock_timestamp())
      ON CONFLICT (tenant_id) DO UPDATE
      SET deferred_until = GREATEST(
            COALESCE(tenant_work_scheduler.deferred_until, to_timestamp(0)),
            EXCLUDED.deferred_until
          ),
          last_defer_reason = EXCLUDED.last_defer_reason,
          updated_at = EXCLUDED.updated_at
    `;
    log('debug', 'scheduler.tenant_deferred', undefined, {
      tenantId,
      seconds: bounded,
      reason,
    });
  }
}
