/**
 * Selección equitativa de trabajo outbound por tenant (Fase 2.7D).
 *
 * Garantía comprobable: entre lotes y entre workers, los tenants con trabajo
 * elegible se atienden en round-robin guiado por
 * `tenant_work_scheduler.last_served_at`. Dentro de un lote, la primera ronda
 * sirve una intención por tenant, la segunda la segunda, etc.
 *
 * Un tenant se omite (no se queda sin turno) cuando otro worker tiene su lock
 * de scheduling (try-lock, nunca espera) o cuando su backoff acotado
 * `deferred_until` está vigente por rate limit o concurrencia agotada.
 *
 * La elegibilidad se evalúa sobre filas que pueden ejecutarse: `failed` respeta
 * `nextRetryAt`, un lease `sending` vencido es recuperable y un tenant sin
 * trabajo no participa. El claim atómico posterior sigue arbitrando la
 * propiedad final.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { TenantWorkScheduler } from './tenant-work-scheduler.service';
import { WORK_CLASS } from './work-class';

export interface FairSelectionOptions {
  batchSize: number;
  /** Límite de tenants considerados por ronda (default: batchSize). */
  maxTenants?: number;
  /** Lease de la fila outbox `sending` antes de considerarla recuperable. */
  outboxLeaseMs: number;
  maxRetries: number;
}

export interface FairSelectionRow {
  id: string;
  tenantId: string;
  tenantPosition: number;
}

export async function selectFairTenantWork(
  prisma: PrismaClient,
  scheduler: TenantWorkScheduler,
  options: FairSelectionOptions,
): Promise<FairSelectionRow[]> {
  const batchSize = Math.max(1, options.batchSize);
  const maxTenants = Math.max(1, options.maxTenants ?? batchSize);
  const leaseSeconds = Math.max(1, Math.ceil(options.outboxLeaseMs / 1000));

  return prisma.$transaction(async (tx) => {
    const selected = await tx.$queryRaw<FairSelectionRow[]>(Prisma.sql`
      WITH eligible AS (
        SELECT oe.id, oe.tenant_id, oe.created_at
        FROM outbox_events oe
        JOIN tenants tn ON tn.id = oe.tenant_id AND tn.status = 'active'
        WHERE oe.tenant_id IS NOT NULL
          AND (
            oe.status = 'pending'
            OR (
              oe.status = 'failed'
              AND oe.retry_count <= ${options.maxRetries}
              AND (oe.next_retry_at IS NULL OR oe.next_retry_at <= clock_timestamp())
            )
            OR (
              oe.status = 'sending'
              AND (
                oe.locked_at IS NULL
                OR oe.locked_at <= clock_timestamp() - make_interval(secs => ${leaseSeconds})
              )
            )
          )
      ),
      tenant_candidates AS (
        SELECT DISTINCT e.tenant_id,
               COALESCE(s.last_served_at, '-infinity'::timestamptz) AS last_served_at
        FROM eligible e
        LEFT JOIN tenant_work_scheduler s
          ON s.tenant_id = e.tenant_id AND s.work_class = ${WORK_CLASS.outbox}
        WHERE s.deferred_until IS NULL OR s.deferred_until <= clock_timestamp()
      ),
      available_tenants AS (
        SELECT tc.tenant_id,
               (row_number() OVER (ORDER BY tc.last_served_at, tc.tenant_id))::int AS tenant_position
        FROM tenant_candidates tc
        -- Try-lock transaccional: un tenant en selección por otro worker se
        -- omite en esta ronda; nunca se espera por él. El lock sigue siendo
        -- por tenant (no por clase): sólo serializa a los workers del outbox
        -- sobre el mismo tenant y no participa del sesgo del cursor. Las
        -- demás clases usan SKIP LOCKED sobre sus propias filas.
        WHERE pg_try_advisory_xact_lock(
          hashtextextended('tenant-schedule:' || tc.tenant_id::text, 0)
        )
        ORDER BY tc.last_served_at, tc.tenant_id
        LIMIT ${maxTenants}
      ),
      ranked AS (
        SELECT e.id, e.tenant_id, at.tenant_position,
               row_number() OVER (
                 PARTITION BY e.tenant_id
                 ORDER BY e.created_at, e.id
               ) AS tenant_rank
        FROM eligible e
        JOIN available_tenants at ON at.tenant_id = e.tenant_id
      )
      SELECT id, tenant_id AS "tenantId", tenant_position AS "tenantPosition"
      FROM ranked
      ORDER BY tenant_rank, tenant_position, id
      LIMIT ${batchSize}
    `);

    // El cursor avanza solo por tenants efectivamente seleccionados. Un tenant
    // sin trabajo o salteado conserva su timestamp anterior y queda primero en
    // la ronda siguiente.
    const orderedTenants = [...selected]
      .sort((a, b) => a.tenantPosition - b.tenantPosition)
      .map((row) => row.tenantId);
    await scheduler.markServed(orderedTenants, WORK_CLASS.outbox, tx);
    return selected;
  });
}
