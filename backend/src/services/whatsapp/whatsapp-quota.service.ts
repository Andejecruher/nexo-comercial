import { PrismaClient } from '@prisma/client';
import {
  getCurrentTenantId,
  runAsSystem,
  runWithTenant,
} from '../../database/tenant-context';


export class WhatsAppQuotaExhaustedError extends Error {
  readonly nextEligibleAt: Date;
  constructor(nextEligibleAt: Date) {
    super('WhatsApp quota exhausted');
    this.name = 'WhatsAppQuotaExhaustedError';
    this.nextEligibleAt = nextEligibleAt;
  }
}

export interface ReserveParams {
  tenantId: string;
  lineId?: string | null;
  phoneNumberId?: string | null;
  operationType: string;
  operationId: string;
  attemptKey: string;
  recipient?: string | null;
}

export interface ReserveResult {
  allowed: boolean;
  reservationId?: string;
  nextEligibleAt?: Date;
  retryAfterMs?: number;
}

interface DimConfig {
  scope: string;
  bucketKey: string;
  capacity: number;
  rate: number;
}

function envFloat(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export class WhatsAppQuotaService {
  constructor(private readonly prisma: PrismaClient) {}

  private buildDimensions(params: ReserveParams): DimConfig[] {
    const dims: DimConfig[] = [];
    const phone = params.phoneNumberId ?? null;
    const lineRate = envFloat('WHATSAPP_LINE_RATE_PER_SECOND', envFloat('CAMPAIGN_MESSAGES_PER_SECOND', 5));
    const tenantRate = envFloat('WHATSAPP_TENANT_LINE_RATE_PER_SECOND', Math.max(1, lineRate / 2));
    const recipientRate = envFloat('WHATSAPP_RECIPIENT_RATE_PER_SECOND', envFloat('OUTBOUND_RATE_PER_SECOND', 10));

    if (phone) {
      dims.push({
        scope: 'line',
        bucketKey: phone,
        capacity: Math.ceil(lineRate),
        rate: lineRate,
      });
    }
    if (params.tenantId && phone) {
      dims.push({
        scope: 'tenant_line',
        bucketKey: `${params.tenantId}:${phone}`,
        capacity: Math.ceil(tenantRate),
        rate: tenantRate,
      });
    }
    if (params.recipient) {
      dims.push({
        scope: 'recipient',
        bucketKey: params.recipient,
        capacity: Math.ceil(recipientRate),
        rate: recipientRate,
      });
    }
    // Deterministic lock order: line -> tenant_line -> recipient (already in that order).
    return dims;
  }

  async reserve(params: ReserveParams): Promise<ReserveResult> {
    const dims = this.buildDimensions(params);
    if (dims.length === 0) {
      // Nothing to meter; still create a reservation row for traceability? Skip reservation to avoid empty.
      return { allowed: true };
    }

    return this.prisma.$transaction(async (tx) => {
      const nowRows = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
      const now = nowRows[0].now;

      // Ensure rows exist (upsert) and lock them in deterministic order.
      const states: Array<{
        dim: DimConfig;
        tokens: number;
        capacity: number;
        rate: number;
        lastUpdated: Date;
      }> = [];

      let denied = false;
      let nextEligibleAt: Date | undefined;
      let maxRetryMs = 0;

      for (const dim of dims) {
        await tx.$executeRaw`
          INSERT INTO whatsapp_rate_buckets (scope, bucket_key, capacity, refill_rate_per_second, tokens, last_updated)
          VALUES (${dim.scope}, ${dim.bucketKey}, ${dim.capacity}, ${dim.rate}, ${dim.capacity}, ${now})
          ON CONFLICT (scope, bucket_key) DO NOTHING
        `;
        const rows = await tx.$queryRaw<Array<{
          capacity: number;
          refill_rate_per_second: string;
          tokens: string;
          last_updated: Date;
        }>>`
          SELECT capacity, refill_rate_per_second, tokens, last_updated
          FROM whatsapp_rate_buckets
          WHERE scope = ${dim.scope} AND bucket_key = ${dim.bucketKey}
          FOR UPDATE
        `;
        const row = rows[0];
        const capacity = row ? Number(row.capacity) : dim.capacity;
        const rate = row ? Number(row.refill_rate_per_second) : dim.rate;
        const lastUpdated = row ? new Date(row.last_updated) : now;
        const rawTokens = row ? Number(row.tokens) : dim.capacity;
        const elapsedSec = (now.getTime() - lastUpdated.getTime()) / 1000;
        const refilled = Math.min(capacity, rawTokens + elapsedSec * rate);
        const ok = refilled >= 1;
        if (!ok) {
          denied = true;
          const deficit = 1 - refilled;
          const retryMs = Math.ceil((deficit / rate) * 1000);
          if (retryMs > maxRetryMs) maxRetryMs = retryMs;
          const cand = new Date(now.getTime() + retryMs);
          if (!nextEligibleAt || cand > nextEligibleAt) nextEligibleAt = cand;
        }
        states.push({ dim, tokens: refilled, capacity, rate, lastUpdated });
      }

      if (denied) {
        // No writes/decrements; buckets untouched beyond ensured rows.
        return { allowed: false, nextEligibleAt: nextEligibleAt ?? now, retryAfterMs: Math.max(1, maxRetryMs) };
      }

      // Apply decrements and update rows.
      for (const s of states) {
        const newTokens = s.tokens - 1;
        await tx.$executeRaw`
          UPDATE whatsapp_rate_buckets
          SET tokens = ${newTokens},
              last_updated = ${now},
              next_eligible_at = ${new Date(now.getTime() + Math.ceil(1000 / s.rate))}
          WHERE scope = ${s.dim.scope} AND bucket_key = ${s.dim.bucketKey}
        `;
      }

      const inserted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO whatsapp_send_reservations
          (tenant_id, line_id, phone_number_id, operation_type, operation_id, attempt_key, recipient, status, reserved_at)
        VALUES
          (${params.tenantId}::uuid, ${params.lineId ?? null}::uuid, ${params.phoneNumberId ?? null}, ${params.operationType}, ${params.operationId}::uuid, ${params.attemptKey}, ${params.recipient ?? null}, 'reserved', ${now})
        RETURNING id
      `;
      const reservationId = inserted[0].id;

      return { allowed: true, reservationId };
    }, { timeout: 10000 });
  }

  /**
   * Transiciona una reserva acotada al tenant: el tenant activo (o el explícito)
   * manda; solo en workers sin contexto se resuelve desde la fila bajo un
   * `runAsSystem` acotado de solo lectura y la mutación corre con ese tenant.
   * Nunca muta por `id` pelado: un id ajeno no coincide bajo otro tenant.
   */
  private async transitionReservation(
    reservationId: string,
    status: 'consumed' | 'uncertain' | 'released_pre_effect',
    explicitTenantId?: string,
  ): Promise<number> {
    const tenantId = explicitTenantId ?? getCurrentTenantId();
    if (tenantId) {
      const updated = await runWithTenant(tenantId, () =>
        this.prisma.whatsAppSendReservation.updateMany({
          where: { id: reservationId, tenantId, status: 'reserved' },
          data: { status },
        }),
      );
      return updated.count;
    }
    const row = await runAsSystem(
      () =>
        this.prisma.whatsAppSendReservation.findUnique({
          where: { id: reservationId },
          select: { tenantId: true },
        }),
      'whatsapp-quota:resolve-reservation-tenant',
    );
    if (!row) return 0;
    const updated = await runWithTenant(row.tenantId, () =>
      this.prisma.whatsAppSendReservation.updateMany({
        where: { id: reservationId, tenantId: row.tenantId, status: 'reserved' },
        data: { status },
      }),
    );
    return updated.count;
  }

  async consume(reservationId: string): Promise<void> {
    await this.transitionReservation(reservationId, 'consumed');
  }

  async markUncertain(reservationId: string): Promise<void> {
    await this.transitionReservation(reservationId, 'uncertain');
  }

  async releasePreEffect(reservationId: string, params?: ReserveParams): Promise<void> {
    // Conditional status flip to avoid double release.
    const count = await this.transitionReservation(
      reservationId,
      'released_pre_effect',
      params?.tenantId,
    );
    if (count !== 1) return; // already consumed/released/uncertain

    // Return tokens to buckets. Recompute dimensions from provided params or load reservation.
    let p = params;
    if (!p) {
      const tenantId = getCurrentTenantId();
      const row = tenantId
        ? await runWithTenant(tenantId, () =>
            this.prisma.whatsAppSendReservation.findUnique({ where: { id: reservationId } }),
          )
        : await runAsSystem(
            () => this.prisma.whatsAppSendReservation.findUnique({ where: { id: reservationId } }),
            'whatsapp-quota:load-reservation-for-release',
          );
      if (!row) return;
      p = {
        tenantId: row.tenantId,
        lineId: row.lineId,
        phoneNumberId: row.phoneNumberId,
        operationType: row.operationType,
        operationId: row.operationId,
        attemptKey: row.attemptKey,
        recipient: row.recipient,
      };
    }
    const dims = this.buildDimensions(p);
    for (const dim of dims) {
      await this.prisma.$executeRaw`
        UPDATE whatsapp_rate_buckets
        SET tokens = LEAST(capacity, tokens + 1),
            last_updated = clock_timestamp()
        WHERE scope = ${dim.scope} AND bucket_key = ${dim.bucketKey}
      `;
    }
  }
}
