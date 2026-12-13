/**
 * Semáforo distribuido con leases sobre PostgreSQL (Fase 2.7D).
 *
 * Garantías:
 *  - La capacidad efectiva vive en `concurrency_resources`; todos los procesos
 *    leen la misma fila. Un contador en memoria nunca es la garantía agregada.
 *  - La adquisición multidimensional es atómica: los recursos se bloquean en
 *    orden determinista y una denegación revierte la transacción completa, sin
 *    slots parciales.
 *  - El reloj autoritativo es `clock_timestamp()` de PostgreSQL.
 *  - Cada lease tiene identidad, holder y token de fencing. Renovación y
 *    liberación comprueban token + holder: un worker obsoleto no puede renovar
 *    ni liberar el permiso de otro.
 *  - Un lease vencido es recuperable, pero su expiración NO demuestra que una
 *    solicitud externa haya terminado. El TTL debe ser conservador y una
 *    operación incierta no se libera anticipadamente.
 *  - Si la coordinación falla, se propaga `ConcurrencyCoordinationError`: el
 *    call site falla cerrado, nunca cae a un semáforo local ilimitado.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createStructuredLogger } from '../../utils/structured-logger';
import { prismaLogFields } from '../../utils/prisma-errors';
import {
  CONCURRENCY_RESOURCE,
  ConcurrencyConfigurationError,
  assertConcurrencyKey,
  assertConcurrencyPolicy,
  capacityForResource,
  orderConcurrencyResources,
  type ConcurrencyPolicy,
  type ConcurrencyResourceType,
} from './concurrency-policy';

const log = createStructuredLogger('DistributedSemaphore');
const RECLAIM_BATCH = 500;

export class ConcurrencyCoordinationError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'ConcurrencyCoordinationError';
  }
}

export interface ConcurrencyAcquisitionRequest {
  dimensions: Partial<Record<ConcurrencyResourceType, string>>;
  holderId: string;
  jobKind: string;
  jobId?: string;
  leaseSeconds?: number;
}

export interface ConcurrencyLease {
  id: string;
  token: string;
  holderId: string;
  resourceType: ConcurrencyResourceType;
  resourceKey: string;
  expiresAtMs: number;
}

export type ConcurrencyAcquisitionResult =
  | { admitted: true; leases: ConcurrencyLease[]; acquiredAtMs: number }
  | {
      admitted: false;
      reason: 'capacity_exhausted';
      limitingResource: { resourceType: ConcurrencyResourceType; resourceKey: string };
      retryAfterSeconds: number;
    };

class CapacityDenied extends Error {
  constructor(
    readonly resourceType: ConcurrencyResourceType,
    readonly resourceKey: string,
  ) {
    super('CONCURRENCY_CAPACITY_EXHAUSTED');
    this.name = 'CapacityDenied';
  }
}

interface ResourceRow {
  capacity: number;
}

export class DistributedSemaphore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly policy: ConcurrencyPolicy,
  ) {
    assertConcurrencyPolicy(policy);
  }

  getPolicy(): ConcurrencyPolicy {
    return this.policy;
  }

  /**
   * Adquiere todos los slots requeridos o ninguno. Los recursos se ordenan por
   * (tipo, clave) antes de bloquearse.
   */
  async acquire(
    request: ConcurrencyAcquisitionRequest,
  ): Promise<ConcurrencyAcquisitionResult> {
    if (!request.holderId) {
      throw new ConcurrencyConfigurationError('holderId is required');
    }
    const leaseSeconds = request.leaseSeconds ?? this.policy.leaseSeconds;
    if (!Number.isInteger(leaseSeconds) || leaseSeconds <= 0 || leaseSeconds > 3_600) {
      throw new ConcurrencyConfigurationError('leaseSeconds must be between 1 and 3600');
    }
    const requested = Object.entries(request.dimensions)
      .filter((entry): entry is [ConcurrencyResourceType, string] => typeof entry[1] === 'string')
      .map(([resourceType, resourceKey]) => ({ resourceType, resourceKey }));
    if (requested.length === 0) {
      throw new ConcurrencyConfigurationError('at least one concurrency resource is required');
    }
    for (const resource of requested) {
      assertConcurrencyKey(resource.resourceType, resource.resourceKey);
      capacityForResource(this.policy, resource.resourceType);
    }
    const ordered = orderConcurrencyResources(requested);
    const seen = new Set<string>();
    for (const resource of ordered) {
      const identity = `${resource.resourceType}:${resource.resourceKey}`;
      if (seen.has(identity)) {
        throw new ConcurrencyConfigurationError(`duplicate concurrency resource ${identity}`);
      }
      seen.add(identity);
    }

    try {
      const result = await this.prisma.$transaction(
        async (tx) => {
          const [clock] = await tx.$queryRaw<{ now: Date }[]>`
            SELECT clock_timestamp() AS now
          `;
          const now = clock?.now;
          if (!(now instanceof Date)) {
            throw new Error('PostgreSQL did not return clock_timestamp()');
          }

          const leases: ConcurrencyLease[] = [];
          for (const resource of ordered) {
            const capacity = capacityForResource(this.policy, resource.resourceType);

            await tx.$executeRaw`
              INSERT INTO concurrency_resources
                (resource_type, resource_key, capacity, created_at, updated_at)
              VALUES
                (${resource.resourceType}, ${resource.resourceKey}, ${capacity}, ${now}, ${now})
              ON CONFLICT (resource_type, resource_key) DO NOTHING
            `;
            const [stored] = await tx.$queryRaw<ResourceRow[]>`
              SELECT capacity
              FROM concurrency_resources
              WHERE resource_type = ${resource.resourceType}
                AND resource_key = ${resource.resourceKey}
              FOR UPDATE
            `;
            if (!stored) {
              throw new ConcurrencyCoordinationError('concurrency resource row disappeared');
            }
            const effective = await this.reconcileCapacity(
              tx,
              resource.resourceType,
              resource.resourceKey,
              stored.capacity,
              capacity,
              now,
            );

            // Recuperación acotada: un lease vencido deja de ocupar el slot.
            await tx.$executeRaw`
              DELETE FROM concurrency_leases
              WHERE ctid IN (
                SELECT ctid FROM concurrency_leases
                WHERE resource_type = ${resource.resourceType}
                  AND resource_key = ${resource.resourceKey}
                  AND expires_at <= ${now}
                LIMIT ${RECLAIM_BATCH}
              )
            `;

            const [used] = await tx.$queryRaw<{ count: bigint }[]>`
              SELECT count(*) AS count
              FROM concurrency_leases
              WHERE resource_type = ${resource.resourceType}
                AND resource_key = ${resource.resourceKey}
                AND expires_at > ${now}
            `;
            if (Number(used?.count ?? 0) >= effective) {
              throw new CapacityDenied(resource.resourceType, resource.resourceKey);
            }

            const token = randomUUID();
            const [lease] = await tx.$queryRaw<
              Array<{ id: string; expires_at: Date }>
            >`
              INSERT INTO concurrency_leases
                (resource_type, resource_key, holder_id, holder_token, job_kind,
                 job_id, acquired_at, renewed_at, expires_at)
              VALUES
                (${resource.resourceType}, ${resource.resourceKey}, ${request.holderId},
                 ${token}, ${request.jobKind}, ${request.jobId ?? null}::uuid, ${now}, ${now},
                 ${now}::timestamptz + make_interval(secs => ${leaseSeconds}))
              RETURNING id, expires_at
            `;
            if (!lease) throw new ConcurrencyCoordinationError('lease insert returned no row');
            leases.push({
              id: lease.id,
              token,
              holderId: request.holderId,
              resourceType: resource.resourceType,
              resourceKey: resource.resourceKey,
              expiresAtMs: lease.expires_at.getTime(),
            });
          }
          return { admitted: true as const, leases, acquiredAtMs: now.getTime() };
        },
        { timeout: 10_000 },
      );
      return result;
    } catch (error) {
      if (error instanceof CapacityDenied) {
        log('info', 'concurrency.denied', undefined, {
          resourceType: error.resourceType,
          resourceKey: error.resourceKey,
        });
        return {
          admitted: false,
          reason: 'capacity_exhausted',
          limitingResource: {
            resourceType: error.resourceType,
            resourceKey: error.resourceKey,
          },
          retryAfterSeconds: 1,
        };
      }
      log('error', 'concurrency.coordination_failed', undefined, prismaLogFields(error));
      throw new ConcurrencyCoordinationError('concurrency coordination unavailable', error);
    }
  }

  /**
   * Ajusta la capacidad persistida sin reinicializar leases:
   *  - bajar capacidad es seguro y se aplica de inmediato;
   *  - subirla solo se aplica cuando no hay leases activos (despliegue gradual
   *    sin sobreasignación); si hay operaciones en vuelo se conserva la actual.
   */
  private async reconcileCapacity(
    tx: Pick<PrismaClient, '$queryRaw' | '$executeRaw'>,
    resourceType: ConcurrencyResourceType,
    resourceKey: string,
    stored: number,
    requested: number,
    now: Date,
  ): Promise<number> {
    if (requested === stored) return stored;
    if (requested < stored) {
      await tx.$executeRaw`
        UPDATE concurrency_resources
        SET capacity = ${requested}, updated_at = ${now}
        WHERE resource_type = ${resourceType} AND resource_key = ${resourceKey}
      `;
      log('warn', 'concurrency.capacity_lowered', undefined, {
        resourceType,
        from: stored,
        to: requested,
      });
      return requested;
    }
    const [active] = await tx.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count
      FROM concurrency_leases
      WHERE resource_type = ${resourceType}
        AND resource_key = ${resourceKey}
        AND expires_at > ${now}
    `;
    if (Number(active?.count ?? 0) > 0) {
      log('warn', 'concurrency.capacity_increase_deferred', undefined, {
        resourceType,
        stored,
        requested,
        activeLeases: Number(active?.count ?? 0),
      });
      return stored;
    }
    await tx.$executeRaw`
      UPDATE concurrency_resources
      SET capacity = ${requested}, updated_at = ${now}
      WHERE resource_type = ${resourceType} AND resource_key = ${resourceKey}
    `;
    return requested;
  }

  /**
   * Renueva un lease solo si sigue perteneciendo al holder y no venció.
   * Un token vencido o ajeno se rechaza sin efectos.
   */
  async renew(lease: {
    id: string;
    token: string;
    holderId: string;
    leaseSeconds?: number;
  }): Promise<{ renewed: boolean; expiresAtMs?: number }> {
    const leaseSeconds = lease.leaseSeconds ?? this.policy.leaseSeconds;
    try {
      const rows = await this.prisma.$queryRaw<Array<{ expires_at: Date }>>`
        UPDATE concurrency_leases
        SET renewed_at = clock_timestamp(),
            expires_at = clock_timestamp() + make_interval(secs => ${leaseSeconds})
        WHERE id = ${lease.id}::uuid
          AND holder_token = ${lease.token}
          AND holder_id = ${lease.holderId}
          AND expires_at > clock_timestamp()
        RETURNING expires_at
      `;
      return rows[0]
        ? { renewed: true, expiresAtMs: rows[0].expires_at.getTime() }
        : { renewed: false };
    } catch (error) {
      throw new ConcurrencyCoordinationError('concurrency renewal unavailable', error);
    }
  }

  /**
   * Libera un lease comprobando identidad y token. Una liberación repetida,
   * tardía o con token incorrecto devuelve false y no toca permisos ajenos.
   */
  async release(lease: { id: string; token: string; holderId: string }): Promise<boolean> {
    try {
      const deleted = await this.prisma.$executeRaw`
        DELETE FROM concurrency_leases
        WHERE id = ${lease.id}::uuid
          AND holder_token = ${lease.token}
          AND holder_id = ${lease.holderId}
      `;
      return deleted === 1;
    } catch (error) {
      throw new ConcurrencyCoordinationError('concurrency release unavailable', error);
    }
  }

  /**
   * Liberación best-effort de todos los leases. Un fallo no corrompe estado:
   * el lease restante expira y el slot se recupera. Devuelve cuántos se
   * liberaron para observabilidad.
   */
  async releaseAll(leases: readonly ConcurrencyLease[]): Promise<number> {
    let released = 0;
    for (const lease of leases) {
      try {
        if (await this.release(lease)) released += 1;
      } catch (error) {
        log('error', 'concurrency.release_failed', undefined, {
          resourceType: lease.resourceType,
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
    return released;
  }

  /** true solo si todos los leases siguen vigentes y pertenecen al holder. */
  async areHeld(leases: readonly ConcurrencyLease[]): Promise<boolean> {
    if (leases.length === 0) return true;
    try {
      const ids = Prisma.join(leases.map((lease) => Prisma.sql`${lease.id}::uuid`));
      const tokens = Prisma.join(leases.map((lease) => Prisma.sql`${lease.token}`));
      const [row] = await this.prisma.$queryRaw<{ count: bigint }[]>`
        SELECT count(*) AS count
        FROM concurrency_leases
        WHERE id IN (${ids})
          AND holder_token IN (${tokens})
          AND holder_id = ${leases[0]!.holderId}
          AND expires_at > clock_timestamp()
      `;
      return Number(row?.count ?? 0) === leases.length;
    } catch (error) {
      throw new ConcurrencyCoordinationError('concurrency check unavailable', error);
    }
  }

  /** Limpieza acotada de leases vencidos. No altera la propiedad de ningún job. */
  async pruneExpired(batchSize = RECLAIM_BATCH): Promise<number> {
    const deleted = await this.prisma.$executeRaw`
      DELETE FROM concurrency_leases
      WHERE ctid IN (
        SELECT ctid FROM concurrency_leases
        WHERE expires_at <= clock_timestamp()
        LIMIT ${batchSize}
      )
    `;
    return deleted;
  }
}

/** Dimensiones de una operación outbound privada. */
export function outboundConcurrencyDimensions(input: {
  tenantId: string;
  lineId: string;
  globalKey?: string;
}): Partial<Record<ConcurrencyResourceType, string>> {
  return {
    [CONCURRENCY_RESOURCE.global]: input.globalKey ?? 'outbound',
    [CONCURRENCY_RESOURCE.tenant]: input.tenantId,
    [CONCURRENCY_RESOURCE.line]: input.lineId,
  };
}
