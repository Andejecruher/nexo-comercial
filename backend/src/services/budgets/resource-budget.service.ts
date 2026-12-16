/**
 * Phase 2.8F.2 · Durable resource-budget authority.
 *
 * PostgreSQL is the authority, not a worker counter:
 *  - admission checks `available = limit - consumed - reserved` under a row
 *    lock and a compare-and-set update, so two concurrent reservations cannot
 *    both pass a stale read;
 *  - a multi-unit operation locks periods in a deterministic order and rolls
 *    back every unit when one is denied;
 *  - no transaction stays open while an external provider is invoked (the
 *    caller reserves, closes the transaction, calls, then settles);
 *  - settlement is idempotent and an uncertain hold is never released
 *    automatically;
 *  - the ledger is append-only and the period counters are its projection.
 *
 * There is no price, currency or billing concept here.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  INTERNAL_PROVIDER_ID,
  isResourceBudgetOperation,
  isResourceBudgetUnit,
  toBudgetQuantity,
  type ResourceBudgetOperation,
  type ResourceBudgetUnit,
} from './resource-budget.catalog';

export type ResourceBudgetErrorCode =
  | 'invalid_unit'
  | 'invalid_operation'
  | 'invalid_quantity'
  | 'invalid_identity'
  | 'invalid_evidence'
  | 'policy_missing'
  | 'policy_disabled'
  | 'insufficient_budget'
  | 'incompatible_replay'
  | 'reservation_not_found'
  | 'reservation_conflict'
  | 'release_not_justified'
  | 'reconciliation_required'
  | 'projection_diverged';

export class ResourceBudgetError extends Error {
  constructor(
    readonly code: ResourceBudgetErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ResourceBudgetError';
  }
}

export interface BudgetUnitRequest {
  unit: ResourceBudgetUnit;
  quantity: bigint | number;
}

export interface ReserveBudgetInput {
  tenantId: string;
  providerId?: string;
  operation: ResourceBudgetOperation;
  logicalRequestId: string;
  attemptOrdinal: number;
  requestHash: string;
  deadlineAt: Date;
  units: readonly BudgetUnitRequest[];
  actor: string;
  correlationId?: string;
  evidence?: Record<string, unknown>;
}

export interface ReserveBudgetResult {
  reservationIds: string[];
  periodIds: string[];
  replayed: boolean;
}

export type BudgetSettlementOutcome = 'settled' | 'released' | 'uncertain';

export interface SettleBudgetInput {
  tenantId: string;
  reservationId: string;
  outcome: BudgetSettlementOutcome;
  confirmedQuantity?: bigint | number;
  actor: string;
  reason?: string;
  evidence?: Record<string, unknown>;
}

export interface SettleBudgetResult {
  status: 'settled' | 'released' | 'uncertain';
  replayed: boolean;
  overage: bigint;
}

/** One atomic settlement of every reservation belonging to one attempt. */
export interface SettleBudgetBatchInput {
  tenantId: string;
  actor: string;
  entries: readonly {
    reservationId: string;
    outcome: BudgetSettlementOutcome;
    confirmedQuantity?: bigint | number;
    reason: string;
    evidence: Record<string, unknown>;
  }[];
}

/** Shared validation for single and batch settlement. */
function normalizeSettlement(input: SettleBudgetInput): {
  confirmed: bigint | null;
  evidence: Record<string, unknown>;
} {
  uuidParameter(input.tenantId);
  uuidParameter(input.reservationId);
  const evidence = boundedEvidence(input.evidence);
  let confirmed: bigint | null = null;
  if (input.outcome === 'settled') {
    if (input.confirmedQuantity === undefined) {
      throw new ResourceBudgetError('invalid_quantity', 'settled requires confirmedQuantity');
    }
    try {
      confirmed = toBudgetQuantityOrZero(input.confirmedQuantity);
    } catch {
      throw new ResourceBudgetError('invalid_quantity', 'confirmedQuantity is invalid');
    }
    assertSettlementEvidence(evidence);
  } else if (input.outcome === 'released') {
    assertReleaseEvidence(evidence);
  } else {
    assertUncertainEvidence(evidence);
  }
  return { confirmed, evidence };
}

export interface BudgetStatusDto {
  kind: 'configured' | 'policy_missing' | 'policy_disabled';
  providerId: string;
  operation: string;
  unit: ResourceBudgetUnit;
  periodStart?: string;
  periodEnd?: string;
  policyVersion?: number;
  limit?: string;
  reserved?: string;
  consumed?: string;
  uncertain?: string;
  overage?: string;
  available?: string;
  availableIsNegative?: boolean;
}

export interface ProjectionCheck {
  periodId: string;
  matches: boolean;
  stored: {
    reserved: bigint;
    consumed: bigint;
    uncertain: bigint;
    overage: bigint;
  };
  projected: {
    reserved: bigint;
    consumed: bigint;
    uncertain: bigint;
    overage: bigint;
  };
}

interface PolicyRow {
  id: string;
  providerId: string | null;
  operation: string;
  unit: ResourceBudgetUnit;
  periodKind: 'daily' | 'monthly';
  limitAmount: bigint;
  version: number;
}

interface PeriodRow {
  id: string;
  policyId: string;
  policyVersion: number;
  limitAmount: bigint;
  reservedAmount: bigint;
  consumedAmount: bigint;
  uncertainAmount: bigint;
  overageAmount: bigint;
}

interface ReservationRow {
  id: string;
  periodId: string;
  unit: ResourceBudgetUnit;
  policyVersion: number;
  requestHash: string;
  logicalRequestId: string;
  attemptOrdinal: number;
  correlationId: string | null;
  reservedQuantity: bigint;
  settledQuantity: bigint | null;
  status: 'reserved' | 'settled' | 'released' | 'uncertain';
}

const RELEASE_EVIDENCE_KINDS = ['not_invoked', 'confirmed_zero', 'authorized_resolution'] as const;
const SETTLEMENT_EVIDENCE_SOURCES = [
  'provider_reported',
  'local_verified',
  'estimated',
] as const;
const UNCERTAIN_EVIDENCE_KINDS = ['timeout', 'crash_after_send', 'unknown'] as const;
const FORBIDDEN_EVIDENCE_KEYS = new Set([
  'prompt',
  'secret',
  'token',
  'authorization',
  'cookie',
  'password',
  'apikey',
  'headers',
  'documenttext',
  'responsebody',
]);

class ReservationRace extends Error {}

function uuidParameter(value: string): string {
  // The cast in SQL is the final authority; this only rejects obvious garbage
  // before a round-trip.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new ResourceBudgetError('invalid_identity', 'tenant or reservation id is not a UUID');
  }
  return value;
}

function normalizeReserve(input: ReserveBudgetInput): {
  tenantId: string;
  providerId: string;
  operation: ResourceBudgetOperation;
  logicalRequestId: string;
  attemptOrdinal: number;
  requestHash: string;
  deadlineAt: Date;
  actor: string;
  correlationId?: string;
  evidence: Record<string, unknown>;
  units: Array<{ unit: ResourceBudgetUnit; quantity: bigint }>;
} {
  if (!isResourceBudgetOperation(input.operation)) {
    throw new ResourceBudgetError('invalid_operation', 'operation is not in the closed catalogue');
  }
  if (!/^[0-9a-f]{64}$/.test(input.requestHash)) {
    throw new ResourceBudgetError('invalid_identity', 'requestHash must be a sha256 hex digest');
  }
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(input.logicalRequestId)) {
    throw new ResourceBudgetError('invalid_identity', 'logicalRequestId has an invalid shape');
  }
  if (
    !Number.isInteger(input.attemptOrdinal) ||
    input.attemptOrdinal < 1 ||
    input.attemptOrdinal > 1_000_000
  ) {
    throw new ResourceBudgetError('invalid_identity', 'attemptOrdinal is out of range');
  }
  if (!(input.deadlineAt instanceof Date) || Number.isNaN(input.deadlineAt.getTime())) {
    throw new ResourceBudgetError('invalid_identity', 'deadlineAt must be a valid date');
  }
  if (!/^[A-Za-z0-9._:@-]{1,128}$/.test(input.actor)) {
    throw new ResourceBudgetError('invalid_identity', 'actor has an invalid shape');
  }
  if (input.correlationId !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(input.correlationId)) {
    throw new ResourceBudgetError('invalid_identity', 'correlationId has an invalid shape');
  }
  if (input.units.length === 0) {
    throw new ResourceBudgetError('invalid_unit', 'at least one budget unit is required');
  }
  const seen = new Set<string>();
  const units = input.units.map((entry) => {
    if (!isResourceBudgetUnit(entry.unit)) {
      throw new ResourceBudgetError('invalid_unit', 'unit is not in the closed catalogue');
    }
    if (seen.has(entry.unit)) {
      throw new ResourceBudgetError('invalid_unit', `duplicate unit ${entry.unit}`);
    }
    seen.add(entry.unit);
    let quantity: bigint;
    try {
      quantity = toBudgetQuantity(entry.quantity);
    } catch {
      throw new ResourceBudgetError('invalid_quantity', 'quantity must be a positive safe integer');
    }
    return { unit: entry.unit, quantity };
  });
  const providerId = input.providerId ?? INTERNAL_PROVIDER_ID;
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(providerId)) {
    throw new ResourceBudgetError('invalid_identity', 'providerId has an invalid shape');
  }
  return {
    tenantId: uuidParameter(input.tenantId),
    providerId,
    operation: input.operation,
    logicalRequestId: input.logicalRequestId,
    attemptOrdinal: input.attemptOrdinal,
    requestHash: input.requestHash,
    deadlineAt: input.deadlineAt,
    actor: input.actor,
    ...(input.correlationId ? { correlationId: input.correlationId } : {}),
    evidence: boundedEvidence(input.evidence),
    units,
  };
}

/** Bounded, allowlist-oriented evidence: no prompts, secrets or headers. */
function boundedEvidence(evidence: Record<string, unknown> | undefined): Record<string, unknown> {
  const value = evidence ?? {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_EVIDENCE_KEYS.has(key.toLowerCase())) {
      throw new ResourceBudgetError('invalid_evidence', `evidence key ${key} is not allowed`);
    }
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new ResourceBudgetError('invalid_evidence', 'evidence is not JSON serializable');
  }
  if (serialized.length > 4096) {
    throw new ResourceBudgetError('invalid_evidence', 'evidence exceeds the bounded size');
  }
  return value;
}

function periodWindow(
  now: Date,
  kind: 'daily' | 'monthly',
): { start: Date; end: Date } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const day = now.getUTCDate();
  if (kind === 'daily') {
    const start = new Date(Date.UTC(year, month, day));
    return { start, end: new Date(start.getTime() + 86_400_000) };
  }
  return { start: new Date(Date.UTC(year, month, 1)), end: new Date(Date.UTC(year, month + 1, 1)) };
}

function assertReleaseEvidence(evidence: Record<string, unknown>): void {
  const kind = evidence.kind;
  if (
    typeof kind !== 'string' ||
    !(RELEASE_EVIDENCE_KINDS as readonly string[]).includes(kind)
  ) {
    throw new ResourceBudgetError(
      'release_not_justified',
      'release requires evidence that the operation did not execute or that consumption is known',
    );
  }
  if (
    typeof evidence.reference !== 'string' ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(evidence.reference)
  ) {
    throw new ResourceBudgetError('release_not_justified', 'release evidence needs a reference');
  }
}

function assertSettlementEvidence(evidence: Record<string, unknown>): void {
  const source = evidence.source;
  if (
    typeof source !== 'string' ||
    !(SETTLEMENT_EVIDENCE_SOURCES as readonly string[]).includes(source)
  ) {
    throw new ResourceBudgetError(
      'invalid_evidence',
      'settlement evidence must declare provider_reported, local_verified or estimated',
    );
  }
}

function assertUncertainEvidence(evidence: Record<string, unknown>): void {
  const kind = evidence.kind;
  if (
    typeof kind !== 'string' ||
    !(UNCERTAIN_EVIDENCE_KINDS as readonly string[]).includes(kind)
  ) {
    throw new ResourceBudgetError(
      'invalid_evidence',
      'uncertain requires timeout, crash_after_send or unknown evidence',
    );
  }
}

export class ResourceBudgetService {
  constructor(private readonly prisma: PrismaClient) {}

  /** Durable all-or-nothing hold. Throws instead of silently continuing. */
  async reserve(input: ReserveBudgetInput): Promise<ReserveBudgetResult> {
    const normalized = normalizeReserve(input);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.reserveOnce(normalized);
      } catch (error) {
        // A concurrent replay won the unique identity: retry once so it can be
        // recognized as a compatible replay instead of double-reserving.
        if (error instanceof ReservationRace && attempt === 0) continue;
        throw error;
      }
    }
    throw new ResourceBudgetError('reservation_conflict', 'reservation race was not resolved');
  }

  private reserveOnce(input: ReturnType<typeof normalizeReserve>): Promise<ReserveBudgetResult> {
    return this.prisma.$transaction(
      async (tx) => {
        const [clock] = await tx.$queryRaw<Array<{ now: Date }>>(
          Prisma.sql`SELECT clock_timestamp() AS now`,
        );
        if (!clock?.now) throw new Error('PostgreSQL did not return clock_timestamp()');
        const now = clock.now;

        const unitList = input.units.map((entry) => entry.unit);
        const existing = await tx.$queryRaw<
          Array<{ id: string; unit: ResourceBudgetUnit; requestHash: string; periodId: string }>
        >(Prisma.sql`
          SELECT id, unit, request_hash AS "requestHash", period_id AS "periodId"
          FROM usage_reservations
          WHERE tenant_id = ${input.tenantId}::uuid
            AND provider_id = ${input.providerId}
            AND operation = ${input.operation}
            AND logical_request_id = ${input.logicalRequestId}
            AND attempt_ordinal = ${input.attemptOrdinal}
            AND unit IN (${Prisma.join(
              unitList.map((unit) => Prisma.sql`${unit}::resource_budget_unit`),
            )})
          ORDER BY unit
        `);
        if (existing.length > 0) {
          const sameHash = existing.every((row) => row.requestHash === input.requestHash);
          if (existing.length === unitList.length && sameHash) {
            const byUnit = new Map(existing.map((row) => [row.unit, row]));
            return {
              reservationIds: input.units.map((entry) => byUnit.get(entry.unit)!.id),
              periodIds: input.units.map((entry) => byUnit.get(entry.unit)!.periodId),
              replayed: true,
            };
          }
          throw new ResourceBudgetError(
            'incompatible_replay',
            'a reservation exists for this identity with different evidence or incomplete units',
          );
        }

        const resolved = new Map<
          ResourceBudgetUnit,
          { policy: PolicyRow; window: { start: Date; end: Date } }
        >();
        for (const entry of input.units) {
          const policy = await this.resolvePolicy(tx, input, entry.unit, now);
          resolved.set(entry.unit, {
            policy,
            window: periodWindow(now, policy.periodKind),
          });
        }

        // Deterministic lock order: unit name. No two operations can hold the
        // same pair of period rows in opposite order.
        const ordered = [...input.units].sort((a, b) => a.unit.localeCompare(b.unit));
        const periods = new Map<ResourceBudgetUnit, PeriodRow>();
        for (const entry of ordered) {
          const { policy, window } = resolved.get(entry.unit)!;
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO resource_budget_periods
              (id, tenant_id, policy_id, policy_version, provider_id, operation, unit,
               period_start, period_end, limit_amount, created_at, updated_at)
            VALUES
              (gen_random_uuid(), ${input.tenantId}::uuid, ${policy.id}::uuid, ${policy.version},
               ${input.providerId}, ${input.operation}, ${entry.unit}::resource_budget_unit,
               ${window.start}, ${window.end}, ${policy.limitAmount},
               clock_timestamp(), clock_timestamp())
            ON CONFLICT (tenant_id, provider_id, operation, unit, period_start) DO NOTHING
          `);
          const [locked] = await tx.$queryRaw<PeriodRow[]>(Prisma.sql`
            SELECT id, policy_id AS "policyId", policy_version AS "policyVersion",
                   limit_amount AS "limitAmount", reserved_amount AS "reservedAmount",
                   consumed_amount AS "consumedAmount", uncertain_amount AS "uncertainAmount",
                   overage_amount AS "overageAmount"
            FROM resource_budget_periods
            WHERE tenant_id = ${input.tenantId}::uuid
              AND provider_id = ${input.providerId}
              AND operation = ${input.operation}
              AND unit = ${entry.unit}::resource_budget_unit
              AND period_start = ${window.start}
            FOR UPDATE
          `);
          if (!locked) throw new Error('resource budget period disappeared under lock');
          periods.set(entry.unit, locked);
        }

        // Publish a newer policy version on the same period only when it is the
        // same policy row. A different policy never shares or splits a period,
        // so a limit change cannot create a second allowance.
        for (const entry of ordered) {
          const period = periods.get(entry.unit)!;
          const { policy } = resolved.get(entry.unit)!;
          if (period.policyId === policy.id && period.policyVersion < policy.version) {
            await tx.$executeRaw(Prisma.sql`
              UPDATE resource_budget_periods
              SET policy_version = ${policy.version},
                  limit_amount = ${policy.limitAmount},
                  revision = revision + 1,
                  updated_at = clock_timestamp()
              WHERE id = ${period.id}::uuid
                AND policy_id = ${policy.id}::uuid
                AND policy_version < ${policy.version}
            `);
            period.policyVersion = policy.version;
            period.limitAmount = policy.limitAmount;
          }
        }

        for (const entry of ordered) {
          const period = periods.get(entry.unit)!;
          if (period.limitAmount - period.consumedAmount - period.reservedAmount < entry.quantity) {
            throw new ResourceBudgetError('insufficient_budget', 'budget capacity exhausted', {
              unit: entry.unit,
            });
          }
        }

        for (const entry of ordered) {
          const period = periods.get(entry.unit)!;
          const updated = await tx.$executeRaw(Prisma.sql`
            UPDATE resource_budget_periods
            SET reserved_amount = reserved_amount + ${entry.quantity},
                revision = revision + 1,
                updated_at = clock_timestamp()
            WHERE id = ${period.id}::uuid
              AND reserved_amount + consumed_amount + ${entry.quantity} <= limit_amount
          `);
          if (updated !== 1) {
            throw new ResourceBudgetError('insufficient_budget', 'budget capacity exhausted', {
              unit: entry.unit,
            });
          }
        }

        const reservationIds: string[] = [];
        const periodIds: string[] = [];
        for (const entry of input.units) {
          const period = periods.get(entry.unit)!;
          const [created] = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            INSERT INTO usage_reservations
              (id, tenant_id, period_id, provider_id, operation, logical_request_id,
               attempt_ordinal, unit, policy_version, request_hash, reserved_quantity,
               status, correlation_id, deadline_at, evidence, created_by, created_at, updated_at)
            VALUES
              (gen_random_uuid(), ${input.tenantId}::uuid, ${period.id}::uuid,
               ${input.providerId}, ${input.operation}, ${input.logicalRequestId},
               ${input.attemptOrdinal}, ${entry.unit}::resource_budget_unit,
               ${period.policyVersion}, ${input.requestHash}, ${entry.quantity},
               'reserved', ${input.correlationId ?? null}, ${input.deadlineAt},
               ${JSON.stringify(input.evidence)}::jsonb, ${input.actor},
               clock_timestamp(), clock_timestamp())
            ON CONFLICT (tenant_id, provider_id, operation, logical_request_id, attempt_ordinal, unit)
            DO NOTHING
            RETURNING id
          `);
          if (!created) throw new ReservationRace();
          reservationIds.push(created.id);
          periodIds.push(period.id);
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO usage_ledger_events
              (id, tenant_id, reservation_id, event_kind, unit, quantity, reserved_delta,
               consumed_delta, uncertain_delta, overage_delta, policy_version,
               logical_request_id, attempt_ordinal, request_hash, actor, reason,
               correlation_id, evidence, created_at)
            VALUES
              (gen_random_uuid(), ${input.tenantId}::uuid, ${created.id}::uuid,
               'reservation_created', ${entry.unit}::resource_budget_unit, ${entry.quantity},
               ${entry.quantity}, 0, 0, 0, ${period.policyVersion},
               ${input.logicalRequestId}, ${input.attemptOrdinal}, ${input.requestHash},
               ${input.actor}, 'reserved', ${input.correlationId ?? null},
               ${JSON.stringify(input.evidence)}::jsonb, clock_timestamp())
          `);
        }
        return { reservationIds, periodIds, replayed: false };
      },
      { timeout: 15_000 },
    );
  }

  private async resolvePolicy(
    tx: Prisma.TransactionClient,
    input: { tenantId: string; providerId: string; operation: ResourceBudgetOperation },
    unit: ResourceBudgetUnit,
    now: Date,
  ): Promise<PolicyRow> {
    const [policy] = await tx.$queryRaw<PolicyRow[]>(Prisma.sql`
      SELECT id, provider_id AS "providerId", operation, unit,
             period_kind AS "periodKind", limit_amount AS "limitAmount", version
      FROM resource_budget_policies
      WHERE tenant_id = ${input.tenantId}::uuid
        AND operation = ${input.operation}
        AND unit = ${unit}::resource_budget_unit
        AND (provider_id IS NULL OR provider_id = ${input.providerId})
        AND status = 'active'
        AND effective_from <= ${now}
        AND (effective_until IS NULL OR effective_until > ${now})
      ORDER BY (provider_id = ${input.providerId}) DESC NULLS LAST, version DESC, effective_from DESC
      LIMIT 1
    `);
    if (policy) return policy;
    const [anyPolicy] = await tx.$queryRaw<Array<{ status: string }>>(Prisma.sql`
      SELECT status FROM resource_budget_policies
      WHERE tenant_id = ${input.tenantId}::uuid
        AND operation = ${input.operation}
        AND unit = ${unit}::resource_budget_unit
        AND (provider_id IS NULL OR provider_id = ${input.providerId})
      ORDER BY version DESC
      LIMIT 1
    `);
    throw new ResourceBudgetError(
      anyPolicy ? 'policy_disabled' : 'policy_missing',
      anyPolicy
        ? 'the only resource budget policy for this dimension is not active'
        : 'no resource budget policy exists for this dimension',
    );
  }

  /** Settle, release or mark uncertain. Repeated compatible calls are replays. */
  async settle(input: SettleBudgetInput): Promise<SettleBudgetResult> {
    const { confirmed, evidence } = normalizeSettlement(input);
    return this.prisma.$transaction(
      (tx) => this.settleWithin(tx, input, confirmed, evidence),
      { timeout: 15_000 },
    );
  }

  /**
   * Phase 2.8F.5.4.1 - settles every reservation of ONE attempt in a single
   * transaction. Either every decision (settled / released / uncertain)
   * commits or none does; there is no half-settled attempt.
   */
  async settleBatch(input: SettleBudgetBatchInput): Promise<{ replayed: boolean }> {
    if (input.entries.length === 0) {
      throw new ResourceBudgetError('invalid_quantity', 'settleBatch requires at least one entry');
    }
    const normalized = input.entries.map((entry) =>
      normalizeSettlement({
        tenantId: input.tenantId,
        reservationId: entry.reservationId,
        outcome: entry.outcome,
        ...(entry.confirmedQuantity === undefined
          ? {}
          : { confirmedQuantity: entry.confirmedQuantity }),
        actor: input.actor,
        reason: entry.reason,
        evidence: entry.evidence,
      }),
    );
    return this.prisma.$transaction(
      async (tx) => {
        let replayed = true;
        for (let index = 0; index < input.entries.length; index += 1) {
          const entry = input.entries[index]!;
          const outcome = await this.settleWithin(
            tx,
            {
              tenantId: input.tenantId,
              reservationId: entry.reservationId,
              outcome: entry.outcome,
              ...(entry.confirmedQuantity === undefined
                ? {}
                : { confirmedQuantity: entry.confirmedQuantity }),
              actor: input.actor,
              reason: entry.reason,
              evidence: entry.evidence,
            },
            normalized[index]!.confirmed,
            normalized[index]!.evidence,
          );
          if (!outcome.replayed) replayed = false;
        }
        return { replayed };
      },
      { timeout: 15_000 },
    );
  }

  private async settleWithin(
    tx: Prisma.TransactionClient,
    input: SettleBudgetInput,
    confirmed: bigint | null,
    evidence: Record<string, unknown>,
  ): Promise<SettleBudgetResult> {
    {
      const tenantId = uuidParameter(input.tenantId);
      const reservationId = uuidParameter(input.reservationId);
        const [reservation] = await tx.$queryRaw<ReservationRow[]>(Prisma.sql`
          SELECT id, period_id AS "periodId", unit, policy_version AS "policyVersion",
                 request_hash AS "requestHash", logical_request_id AS "logicalRequestId",
                 attempt_ordinal AS "attemptOrdinal", correlation_id AS "correlationId",
                 reserved_quantity AS "reservedQuantity", settled_quantity AS "settledQuantity",
                 status
          FROM usage_reservations
          WHERE tenant_id = ${tenantId}::uuid AND id = ${reservationId}::uuid
        `);
        if (!reservation) {
          throw new ResourceBudgetError('reservation_not_found', 'reservation not found');
        }

        // Lock order is always period -> reservation, matching reserve (which
        // locks periods before inserting a reservation).
        const [period] = await tx.$queryRaw<PeriodRow[]>(Prisma.sql`
          SELECT id, policy_id AS "policyId", policy_version AS "policyVersion",
                 limit_amount AS "limitAmount", reserved_amount AS "reservedAmount",
                 consumed_amount AS "consumedAmount", uncertain_amount AS "uncertainAmount",
                 overage_amount AS "overageAmount"
          FROM resource_budget_periods
          WHERE tenant_id = ${tenantId}::uuid AND id = ${reservation.periodId}::uuid
          FOR UPDATE
        `);
        if (!period) {
          throw new ResourceBudgetError('projection_diverged', 'reservation period is missing');
        }
        const [locked] = await tx.$queryRaw<ReservationRow[]>(Prisma.sql`
          SELECT id, period_id AS "periodId", unit, policy_version AS "policyVersion",
                 request_hash AS "requestHash", logical_request_id AS "logicalRequestId",
                 attempt_ordinal AS "attemptOrdinal", correlation_id AS "correlationId",
                 reserved_quantity AS "reservedQuantity", settled_quantity AS "settledQuantity",
                 status
          FROM usage_reservations
          WHERE tenant_id = ${tenantId}::uuid AND id = ${reservationId}::uuid
          FOR UPDATE
        `);
        if (!locked) {
          throw new ResourceBudgetError('reservation_not_found', 'reservation not found');
        }

        const replay = replayOutcome(locked, input.outcome, confirmed);
        if (replay) return replay;

        const held = locked.reservedQuantity;
        const evidenceJson = JSON.stringify(evidence);
        if (input.outcome === 'settled') {
          const settled = confirmed!;
          const overage = settled > held ? settled - held : 0n;
          const updated = await tx.$executeRaw(Prisma.sql`
            UPDATE resource_budget_periods
            SET reserved_amount = reserved_amount - ${held},
                consumed_amount = consumed_amount + ${settled},
                overage_amount = overage_amount + ${overage},
                revision = revision + 1,
                updated_at = clock_timestamp()
            WHERE id = ${period.id}::uuid AND reserved_amount >= ${held}
          `);
          if (updated !== 1) {
            throw new ResourceBudgetError(
              'projection_diverged',
              'period does not hold the reservation quantity',
            );
          }
          await insertLedgerEvent(tx, {
            tenantId,
            reservation: locked,
            eventKind: 'usage_settled',
            quantity: settled,
            reservedDelta: -held,
            consumedDelta: settled,
            uncertainDelta: 0n,
            overageDelta: overage,
            actor: input.actor,
            reason: input.reason ?? 'settled',
            evidence: evidenceJson,
          });
          if (overage > 0n) {
            await insertLedgerEvent(tx, {
              tenantId,
              reservation: locked,
              eventKind: 'overage_recorded',
              quantity: overage,
              reservedDelta: 0n,
              consumedDelta: 0n,
              uncertainDelta: 0n,
              overageDelta: overage,
              actor: input.actor,
              reason: 'provider_reported_overage',
              evidence: evidenceJson,
            });
          }
          const changed = await tx.$executeRaw(Prisma.sql`
            UPDATE usage_reservations
            SET status = 'settled', settled_quantity = ${settled},
                evidence = ${evidenceJson}::jsonb, settled_at = clock_timestamp(),
                updated_at = clock_timestamp()
            WHERE tenant_id = ${tenantId}::uuid AND id = ${reservationId}::uuid
              AND status = 'reserved'
          `);
          if (changed !== 1) throw new ResourceBudgetError('reservation_conflict', 'concurrent settlement');
          return { status: 'settled' as const, replayed: false, overage };
        }

        if (input.outcome === 'released') {
          const updated = await tx.$executeRaw(Prisma.sql`
            UPDATE resource_budget_periods
            SET reserved_amount = reserved_amount - ${held},
                revision = revision + 1,
                updated_at = clock_timestamp()
            WHERE id = ${period.id}::uuid AND reserved_amount >= ${held}
          `);
          if (updated !== 1) {
            throw new ResourceBudgetError(
              'projection_diverged',
              'period does not hold the reservation quantity',
            );
          }
          await insertLedgerEvent(tx, {
            tenantId,
            reservation: locked,
            eventKind: 'reservation_released',
            quantity: held,
            reservedDelta: -held,
            consumedDelta: 0n,
            uncertainDelta: 0n,
            overageDelta: 0n,
            actor: input.actor,
            reason: input.reason ?? 'released',
            evidence: evidenceJson,
          });
          const changed = await tx.$executeRaw(Prisma.sql`
            UPDATE usage_reservations
            SET status = 'released', settled_quantity = NULL,
                evidence = ${evidenceJson}::jsonb, settled_at = clock_timestamp(),
                updated_at = clock_timestamp()
            WHERE tenant_id = ${tenantId}::uuid AND id = ${reservationId}::uuid
              AND status = 'reserved'
          `);
          if (changed !== 1) throw new ResourceBudgetError('reservation_conflict', 'concurrent release');
          return { status: 'released' as const, replayed: false, overage: 0n };
        }

        const updated = await tx.$executeRaw(Prisma.sql`
          UPDATE resource_budget_periods
          SET uncertain_amount = uncertain_amount + ${held},
              revision = revision + 1,
              updated_at = clock_timestamp()
          WHERE id = ${period.id}::uuid
        `);
        if (updated !== 1) {
          throw new ResourceBudgetError('projection_diverged', 'period disappeared');
        }
        await insertLedgerEvent(tx, {
          tenantId,
          reservation: locked,
          eventKind: 'usage_uncertain',
          quantity: held,
          reservedDelta: 0n,
          consumedDelta: 0n,
          uncertainDelta: held,
          overageDelta: 0n,
          actor: input.actor,
          reason: input.reason ?? 'uncertain',
          evidence: evidenceJson,
        });
        const changed = await tx.$executeRaw(Prisma.sql`
          UPDATE usage_reservations
          SET status = 'uncertain', settled_quantity = NULL,
              evidence = ${evidenceJson}::jsonb, settled_at = clock_timestamp(),
              updated_at = clock_timestamp()
          WHERE tenant_id = ${tenantId}::uuid AND id = ${reservationId}::uuid
            AND status = 'reserved'
        `);
        if (changed !== 1) throw new ResourceBudgetError('reservation_conflict', 'concurrent uncertainty');
        return { status: 'uncertain' as const, replayed: false, overage: 0n };
    }
  }

  /** Tenant-scoped read model. It never returns another tenant's row. */
  async readStatus(input: {
    tenantId: string;
    providerId?: string;
    operation: ResourceBudgetOperation;
    unit: ResourceBudgetUnit;
  }): Promise<BudgetStatusDto> {
    const tenantId = uuidParameter(input.tenantId);
    const providerId = input.providerId ?? INTERNAL_PROVIDER_ID;
    if (!isResourceBudgetOperation(input.operation) || !isResourceBudgetUnit(input.unit)) {
      throw new ResourceBudgetError('invalid_unit', 'operation or unit is not in the catalogue');
    }
    const [clock] = await this.prisma.$queryRaw<Array<{ now: Date }>>(
      Prisma.sql`SELECT clock_timestamp() AS now`,
    );
    const now = clock!.now;
    const [policy] = await this.prisma.$queryRaw<PolicyRow[]>(Prisma.sql`
      SELECT id, provider_id AS "providerId", operation, unit,
             period_kind AS "periodKind", limit_amount AS "limitAmount", version
      FROM resource_budget_policies
      WHERE tenant_id = ${tenantId}::uuid
        AND operation = ${input.operation}
        AND unit = ${input.unit}::resource_budget_unit
        AND (provider_id IS NULL OR provider_id = ${providerId})
        AND status = 'active'
        AND effective_from <= ${now}
        AND (effective_until IS NULL OR effective_until > ${now})
      ORDER BY (provider_id = ${providerId}) DESC NULLS LAST, version DESC, effective_from DESC
      LIMIT 1
    `);
    if (!policy) {
      const [anyPolicy] = await this.prisma.$queryRaw<Array<{ status: string }>>(Prisma.sql`
        SELECT status FROM resource_budget_policies
        WHERE tenant_id = ${tenantId}::uuid
          AND operation = ${input.operation}
          AND unit = ${input.unit}::resource_budget_unit
          AND (provider_id IS NULL OR provider_id = ${providerId})
        ORDER BY version DESC LIMIT 1
      `);
      return {
        kind: anyPolicy ? 'policy_disabled' : 'policy_missing',
        providerId,
        operation: input.operation,
        unit: input.unit,
      };
    }
    const window = periodWindow(now, policy.periodKind);
    const [period] = await this.prisma.$queryRaw<PeriodRow[]>(Prisma.sql`
      SELECT id, policy_id AS "policyId", policy_version AS "policyVersion",
             limit_amount AS "limitAmount", reserved_amount AS "reservedAmount",
             consumed_amount AS "consumedAmount", uncertain_amount AS "uncertainAmount",
             overage_amount AS "overageAmount"
      FROM resource_budget_periods
      WHERE tenant_id = ${tenantId}::uuid
        AND provider_id = ${providerId}
        AND operation = ${input.operation}
        AND unit = ${input.unit}::resource_budget_unit
        AND period_start = ${window.start}
    `);
    const limit = period?.limitAmount ?? policy.limitAmount;
    const reserved = period?.reservedAmount ?? 0n;
    const consumed = period?.consumedAmount ?? 0n;
    const uncertain = period?.uncertainAmount ?? 0n;
    const overage = period?.overageAmount ?? 0n;
    const available = limit - consumed - reserved;
    return {
      kind: 'configured',
      providerId,
      operation: input.operation,
      unit: input.unit,
      periodStart: window.start.toISOString(),
      periodEnd: window.end.toISOString(),
      policyVersion: period?.policyVersion ?? policy.version,
      limit: limit.toString(),
      reserved: reserved.toString(),
      consumed: consumed.toString(),
      uncertain: uncertain.toString(),
      overage: overage.toString(),
      available: available.toString(),
      availableIsNegative: available < 0n,
    };
  }

  /**
   * Rebuilds the period projection from the append-only ledger (read-only) and
   * compares it with the stored counters. A mismatch is an incident, never a
   * silent repair.
   */
  async checkPeriodProjection(tenantId: string, periodId: string): Promise<ProjectionCheck> {
    const [period] = await this.prisma.$queryRaw<PeriodRow[]>(Prisma.sql`
      SELECT id, policy_id AS "policyId", policy_version AS "policyVersion",
             limit_amount AS "limitAmount", reserved_amount AS "reservedAmount",
             consumed_amount AS "consumedAmount", uncertain_amount AS "uncertainAmount",
             overage_amount AS "overageAmount"
      FROM resource_budget_periods
      WHERE tenant_id = ${uuidParameter(tenantId)}::uuid AND id = ${uuidParameter(periodId)}::uuid
    `);
    if (!period) throw new ResourceBudgetError('reservation_not_found', 'period not found');
    const [projected] = await this.prisma.$queryRaw<
      Array<{ reserved: bigint; consumed: bigint; uncertain: bigint; overage: bigint }>
    >(Prisma.sql`
      SELECT COALESCE(sum(e.reserved_delta), 0)::bigint AS reserved,
             COALESCE(sum(e.consumed_delta), 0)::bigint AS consumed,
             COALESCE(sum(e.uncertain_delta), 0)::bigint AS uncertain,
             COALESCE(sum(e.overage_delta), 0)::bigint AS overage
      FROM usage_ledger_events e
      JOIN usage_reservations r
        ON r.tenant_id = e.tenant_id AND r.id = e.reservation_id
      WHERE e.tenant_id = ${uuidParameter(tenantId)}::uuid
        AND r.period_id = ${uuidParameter(periodId)}::uuid
    `);
    const stored = {
      reserved: period.reservedAmount,
      consumed: period.consumedAmount,
      uncertain: period.uncertainAmount,
      overage: period.overageAmount,
    };
    const rebuilt = {
      reserved: projected?.reserved ?? 0n,
      consumed: projected?.consumed ?? 0n,
      uncertain: projected?.uncertain ?? 0n,
      overage: projected?.overage ?? 0n,
    };
    return {
      periodId: period.id,
      matches:
        stored.reserved === rebuilt.reserved &&
        stored.consumed === rebuilt.consumed &&
        stored.uncertain === rebuilt.uncertain &&
        stored.overage === rebuilt.overage,
      stored,
      projected: rebuilt,
    };
  }
}

function toBudgetQuantityOrZero(value: bigint | number): bigint {
  if (value === 0 || value === 0n) return 0n;
  return toBudgetQuantity(value);
}

function replayOutcome(
  reservation: ReservationRow,
  outcome: BudgetSettlementOutcome,
  confirmed: bigint | null,
): SettleBudgetResult | null {
  if (reservation.status === 'settled') {
    if (outcome === 'settled' && confirmed !== null && reservation.settledQuantity === confirmed) {
      return { status: 'settled', replayed: true, overage: 0n };
    }
    throw new ResourceBudgetError('reservation_conflict', 'reservation is already settled');
  }
  if (reservation.status === 'released') {
    if (outcome === 'released') return { status: 'released', replayed: true, overage: 0n };
    throw new ResourceBudgetError('reservation_conflict', 'reservation is already released');
  }
  if (reservation.status === 'uncertain') {
    if (outcome === 'uncertain') return { status: 'uncertain', replayed: true, overage: 0n };
    throw new ResourceBudgetError(
      'reconciliation_required',
      'an uncertain reservation is resolved only by Phase 2.8F.4 reconciliation',
    );
  }
  return null;
}

async function insertLedgerEvent(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    reservation: ReservationRow;
    eventKind:
      | 'usage_settled'
      | 'reservation_released'
      | 'usage_uncertain'
      | 'overage_recorded';
    quantity: bigint;
    reservedDelta: bigint;
    consumedDelta: bigint;
    uncertainDelta: bigint;
    overageDelta: bigint;
    actor: string;
    reason: string;
    evidence: string;
  },
): Promise<void> {
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO usage_ledger_events
      (id, tenant_id, reservation_id, event_kind, unit, quantity, reserved_delta,
       consumed_delta, uncertain_delta, overage_delta, policy_version,
       logical_request_id, attempt_ordinal, request_hash, actor, reason,
       correlation_id, evidence, created_at)
    VALUES
      (gen_random_uuid(), ${input.tenantId}::uuid, ${input.reservation.id}::uuid,
       ${input.eventKind}::usage_ledger_event_kind,
       ${input.reservation.unit}::resource_budget_unit, ${input.quantity},
       ${input.reservedDelta}, ${input.consumedDelta}, ${input.uncertainDelta},
       ${input.overageDelta}, ${input.reservation.policyVersion},
       ${input.reservation.logicalRequestId}, ${input.reservation.attemptOrdinal},
       ${input.reservation.requestHash}, ${input.actor}, ${input.reason},
       ${input.reservation.correlationId}, ${input.evidence}::jsonb, clock_timestamp())
  `);
}

// ── Phase 2.8F.4 · authorized reconciliation of an uncertain hold ───────────

export type ReconciliationSettlementOutcome = 'settled' | 'released';

export interface ResolveUncertainBudgetInput {
  tenantId: string;
  reservationId: string;
  outcome: ReconciliationSettlementOutcome;
  confirmedQuantity?: bigint | number;
  actor: string;
  reason: string;
  /** Decided reconciliation that proves this exact resolution. */
  reconciliationId: string;
  reconciliationOutcome: 'confirmed_executed' | 'confirmed_not_executed';
}

export interface ResolveUncertainBudgetResult {
  status: ReconciliationSettlementOutcome;
  replayed: boolean;
  overage: bigint;
}

function normalizeResolveUncertain(input: ResolveUncertainBudgetInput): {
  tenantId: string;
  reservationId: string;
  reconciliationId: string;
  outcome: ReconciliationSettlementOutcome;
  confirmed: bigint;
  actor: string;
  reason: string;
  reconciliationOutcome: 'confirmed_executed' | 'confirmed_not_executed';
} {
  const tenantId = uuidParameter(input.tenantId);
  const reservationId = uuidParameter(input.reservationId);
  const reconciliationId = uuidParameter(input.reconciliationId);
  if (
    !/^[A-Za-z0-9._:@-]{1,128}$/.test(input.actor) ||
    !/^[A-Za-z0-9._:-]{1,100}$/.test(input.reason)
  ) {
    throw new ResourceBudgetError('invalid_identity', 'actor or reason has an invalid shape');
  }
  if (!['settled', 'released'].includes(input.outcome)) {
    throw new ResourceBudgetError('invalid_quantity', 'outcome must be settled or released');
  }
  if (
    (input.outcome === 'settled' && input.reconciliationOutcome !== 'confirmed_executed') ||
    (input.outcome === 'released' && input.reconciliationOutcome !== 'confirmed_not_executed')
  ) {
    throw new ResourceBudgetError(
      'reconciliation_required',
      'the settlement outcome does not match the reconciliation decision',
    );
  }
  if (input.outcome === 'settled') {
    if (input.confirmedQuantity === undefined) {
      throw new ResourceBudgetError('invalid_quantity', 'settled requires confirmedQuantity');
    }
    let confirmed: bigint;
    try {
      confirmed = toBudgetQuantityOrZero(input.confirmedQuantity);
    } catch {
      throw new ResourceBudgetError('invalid_quantity', 'confirmedQuantity is invalid');
    }
    return {
      tenantId,
      reservationId,
      reconciliationId,
      outcome: 'settled',
      confirmed,
      actor: input.actor,
      reason: input.reason,
      reconciliationOutcome: input.reconciliationOutcome,
    };
  }
  return {
    tenantId,
    reservationId,
    reconciliationId,
    outcome: 'released',
    confirmed: 0n,
    actor: input.actor,
    reason: input.reason,
    reconciliationOutcome: input.reconciliationOutcome,
  };
}

/**
 * Resolves ONE uncertain reservation from an explicit reconciliation decision.
 *
 * It is called inside the reconciliation transaction so decision, evidence,
 * settlement rows, ledger and reservation status commit together. The database
 * independently proves the settlement exists and is decisive; this function
 * cannot release or settle an uncertain hold on its own.
 */
export async function resolveUncertainWithin(
  tx: Prisma.TransactionClient,
  input: ResolveUncertainBudgetInput,
): Promise<ResolveUncertainBudgetResult> {
  const normalized = normalizeResolveUncertain(input);
  const selection = Prisma.sql`
    SELECT id, period_id AS "periodId", unit, policy_version AS "policyVersion",
           request_hash AS "requestHash", logical_request_id AS "logicalRequestId",
           attempt_ordinal AS "attemptOrdinal", correlation_id AS "correlationId",
           reserved_quantity AS "reservedQuantity", settled_quantity AS "settledQuantity",
           status
    FROM usage_reservations
    WHERE tenant_id = ${normalized.tenantId}::uuid AND id = ${normalized.reservationId}::uuid
  `;
  const [reservation] = await tx.$queryRaw<ReservationRow[]>(selection);
  if (!reservation) {
    throw new ResourceBudgetError('reservation_not_found', 'reservation not found');
  }

  // Same lock order as reserve/settle: period first, then reservation.
  const [period] = await tx.$queryRaw<PeriodRow[]>(Prisma.sql`
    SELECT id, policy_id AS "policyId", policy_version AS "policyVersion",
           limit_amount AS "limitAmount", reserved_amount AS "reservedAmount",
           consumed_amount AS "consumedAmount", uncertain_amount AS "uncertainAmount",
           overage_amount AS "overageAmount"
    FROM resource_budget_periods
    WHERE tenant_id = ${normalized.tenantId}::uuid AND id = ${reservation.periodId}::uuid
    FOR UPDATE
  `);
  if (!period) {
    throw new ResourceBudgetError('projection_diverged', 'reservation period is missing');
  }
  const [locked] = await tx.$queryRaw<ReservationRow[]>(Prisma.sql`
    SELECT id, period_id AS "periodId", unit, policy_version AS "policyVersion",
           request_hash AS "requestHash", logical_request_id AS "logicalRequestId",
           attempt_ordinal AS "attemptOrdinal", correlation_id AS "correlationId",
           reserved_quantity AS "reservedQuantity", settled_quantity AS "settledQuantity",
           status
    FROM usage_reservations
    WHERE tenant_id = ${normalized.tenantId}::uuid AND id = ${normalized.reservationId}::uuid
    FOR UPDATE
  `);
  if (!locked) {
    throw new ResourceBudgetError('reservation_not_found', 'reservation not found');
  }

  if (locked.status === 'settled') {
    if (normalized.outcome === 'settled' && locked.settledQuantity === normalized.confirmed) {
      return { status: 'settled', replayed: true, overage: 0n };
    }
    throw new ResourceBudgetError('reservation_conflict', 'reservation is already settled');
  }
  if (locked.status === 'released') {
    if (normalized.outcome === 'released') return { status: 'released', replayed: true, overage: 0n };
    throw new ResourceBudgetError('reservation_conflict', 'reservation is already released');
  }
  if (locked.status !== 'uncertain') {
    throw new ResourceBudgetError(
      'reconciliation_required',
      'only an uncertain reservation can be reconciled',
    );
  }

  const held = locked.reservedQuantity;
  const settled = normalized.outcome === 'settled' ? normalized.confirmed : 0n;
  const overage = settled > held ? settled - held : 0n;
  const evidenceJson = JSON.stringify({
    reconciliationId: normalized.reconciliationId,
    reconciliationOutcome: normalized.reconciliationOutcome,
    source: 'reconciliation',
  });

  const updated = await tx.$executeRaw(Prisma.sql`
    UPDATE resource_budget_periods
    SET reserved_amount = reserved_amount - ${held},
        uncertain_amount = uncertain_amount - ${held},
        consumed_amount = consumed_amount + ${settled},
        overage_amount = overage_amount + ${overage},
        revision = revision + 1,
        updated_at = clock_timestamp()
    WHERE id = ${period.id}::uuid
      AND reserved_amount >= ${held}
      AND uncertain_amount >= ${held}
  `);
  if (updated !== 1) {
    throw new ResourceBudgetError(
      'projection_diverged',
      'period does not hold the uncertain reservation quantity',
    );
  }

  await insertLedgerEvent(tx, {
    tenantId: normalized.tenantId,
    reservation: locked,
    eventKind: normalized.outcome === 'settled' ? 'usage_settled' : 'reservation_released',
    quantity: normalized.outcome === 'settled' ? settled : held,
    reservedDelta: -held,
    consumedDelta: settled,
    uncertainDelta: -held,
    overageDelta: overage,
    actor: normalized.actor,
    reason: normalized.reason,
    evidence: evidenceJson,
  });
  if (overage > 0n) {
    await insertLedgerEvent(tx, {
      tenantId: normalized.tenantId,
      reservation: locked,
      eventKind: 'overage_recorded',
      quantity: overage,
      reservedDelta: 0n,
      consumedDelta: 0n,
      uncertainDelta: 0n,
      overageDelta: overage,
      actor: normalized.actor,
      reason: 'reconciliation_reported_overage',
      evidence: evidenceJson,
    });
  }

  const changed = await tx.$executeRaw(Prisma.sql`
    UPDATE usage_reservations
    SET status = ${normalized.outcome}::usage_reservation_status,
        settled_quantity = ${normalized.outcome === 'settled' ? settled : null},
        evidence = ${evidenceJson}::jsonb,
        settled_at = clock_timestamp(),
        updated_at = clock_timestamp()
    WHERE tenant_id = ${normalized.tenantId}::uuid AND id = ${normalized.reservationId}::uuid
      AND status = 'uncertain'
  `);
  if (changed !== 1) {
    throw new ResourceBudgetError('reservation_conflict', 'concurrent reconciliation');
  }
  return { status: normalized.outcome, replayed: false, overage };
}

/**
 * Standalone entry point used by tests and by any caller that owns its own
 * transaction boundary. The reconciliation service uses `resolveUncertainWithin`.
 */
export async function resolveUncertainReservation(
  prisma: PrismaClient,
  input: ResolveUncertainBudgetInput,
): Promise<ResolveUncertainBudgetResult> {
  try {
    return await prisma.$transaction((tx) => resolveUncertainWithin(tx, input), {
      timeout: 15_000,
    });
  } catch (error) {
    throw mapReconciliationPersistenceError(error);
  }
}

function mapReconciliationPersistenceError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : '';
  if (/authorized reconciliation|settlement/i.test(message)) {
    return new ResourceBudgetError(
      'reconciliation_required',
      'the uncertain reservation requires an authorized reconciliation settlement',
    );
  }
  return error;
}
