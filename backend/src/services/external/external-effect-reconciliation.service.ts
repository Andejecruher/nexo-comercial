import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { AppError } from '../../utils/app-error';
import type { TenantContext } from '../tenants/tenant-context.service';
import {
  EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS,
  evaluateReconciliationEvidence,
  reconciliationPolicyFor,
  sha256Hex,
  type ReconciliationEvidenceSource,
  type ReconciliationOutcome,
} from './external-approval-reconciliation.policy';
import { resolveUncertainWithin } from '../budgets/resource-budget.service';

/**
 * Phase 2.8F.4 - authorized, evidence-bound reconciliation of one uncertain
 * external effect.
 *
 * The service never re-executes, re-sends, compensates or reactivates an
 * effect. It records a decision about an existing `uncertain` binding and, only
 * when the decision is decisive and the consumption is known, resolves the
 * exact budget reservations inside the same transaction. The binding keeps its
 * original `uncertain` status: uncertainty is preserved as history.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const EVIDENCE_KEY_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;

const EVIDENCE_SOURCES: readonly ReconciliationEvidenceSource[] = [
  'provider_status_response',
  'provider_receipt',
  'local_checkpoint',
  'operator_attestation',
  'unavailable',
];
const OUTCOMES: readonly ReconciliationOutcome[] = [
  'confirmed_executed',
  'confirmed_not_executed',
  'insufficient_evidence',
  'contradictory_evidence',
];
const DECISIVE: readonly ReconciliationOutcome[] = [
  'confirmed_executed',
  'confirmed_not_executed',
];

/** Closed allowlist for evidence detail values; no secret can be stored. */
const DETAIL_KEYS = new Set([
  'httpStatus',
  'providerStatus',
  'providerReference',
  'checkpoint',
  'duplicate',
  'messageId',
  'latencyMs',
  'note',
]);

export interface AttachEvidenceDto {
  evidenceKey: string;
  source: ReconciliationEvidenceSource;
  reference?: string;
  payloadDigest?: string;
  observedAt: string;
  reason?: string;
  detail?: Record<string, unknown>;
}

export interface RequestReconciliationDto {
  reconciliationKey: string;
  reason: string;
  correlationId?: string;
}

export interface DecideReconciliationDto {
  outcome: ReconciliationOutcome;
  reason: string;
  consumption?:
    | { certainty: 'known'; quantities: Array<{ unit: string; quantity: number }> }
    | { certainty: 'unknown' };
}

export interface ReconciliationBindingDto {
  bindingId: string;
  effectKind: string;
  effectId: string;
  providerId: string;
  operation: string;
  attemptOrdinal: number;
  credentialVersion: number;
  requestHash: string;
  status: string;
  errorCode: string | null;
  principalKind: string;
  createdAt: string;
  finishedAt: string | null;
  approvalId: string | null;
  reconciliation: {
    id: string;
    status: string;
    outcome: string | null;
    requestedAt: string;
    decidedAt: string | null;
  } | null;
}

export interface ReconciliationDto {
  id: string;
  bindingId: string;
  status: string;
  outcome: string | null;
  requestedByUserId: string;
  requestReason: string;
  correlationId: string;
  providerPolicyVersion: number;
  evidencePolicyVersion: number;
  decisionReason: string | null;
  decidedByUserId: string | null;
  createdAt: string;
  decidedAt: string | null;
  evidenceCount: number;
  settlements: Array<{
    reservationId: string;
    unit: string;
    outcome: string;
    confirmedQuantity: string | null;
  }>;
}

export interface EvidenceDto {
  id: string;
  evidenceKey: string;
  source: string;
  reference: string | null;
  payloadDigest: string | null;
  observedAt: string;
  actor: string;
  reason: string | null;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface ExternalEffectReconciliationServiceOptions {
  readonly prisma: PrismaClient;
  readonly gate: () => boolean;
  readonly now?: () => Date;
  readonly newCorrelationId?: () => string;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export class ExternalEffectReconciliationService {
  private readonly prisma: PrismaClient;
  private readonly isEnabled: () => boolean;
  private readonly now: () => Date;
  private readonly newCorrelationId: () => string;

  constructor(options: ExternalEffectReconciliationServiceOptions) {
    this.prisma = options.prisma;
    this.isEnabled = options.gate;
    this.now = options.now ?? (() => new Date());
    this.newCorrelationId = options.newCorrelationId ?? (() => randomUUID());
  }

  /** Reads are gated like writes: an unreleased module is not silently exposed. */
  private assertAccess(context: TenantContext, permission: string): void {
    if (!this.isEnabled()) {
      throw new AppError(
        'External effect reconciliation is disabled',
        503,
        'EXTERNAL_EFFECT_RECONCILIATION_DISABLED',
      );
    }
    if (context.kind !== 'tenant' || context.tenantStatus !== 'active') {
      throw new AppError('An active tenant is required', 403, 'TENANT_NOT_ACTIVE');
    }
    if (!context.capabilities.providerReconciliation) {
      throw new AppError(
        'The provider_reconciliation capability is not enabled',
        403,
        'TENANT_CAPABILITY_DISABLED',
      );
    }
    if (!context.permissions.includes(permission)) {
      throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
    }
  }

  async listUncertain(
    context: TenantContext,
    query: { limit?: number } = {},
  ): Promise<{ items: ReconciliationBindingDto[] }> {
    this.assertAccess(context, EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS.read);
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
    const rows = await this.prisma.externalEffectBinding.findMany({
      where: { tenantId: context.tenantId, status: 'uncertain' },
      orderBy: { finishedAt: 'desc' },
      take: limit,
      include: {
        reconciliations: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });
    return {
      items: rows.map((row) => ({
        bindingId: row.id,
        effectKind: row.effectKind,
        effectId: row.effectId,
        providerId: row.providerId,
        operation: row.operation,
        attemptOrdinal: row.attemptOrdinal,
        credentialVersion: row.credentialVersion,
        requestHash: row.requestHash,
        status: row.status,
        errorCode: row.errorCode,
        principalKind: row.principalKind,
        createdAt: row.createdAt.toISOString(),
        finishedAt: iso(row.finishedAt),
        approvalId: row.approvalRequestHash,
        reconciliation: row.reconciliations[0]
          ? {
              id: row.reconciliations[0].id,
              status: row.reconciliations[0].status,
              outcome: row.reconciliations[0].decidedOutcome,
              requestedAt: row.reconciliations[0].createdAt.toISOString(),
              decidedAt: iso(row.reconciliations[0].decidedAt),
            }
          : null,
      })),
    };
  }

  async getBinding(context: TenantContext, bindingId: string): Promise<ReconciliationBindingDto> {
    this.assertAccess(context, EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS.read);
    this.assertUuid(bindingId, 'binding id');
    const row = await this.prisma.externalEffectBinding.findFirst({
      where: { tenantId: context.tenantId, id: bindingId },
      include: { reconciliations: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (!row) throw new AppError('External effect not found', 404, 'EXTERNAL_EFFECT_NOT_FOUND');
    return {
      bindingId: row.id,
      effectKind: row.effectKind,
      effectId: row.effectId,
      providerId: row.providerId,
      operation: row.operation,
      attemptOrdinal: row.attemptOrdinal,
      credentialVersion: row.credentialVersion,
      requestHash: row.requestHash,
      status: row.status,
      errorCode: row.errorCode,
      principalKind: row.principalKind,
      createdAt: row.createdAt.toISOString(),
      finishedAt: iso(row.finishedAt),
      approvalId: row.approvalRequestHash,
      reconciliation: row.reconciliations[0]
        ? {
            id: row.reconciliations[0].id,
            status: row.reconciliations[0].status,
            outcome: row.reconciliations[0].decidedOutcome,
            requestedAt: row.reconciliations[0].createdAt.toISOString(),
            decidedAt: iso(row.reconciliations[0].decidedAt),
          }
        : null,
    };
  }

  async listEvidence(context: TenantContext, reconciliationId: string): Promise<EvidenceDto[]> {
    this.assertAccess(context, EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS.read);
    this.assertUuid(reconciliationId, 'reconciliation id');
    const reconciliation = await this.prisma.externalEffectReconciliation.findFirst({
      where: { tenantId: context.tenantId, id: reconciliationId },
      include: { evidence: { orderBy: { createdAt: 'asc' } } },
    });
    if (!reconciliation) {
      throw new AppError('Reconciliation not found', 404, 'RECONCILIATION_NOT_FOUND');
    }
    return reconciliation.evidence.map((row) => ({
      id: row.id,
      evidenceKey: row.evidenceKey,
      source: row.source,
      reference: row.reference,
      payloadDigest: row.payloadDigest,
      observedAt: row.observedAt.toISOString(),
      actor: row.actor,
      reason: row.reason,
      detail: (row.detail as Record<string, unknown>) ?? {},
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async getReconciliation(
    context: TenantContext,
    reconciliationId: string,
  ): Promise<ReconciliationDto> {
    this.assertAccess(context, EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS.read);
    this.assertUuid(reconciliationId, 'reconciliation id');
    const row = await this.prisma.externalEffectReconciliation.findFirst({
      where: { tenantId: context.tenantId, id: reconciliationId },
      include: {
        evidence: { select: { id: true } },
        settlements: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!row) throw new AppError('Reconciliation not found', 404, 'RECONCILIATION_NOT_FOUND');
    const units = await this.settlementUnits(context.tenantId, reconciliationId);
    return this.toDto(row, row.evidence.length, units);
  }

  /** Units live on the reservation, not on the settlement row. */
  private async settlementUnits(
    tenantId: string,
    reconciliationId: string,
  ): Promise<Map<string, string>> {
    const rows = await this.prisma.$queryRaw<Array<{ reservationId: string; unit: string }>>(
      Prisma.sql`
        SELECT s.reservation_id AS "reservationId", r.unit::text AS unit
        FROM external_effect_reconciliation_settlements s
        JOIN usage_reservations r
          ON r.tenant_id = s.tenant_id AND r.id = s.reservation_id
        WHERE s.tenant_id = ${tenantId}::uuid
          AND s.reconciliation_id = ${reconciliationId}::uuid
      `,
    );
    return new Map(rows.map((row) => [row.reservationId, row.unit]));
  }

  async requestReconciliation(
    context: TenantContext,
    bindingId: string,
    dto: RequestReconciliationDto,
  ): Promise<{ reconciliation: ReconciliationDto; replayed: boolean }> {
    this.assertAccess(context, EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS.request);
    this.assertUuid(bindingId, 'binding id');
    this.assertKey(dto.reconciliationKey, 'reconciliationKey');
    this.assertReason(dto.reason);
    const correlationId = dto.correlationId ?? this.newCorrelationId();
    if (!KEY_RE.test(correlationId)) {
      throw new AppError('Invalid correlationId', 400, 'INVALID_RECONCILIATION_REQUEST');
    }

    const existing = await this.prisma.externalEffectReconciliation.findUnique({
      where: {
        tenantId_bindingId_reconciliationKey: {
          tenantId: context.tenantId,
          bindingId,
          reconciliationKey: dto.reconciliationKey,
        },
      },
      include: { evidence: { select: { id: true } }, settlements: true },
    });
    if (existing) {
      return { reconciliation: this.toDto(existing, existing.evidence.length), replayed: true };
    }

    const binding = await this.prisma.externalEffectBinding.findFirst({
      where: { tenantId: context.tenantId, id: bindingId },
    });
    if (!binding) throw new AppError('External effect not found', 404, 'EXTERNAL_EFFECT_NOT_FOUND');
    if (binding.status !== 'uncertain') {
      throw new AppError(
        'Only an uncertain external effect can be reconciled',
        409,
        'EXTERNAL_EFFECT_NOT_UNCERTAIN',
      );
    }
    const policy = reconciliationPolicyFor(binding.providerId, binding.operation);
    if (!policy) {
      throw new AppError(
        'This operation has no approved reconciliation policy',
        422,
        'RECONCILIATION_POLICY_MISSING',
      );
    }

    try {
      const created = await this.prisma.externalEffectReconciliation.create({
        data: {
          tenantId: context.tenantId,
          bindingId,
          reconciliationKey: dto.reconciliationKey,
          requestedByUserId: context.userId,
          requestedPrincipalKind: 'user',
          requestReason: dto.reason,
          correlationId,
          providerPolicyVersion: policy.providerPolicyVersion,
          evidencePolicyVersion: policy.evidencePolicyVersion,
          status: 'pending',
        },
        include: { evidence: { select: { id: true } }, settlements: true },
      });
      return { reconciliation: this.toDto(created, 0), replayed: false };
    } catch (error) {
      throw this.mapPersistenceError(error);
    }
  }

  async attachEvidence(
    context: TenantContext,
    reconciliationId: string,
    dto: AttachEvidenceDto,
  ): Promise<EvidenceDto> {
    this.assertAccess(context, EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS.reconcile);
    this.assertUuid(reconciliationId, 'reconciliation id');
    if (!EVIDENCE_KEY_RE.test(dto.evidenceKey)) {
      throw new AppError('Invalid evidenceKey', 400, 'INVALID_RECONCILIATION_EVIDENCE');
    }
    if (!EVIDENCE_SOURCES.includes(dto.source)) {
      throw new AppError('Unknown evidence source', 400, 'INVALID_RECONCILIATION_EVIDENCE');
    }
    if (dto.source !== 'unavailable') {
      if (!dto.payloadDigest || !DIGEST_RE.test(dto.payloadDigest)) {
        throw new AppError(
          'Evidence requires a sha256 payload digest',
          400,
          'INVALID_RECONCILIATION_EVIDENCE',
        );
      }
    } else if (dto.payloadDigest || dto.reference) {
      throw new AppError(
        'Unavailable evidence cannot carry a digest or reference',
        400,
        'INVALID_RECONCILIATION_EVIDENCE',
      );
    }
    const observedAt = new Date(dto.observedAt);
    if (Number.isNaN(observedAt.getTime()) || observedAt.getTime() > this.now().getTime() + 60_000) {
      throw new AppError('Invalid observedAt', 400, 'INVALID_RECONCILIATION_EVIDENCE');
    }
    const detail = this.boundedDetail(dto.detail);

    const reconciliation = await this.prisma.externalEffectReconciliation.findFirst({
      where: { tenantId: context.tenantId, id: reconciliationId },
      include: { binding: { select: { providerId: true, operation: true } } },
    });
    if (!reconciliation) {
      throw new AppError('Reconciliation not found', 404, 'RECONCILIATION_NOT_FOUND');
    }
    if (reconciliation.status !== 'pending') {
      throw new AppError(
        'Evidence can only be attached to a pending reconciliation',
        409,
        'RECONCILIATION_NOT_PENDING',
      );
    }
    const policy = reconciliationPolicyFor(
      reconciliation.binding.providerId,
      reconciliation.binding.operation,
    );
    if (!policy || !policy.admissibleSources.includes(dto.source)) {
      throw new AppError(
        'This evidence source is not admissible for the operation',
        422,
        'RECONCILIATION_EVIDENCE_NOT_ADMISSIBLE',
      );
    }

    try {
      const created = await this.prisma.externalEffectReconciliationEvidence.create({
        data: {
          tenantId: context.tenantId,
          reconciliationId,
          evidenceKey: dto.evidenceKey,
          source: dto.source,
          reference: dto.reference ?? null,
          payloadDigest: dto.payloadDigest ?? null,
          observedAt,
          actor: context.userId,
          reason: dto.reason?.slice(0, 200) ?? null,
          detail: detail as Prisma.InputJsonValue,
        },
      });
      return {
        id: created.id,
        evidenceKey: created.evidenceKey,
        source: created.source,
        reference: created.reference,
        payloadDigest: created.payloadDigest,
        observedAt: created.observedAt.toISOString(),
        actor: created.actor,
        reason: created.reason,
        detail: (created.detail as Record<string, unknown>) ?? {},
        createdAt: created.createdAt.toISOString(),
      };
    } catch (error) {
      throw this.mapPersistenceError(error);
    }
  }

  async decide(
    context: TenantContext,
    reconciliationId: string,
    dto: DecideReconciliationDto,
  ): Promise<{ reconciliation: ReconciliationDto; replayed: boolean }> {
    this.assertAccess(context, EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS.reconcile);
    this.assertUuid(reconciliationId, 'reconciliation id');
    if (!OUTCOMES.includes(dto.outcome)) {
      throw new AppError('Unknown reconciliation outcome', 400, 'INVALID_RECONCILIATION_DECISION');
    }
    this.assertReason(dto.reason);
    const quantities = this.normalizeConsumption(dto);

    try {
      const outcome = await this.prisma.$transaction(
        async (tx) => {
          const locked = await tx.$queryRaw<
            Array<{
              id: string;
              status: string;
              decidedOutcome: string | null;
              bindingId: string;
            }>
          >(Prisma.sql`
            SELECT id, status, decided_outcome AS "decidedOutcome", binding_id AS "bindingId"
            FROM external_effect_reconciliations
            WHERE tenant_id = ${context.tenantId}::uuid AND id = ${reconciliationId}::uuid
            FOR UPDATE
          `);
          const row = locked[0];
          if (!row) {
            throw new AppError('Reconciliation not found', 404, 'RECONCILIATION_NOT_FOUND');
          }
          if (row.status === 'decided') {
            if (row.decidedOutcome === dto.outcome) return { replayed: true };
            throw new AppError(
              'A different decision already resolved this effect',
              409,
              'RECONCILIATION_ALREADY_DECIDED',
            );
          }
          if (row.status !== 'pending') {
            throw new AppError(
              'The reconciliation is not pending',
              409,
              'RECONCILIATION_NOT_PENDING',
            );
          }

          const binding = await tx.externalEffectBinding.findFirst({
            where: { tenantId: context.tenantId, id: row.bindingId },
            select: { id: true, status: true, providerId: true, operation: true },
          });
          if (!binding) {
            throw new AppError('External effect not found', 404, 'EXTERNAL_EFFECT_NOT_FOUND');
          }
          if (binding.status !== 'uncertain') {
            throw new AppError(
              'Only an uncertain external effect can be reconciled',
              409,
              'EXTERNAL_EFFECT_NOT_UNCERTAIN',
            );
          }
          const policy = reconciliationPolicyFor(binding.providerId, binding.operation);
          if (!policy) {
            throw new AppError(
              'This operation has no approved reconciliation policy',
              422,
              'RECONCILIATION_POLICY_MISSING',
            );
          }

          const evidence = await tx.externalEffectReconciliationEvidence.findMany({
            where: { tenantId: context.tenantId, reconciliationId },
            select: { source: true },
          });
          const evaluation = evaluateReconciliationEvidence({
            policy,
            outcome: dto.outcome,
            sources: evidence.map((item) => item.source),
          });
          if (!evaluation.sufficient) {
            throw new AppError(
              `Evidence is not sufficient for ${dto.outcome}: ${evaluation.reason}`,
              422,
              'RECONCILIATION_EVIDENCE_INSUFFICIENT',
            );
          }

          const settlementPlan = await this.planSettlement(tx, {
            tenantId: context.tenantId,
            bindingId: binding.id,
            outcome: dto.outcome,
            quantities,
          });

          const decided = await tx.externalEffectReconciliation.updateMany({
            where: { tenantId: context.tenantId, id: reconciliationId, status: 'pending' },
            data: {
              status: 'decided',
              decidedOutcome: dto.outcome,
              decidedByUserId: context.userId,
              decidedAt: this.now(),
              decisionReason: dto.reason,
            },
          });
          if (decided.count !== 1) {
            throw new AppError(
              'A concurrent decision already resolved this reconciliation',
              409,
              'RECONCILIATION_ALREADY_DECIDED',
            );
          }

          for (const settlement of settlementPlan) {
            await tx.externalEffectReconciliationSettlement.create({
              data: {
                tenantId: context.tenantId,
                reconciliationId,
                reservationId: settlement.reservationId,
                outcome: settlement.outcome,
                confirmedQuantity: settlement.confirmedQuantity,
              },
            });
            await resolveUncertainWithin(tx, {
              tenantId: context.tenantId,
              reservationId: settlement.reservationId,
              outcome: settlement.outcome,
              ...(settlement.confirmedQuantity !== null
                ? { confirmedQuantity: settlement.confirmedQuantity }
                : {}),
              actor: context.userId,
              reason: `reconciliation:${reconciliationId}`,
              reconciliationId,
              reconciliationOutcome:
                dto.outcome === 'confirmed_executed'
                  ? 'confirmed_executed'
                  : 'confirmed_not_executed',
            });
          }
          return { replayed: false };
        },
        { timeout: 20_000 },
      );

      const final = await this.getReconciliation(context, reconciliationId);
      return { reconciliation: final, replayed: outcome.replayed };
    } catch (error) {
      throw this.mapPersistenceError(error);
    }
  }

  async cancel(
    context: TenantContext,
    reconciliationId: string,
    dto: { reason: string },
  ): Promise<ReconciliationDto> {
    this.assertAccess(context, EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS.request);
    this.assertUuid(reconciliationId, 'reconciliation id');
    this.assertReason(dto.reason);
    const updated = await this.prisma.externalEffectReconciliation.updateMany({
      where: {
        tenantId: context.tenantId,
        id: reconciliationId,
        status: 'pending',
        requestedByUserId: context.userId,
      },
      data: {
        status: 'cancelled',
        decidedAt: this.now(),
        decisionReason: dto.reason,
      },
    });
    if (updated.count !== 1) {
      throw new AppError(
        'The reconciliation cannot be cancelled',
        409,
        'RECONCILIATION_NOT_CANCELLABLE',
      );
    }
    return this.getReconciliation(context, reconciliationId);
  }

  private async planSettlement(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string;
      bindingId: string;
      outcome: ReconciliationOutcome;
      quantities: Map<string, bigint> | null;
    },
  ): Promise<
    Array<{
      reservationId: string;
      outcome: 'settled' | 'released';
      confirmedQuantity: bigint | null;
    }>
  > {
    if (!DECISIVE.includes(input.outcome)) return [];

    const linked = await tx.$queryRaw<
      Array<{ id: string; unit: string; status: string; reservedQuantity: bigint }>
    >(Prisma.sql`
      SELECT r.id, r.unit::text AS unit, r.status, r.reserved_quantity AS "reservedQuantity"
      FROM external_effect_budget_bindings b
      JOIN usage_reservations r
        ON r.tenant_id = b.tenant_id AND r.id = b.reservation_id
      WHERE b.tenant_id = ${input.tenantId}::uuid
        AND b.binding_id = ${input.bindingId}::uuid
      ORDER BY r.unit
    `);

    if (input.outcome === 'confirmed_not_executed') {
      return linked
        .filter((row) => row.status === 'uncertain')
        .map((row) => ({
          reservationId: row.id,
          outcome: 'released' as const,
          confirmedQuantity: null,
        }));
    }

    // confirmed_executed: settle only quantities backed by known consumption.
    // A missing unit keeps its reservation uncertain instead of releasing it.
    if (!input.quantities) return [];
    return linked
      .filter((row) => row.status === 'uncertain' && input.quantities!.has(row.unit))
      .map((row) => ({
        reservationId: row.id,
        outcome: 'settled' as const,
        confirmedQuantity: input.quantities!.get(row.unit)!,
      }));
  }

  private normalizeConsumption(dto: DecideReconciliationDto): Map<string, bigint> | null {
    if (dto.outcome !== 'confirmed_executed') {
      if (dto.consumption) {
        throw new AppError(
          'Consumption certainty is only accepted for confirmed_executed',
          400,
          'INVALID_RECONCILIATION_DECISION',
        );
      }
      return null;
    }
    if (!dto.consumption || dto.consumption.certainty === 'unknown') return null;
    if (dto.consumption.quantities.length === 0) {
      throw new AppError(
        'Known consumption requires at least one unit quantity',
        400,
        'INVALID_RECONCILIATION_DECISION',
      );
    }
    const quantities = new Map<string, bigint>();
    for (const entry of dto.consumption.quantities) {
      if (!/^[a-z_]{1,32}$/.test(entry.unit)) {
        throw new AppError('Unknown budget unit', 400, 'INVALID_RECONCILIATION_DECISION');
      }
      if (
        !Number.isSafeInteger(entry.quantity) ||
        entry.quantity < 0 ||
        quantities.has(entry.unit)
      ) {
        throw new AppError(
          'Consumption quantities must be unique non-negative safe integers',
          400,
          'INVALID_RECONCILIATION_DECISION',
        );
      }
      quantities.set(entry.unit, BigInt(entry.quantity));
    }
    return quantities;
  }

  private boundedDetail(
    detail: Record<string, unknown> | undefined,
  ): Record<string, unknown> {
    const value = detail ?? {};
    for (const [key, child] of Object.entries(value)) {
      if (!DETAIL_KEYS.has(key)) {
        throw new AppError(
          `Evidence detail key ${key} is not allowed`,
          400,
          'INVALID_RECONCILIATION_EVIDENCE',
        );
      }
      if (
        !(
          child === null ||
          typeof child === 'boolean' ||
          (typeof child === 'number' && Number.isFinite(child)) ||
          (typeof child === 'string' && child.length <= 200)
        )
      ) {
        throw new AppError(
          `Evidence detail value ${key} is not a bounded scalar`,
          400,
          'INVALID_RECONCILIATION_EVIDENCE',
        );
      }
    }
    if (JSON.stringify(value).length > 2048) {
      throw new AppError(
        'Evidence detail exceeds the bounded size',
        400,
        'INVALID_RECONCILIATION_EVIDENCE',
      );
    }
    return value;
  }

  private toDto(
    row: {
      id: string;
      bindingId: string;
      status: string;
      decidedOutcome: string | null;
      requestedByUserId: string;
      requestReason: string;
      correlationId: string;
      providerPolicyVersion: number;
      evidencePolicyVersion: number;
      decisionReason: string | null;
      decidedByUserId: string | null;
      createdAt: Date;
      decidedAt: Date | null;
      settlements: Array<{
        reservationId: string;
        outcome: string;
        confirmedQuantity: bigint | null;
      }>;
    },
    evidenceCount: number,
    units: Map<string, string> = new Map(),
  ): ReconciliationDto {
    return {
      id: row.id,
      bindingId: row.bindingId,
      status: row.status,
      outcome: row.decidedOutcome,
      requestedByUserId: row.requestedByUserId,
      requestReason: row.requestReason,
      correlationId: row.correlationId,
      providerPolicyVersion: row.providerPolicyVersion,
      evidencePolicyVersion: row.evidencePolicyVersion,
      decisionReason: row.decisionReason,
      decidedByUserId: row.decidedByUserId,
      createdAt: row.createdAt.toISOString(),
      decidedAt: iso(row.decidedAt),
      evidenceCount,
      settlements: row.settlements.map((settlement) => ({
        reservationId: settlement.reservationId,
        unit: units.get(settlement.reservationId) ?? '',
        outcome: settlement.outcome,
        confirmedQuantity:
          settlement.confirmedQuantity === null ? null : settlement.confirmedQuantity.toString(),
      })),
    };
  }

  private assertUuid(value: string, label: string): void {
    if (!UUID_RE.test(value)) {
      throw new AppError(`Invalid ${label}`, 400, 'INVALID_RECONCILIATION_REQUEST');
    }
  }

  private assertKey(value: string, label: string): void {
    if (!KEY_RE.test(value)) {
      throw new AppError(`Invalid ${label}`, 400, 'INVALID_RECONCILIATION_REQUEST');
    }
  }

  private assertReason(value: string): void {
    if (typeof value !== 'string' || value.length < 1 || value.length > 200) {
      throw new AppError('A bounded reason is required', 400, 'INVALID_RECONCILIATION_REQUEST');
    }
  }

  private mapPersistenceError(error: unknown): unknown {
    if (error instanceof AppError) return error;
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      return new AppError(
        'A reconciliation with this identity already exists',
        409,
        'RECONCILIATION_ALREADY_OPEN',
      );
    }
    const message = error instanceof Error ? error.message : '';
    if (/open reconciliation|pending/i.test(message) && /unique|duplicate/i.test(message)) {
      return new AppError(
        'A reconciliation is already open for this effect',
        409,
        'RECONCILIATION_ALREADY_OPEN',
      );
    }
    if (/does not belong to tenant|only an uncertain|immutable|terminal|evidence|settlement/i.test(message)) {
      return new AppError(
        'The reconciliation violates a durable integrity rule',
        409,
        'RECONCILIATION_INTEGRITY_VIOLATION',
      );
    }
    return error;
  }
}

/** SHA-256 helper re-exported for callers that hash provider evidence. */
export const reconciliationDigest = sha256Hex;

/** Namespace guard so an accidental import never grants execution authority. */
export const RECONCILIATION_DOES_NOT_EXECUTE = true;
