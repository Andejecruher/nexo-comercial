import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import { TenantWorkScheduler } from '../concurrency/tenant-work-scheduler.service';
import { WORK_CLASS } from '../concurrency/work-class';
import {
  canTransition,
  isTerminalStatus,
  type QuotationCaseStatus,
} from './quotation.contract';

/**
 * Database access for the durable quotation aggregate.
 *
 * Every tenant-owned read includes `tenantId` in the predicate. A resource id
 * alone is never an authorization proof. Transactions are short: the fake
 * adapter is called by the worker between claim and settlement, never inside
 * one of these transactions.
 */

export const QUOTATION_CASE_SELECT = {
  id: true,
  tenantId: true,
  citizenId: true,
  conversationId: true,
  createdByUserId: true,
  principalKind: true,
  correlationId: true,
  quotationType: true,
  schemaId: true,
  schemaVersion: true,
  schemaDigest: true,
  status: true,
  statusReason: true,
  requestHash: true,
  snapshotHash: true,
  missingInformation: true,
  readiness: true,
  readinessHash: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  cancelledAt: true,
  completedAt: true,
  documents: {
    orderBy: { createdAt: 'asc' as const },
    select: {
      id: true,
      attachmentId: true,
      processingResultId: true,
      extractionResultId: true,
      createdAt: true,
    },
  },
  fields: {
    orderBy: { fieldName: 'asc' as const },
    select: {
      id: true,
      fieldName: true,
      fieldType: true,
      state: true,
      sourceKind: true,
      value: true,
      normalizedValue: true,
      sourceExtractionResultId: true,
      sourceExtractionFieldId: true,
      provenance: true,
      reviewRequired: true,
      reviewReason: true,
      decidedByUserId: true,
      decidedAt: true,
      decisionReason: true,
      version: true,
      updatedAt: true,
    },
  },
  requests: {
    orderBy: { createdAt: 'desc' as const },
    take: 5,
    select: {
      id: true,
      status: true,
      requestHash: true,
      idempotencyKey: true,
      adapterId: true,
      adapterVersion: true,
      attempts: true,
      createdAt: true,
      finishedAt: true,
      errorCode: true,
      stopReason: true,
    },
  },
} as const;

export type QuotationCaseView = Prisma.QuotationCaseGetPayload<{
  select: typeof QUOTATION_CASE_SELECT;
}>;

export const QUOTATION_REQUEST_SELECT = {
  id: true,
  tenantId: true,
  caseId: true,
  requestedByUserId: true,
  principalKind: true,
  correlationId: true,
  schemaId: true,
  schemaVersion: true,
  schemaDigest: true,
  inputHash: true,
  requestHash: true,
  idempotencyKey: true,
  adapterId: true,
  adapterVersion: true,
  status: true,
  attempts: true,
  maxAttempts: true,
  deadlineAt: true,
  stopReason: true,
  errorCode: true,
  resultHash: true,
  startedAt: true,
  finishedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type QuotationRequestView = Prisma.QuotationRequestGetPayload<{
  select: typeof QUOTATION_REQUEST_SELECT;
}>;

export const QUOTATION_RESULT_SELECT = {
  id: true,
  tenantId: true,
  caseId: true,
  requestId: true,
  adapterId: true,
  adapterVersion: true,
  status: true,
  simulated: true,
  options: true,
  amounts: true,
  warnings: true,
  evidence: true,
  resultHash: true,
  createdAt: true,
} as const;

export type QuotationResultView = Prisma.QuotationResultGetPayload<{
  select: typeof QUOTATION_RESULT_SELECT;
}>;

export interface QuotationClaim {
  requestId: string;
  tenantId: string;
  caseId: string;
  correlationId: string;
  requestHash: string;
  inputHash: string;
  idempotencyKey: string;
  schemaId: string;
  schemaVersion: number;
  inputSnapshot: Record<string, unknown>;
  adapterId: string;
  adapterVersion: string;
  attemptToken: string;
  leaseExpiresAt: Date;
  deadlineAt: Date;
  attempts: number;
  maxAttempts: number;
}

export type QuotationSettlement =
  | {
      status: 'quoted' | 'rejected' | 'uncertain';
      result: Record<string, unknown>;
      resultHash: string;
      outcome: {
        options: unknown;
        amounts: unknown;
        warnings: unknown;
        evidence: unknown;
        adapterId: string;
        adapterVersion: string;
      };
    }
  | { status: 'failed' | 'timed_out'; errorCode: string; stopReason: string };

export interface ExtractionSnapshot {
  extractionResultId: string;
  attachmentId: string;
  sourceResultId: string;
  schemaId: string;
  schemaVersion: number;
  schemaDigest: string;
  resultStatus: string;
  jobStatus: string;
  fields: Array<{
    fieldId: string;
    fieldName: string;
    fieldType: string;
    state: string;
    value: unknown;
    normalizedValue: unknown;
    decisionValue: unknown;
    decisionNormalizedValue: unknown;
    provenance: Record<string, unknown>;
    evidenceCount: number;
  }>;
}

export class QuotationRepository {
  private readonly scheduler: TenantWorkScheduler;
  private readonly maxInFlightPerTenant: number;
  private readonly maxTenantsPerRound: number;

  constructor(
    private readonly prisma: PrismaService,
    options: { maxInFlightPerTenant?: number; maxTenantsPerRound?: number } = {},
  ) {
    this.scheduler = new TenantWorkScheduler(prisma);
    // Conservative bounds. They are admission limits on the authoritative
    // quotation rows, not a second token bucket or semaphore.
    this.maxInFlightPerTenant = Math.min(
      100,
      Math.max(1, options.maxInFlightPerTenant ?? 2),
    );
    this.maxTenantsPerRound = Math.min(
      100,
      Math.max(1, options.maxTenantsPerRound ?? 8),
    );
  }

  /**
   * Runs work in a transaction when the injected client owns one. Inside an
   * existing transaction client (workflow domain effect) it reuses that
   * transaction instead of opening a nested one.
   */
  private withTransaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: { timeout?: number },
  ): Promise<T> {
    const candidate = this.prisma as unknown as { $transaction?: unknown };
    if (typeof candidate.$transaction !== 'function') {
      return fn(this.prisma as unknown as Prisma.TransactionClient);
    }
    return this.prisma.$transaction(fn, options);
  }

  findCase(tenantId: string, caseId: string): Promise<QuotationCaseView | null> {
    return this.prisma.quotationCase.findFirst({
      where: { id: caseId, tenantId },
      select: QUOTATION_CASE_SELECT,
    });
  }

  listCases(input: {
    tenantId: string;
    status?: QuotationCaseStatus;
    limit: number;
  }): Promise<QuotationCaseView[]> {
    return this.prisma.quotationCase.findMany({
      where: { tenantId: input.tenantId, ...(input.status ? { status: input.status } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: input.limit,
      select: QUOTATION_CASE_SELECT,
    });
  }

  countActive(tenantId: string): Promise<number> {
    return this.prisma.quotationCase.count({
      where: {
        tenantId,
        status: { notIn: ['completed', 'cancelled'] },
      },
    });
  }

  async createCase(input: {
    tenantId: string;
    citizenId?: string;
    conversationId?: string;
    createdByUserId: string;
    correlationId: string;
    quotationType: string;
    schemaId: string;
    schemaVersion: number;
    schemaDigest: string;
    requestHash: string;
  }): Promise<QuotationCaseView> {
    return this.withTransaction(async (tx) => {
      const created = await tx.quotationCase.create({
        data: {
          tenantId: input.tenantId,
          ...(input.citizenId !== undefined ? { citizenId: input.citizenId } : {}),
          ...(input.conversationId !== undefined
            ? { conversationId: input.conversationId }
            : {}),
          createdByUserId: input.createdByUserId,
          correlationId: input.correlationId,
          quotationType: input.quotationType,
          schemaId: input.schemaId,
          schemaVersion: input.schemaVersion,
          schemaDigest: input.schemaDigest,
          requestHash: input.requestHash,
          readiness: Prisma.DbNull,
          inputSnapshot: Prisma.DbNull,
          snapshotHash: null,
          readinessHash: null,
        },
        select: { id: true, status: true, version: true },
      });
      await tx.quotationCaseEvent.create({
        data: {
          tenantId: input.tenantId,
          caseId: created.id,
          eventType: 'case.created',
          fromStatus: null,
          toStatus: 'draft',
          actorUserId: input.createdByUserId,
          payload: { schemaId: input.schemaId, schemaVersion: input.schemaVersion },
        },
      });
      return tx.quotationCase.findFirstOrThrow({
        where: { id: created.id, tenantId: input.tenantId },
        select: QUOTATION_CASE_SELECT,
      });
    });
  }

  /** Optimistic transition: the expected version is the concurrency proof. */
  async transitionCase(input: {
    tenantId: string;
    caseId: string;
    fromStatus: QuotationCaseStatus;
    toStatus: QuotationCaseStatus;
    expectedVersion: number;
    actorUserId: string;
    reason: string;
    readiness?: unknown;
    readinessHash?: string;
    missingInformation?: unknown;
    requestId?: string;
  }): Promise<
    | { kind: 'updated'; case: QuotationCaseView }
    | { kind: 'conflict' }
    | { kind: 'not_found' }
    | { kind: 'invalid_transition' }
    | { kind: 'terminal' }
  > {
    if (!canTransition(input.fromStatus, input.toStatus)) {
      return { kind: 'invalid_transition' };
    }
    if (isTerminalStatus(input.fromStatus)) return { kind: 'terminal' };
    return this.withTransaction(async (tx) => {
      const current = await tx.quotationCase.findFirst({
        where: { id: input.caseId, tenantId: input.tenantId },
        select: { id: true, status: true, version: true },
      });
      if (!current) return { kind: 'not_found' } as const;
      if (current.version !== input.expectedVersion || current.status !== input.fromStatus) {
        return { kind: 'conflict' } as const;
      }
      const updated = await tx.quotationCase.updateMany({
        where: {
          id: input.caseId,
          tenantId: input.tenantId,
          version: input.expectedVersion,
          status: input.fromStatus,
        },
        data: {
          status: input.toStatus,
          statusReason: input.reason,
          version: { increment: 1 },
          ...(input.readiness !== undefined
            ? { readiness: input.readiness as Prisma.InputJsonValue }
            : {}),
          ...(input.readinessHash !== undefined ? { readinessHash: input.readinessHash } : {}),
          ...(input.missingInformation !== undefined
            ? { missingInformation: input.missingInformation as Prisma.InputJsonValue }
            : {}),
          ...(input.toStatus === 'cancelled' ? { cancelledAt: new Date() } : {}),
          ...(input.toStatus === 'completed' ? { completedAt: new Date() } : {}),
        },
      });
      if (updated.count !== 1) return { kind: 'conflict' } as const;
      await tx.quotationCaseEvent.create({
        data: {
          tenantId: input.tenantId,
          caseId: input.caseId,
          eventType: 'case.transitioned',
          fromStatus: input.fromStatus,
          toStatus: input.toStatus,
          actorUserId: input.actorUserId,
          ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
          payload: {
            reason: input.reason,
            ...(input.readinessHash !== undefined
              ? { readinessHash: input.readinessHash }
              : {}),
          },
        },
      });
      const view = await tx.quotationCase.findFirstOrThrow({
        where: { id: input.caseId, tenantId: input.tenantId },
        select: QUOTATION_CASE_SELECT,
      });
      return { kind: 'updated', case: view } as const;
    });
  }

  async recordReadiness(input: {
    tenantId: string;
    caseId: string;
    expectedVersion: number;
    readiness: unknown;
    readinessHash: string;
    missingInformation: unknown;
    actorUserId: string;
  }): Promise<{ kind: 'recorded'; case: QuotationCaseView } | { kind: 'conflict' } | { kind: 'not_found' }> {
    return this.withTransaction(async (tx) => {
      const updated = await tx.quotationCase.updateMany({
        where: { id: input.caseId, tenantId: input.tenantId, version: input.expectedVersion },
        data: {
          readiness: input.readiness as Prisma.InputJsonValue,
          readinessHash: input.readinessHash,
          missingInformation: input.missingInformation as Prisma.InputJsonValue,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        const exists = await tx.quotationCase.findFirst({
          where: { id: input.caseId, tenantId: input.tenantId },
          select: { id: true },
        });
        return exists ? ({ kind: 'conflict' } as const) : ({ kind: 'not_found' } as const);
      }
      await tx.quotationCaseEvent.create({
        data: {
          tenantId: input.tenantId,
          caseId: input.caseId,
          eventType: 'readiness.evaluated',
          fromStatus: null,
          toStatus: (await tx.quotationCase.findFirstOrThrow({
            where: { id: input.caseId },
            select: { status: true },
          })).status,
          actorUserId: input.actorUserId,
          payload: { readinessHash: input.readinessHash },
        },
      });
      const view = await tx.quotationCase.findFirstOrThrow({
        where: { id: input.caseId, tenantId: input.tenantId },
        select: QUOTATION_CASE_SELECT,
      });
      return { kind: 'recorded', case: view } as const;
    });
  }

  async appendEvent(input: {
    tenantId: string;
    caseId: string;
    eventType: string;
    fromStatus?: QuotationCaseStatus;
    toStatus: QuotationCaseStatus;
    actorUserId?: string;
    requestId?: string;
    payload: Record<string, unknown>;
  }): Promise<void> {
    await this.prisma.quotationCaseEvent.create({
      data: {
        tenantId: input.tenantId,
        caseId: input.caseId,
        eventType: input.eventType,
        fromStatus: input.fromStatus ?? null,
        toStatus: input.toStatus,
        ...(input.actorUserId !== undefined ? { actorUserId: input.actorUserId } : {}),
        ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
        payload: input.payload as Prisma.InputJsonValue,
      },
    });
  }

  async linkDocument(input: {
    tenantId: string;
    caseId: string;
    attachmentId: string;
    processingResultId?: string;
    extractionResultId?: string;
    linkedByUserId: string;
  }): Promise<{ kind: 'linked'; id: string } | { kind: 'duplicate' } | { kind: 'case_not_found' }> {
    return this.withTransaction(async (tx) => {
      const owns = await tx.quotationCase.findFirst({
        where: { id: input.caseId, tenantId: input.tenantId },
        select: { id: true, status: true },
      });
      if (!owns) return { kind: 'case_not_found' } as const;
      const existing = await tx.quotationCaseDocument.findFirst({
        where: {
          tenantId: input.tenantId,
          caseId: input.caseId,
          attachmentId: input.attachmentId,
        },
        select: { id: true },
      });
      if (existing) return { kind: 'duplicate' } as const;
      const created = await tx.quotationCaseDocument.create({
        data: {
          tenantId: input.tenantId,
          caseId: input.caseId,
          attachmentId: input.attachmentId,
          ...(input.processingResultId !== undefined
            ? { processingResultId: input.processingResultId }
            : {}),
          ...(input.extractionResultId !== undefined
            ? { extractionResultId: input.extractionResultId }
            : {}),
          linkedByUserId: input.linkedByUserId,
        },
        select: { id: true },
      });
      return { kind: 'linked', id: created.id } as const;
    });
  }

  /** Reads an extraction with its own evidence counts; no page text is copied. */
  async readExtractionSnapshot(
    tenantId: string,
    extractionResultId: string,
  ): Promise<ExtractionSnapshot | null> {
    const result = await this.prisma.structuredExtractionResult.findFirst({
      where: { id: extractionResultId, tenantId },
      select: {
        id: true,
        attachmentId: true,
        sourceResultId: true,
        schemaId: true,
        schemaVersion: true,
        schemaDigest: true,
        status: true,
        job: { select: { status: true } },
        fields: {
          orderBy: { fieldName: 'asc' },
          select: {
            id: true,
            fieldName: true,
            fieldType: true,
            state: true,
            value: true,
            normalizedValue: true,
            decisionValue: true,
            decisionNormalizedValue: true,
            provenance: true,
            evidence: { select: { id: true } },
          },
        },
      },
    });
    if (!result) return null;
    return {
      extractionResultId: result.id,
      attachmentId: result.attachmentId,
      sourceResultId: result.sourceResultId,
      schemaId: result.schemaId,
      schemaVersion: result.schemaVersion,
      schemaDigest: result.schemaDigest,
      resultStatus: result.status,
      jobStatus: result.job.status,
      fields: result.fields.map((field) => ({
        fieldId: field.id,
        fieldName: field.fieldName,
        fieldType: field.fieldType,
        state: field.state,
        value: field.value,
        normalizedValue: field.normalizedValue,
        decisionValue: field.decisionValue,
        decisionNormalizedValue: field.decisionNormalizedValue,
        provenance: (field.provenance ?? {}) as Record<string, unknown>,
        evidenceCount: field.evidence.length,
      })),
    };
  }

  async upsertField(input: {
    tenantId: string;
    caseId: string;
    fieldName: string;
    fieldType: string;
    state: string;
    sourceKind: string;
    value: unknown;
    normalizedValue: unknown;
    sourceExtractionResultId?: string;
    sourceExtractionFieldId?: string;
    provenance: Record<string, unknown>;
    reviewRequired: boolean;
    reviewReason?: string;
    decidedByUserId?: string;
    decisionReason?: string;
    expectedVersion?: number;
  }): Promise<
    | { kind: 'upserted'; version: number }
    | { kind: 'conflict' }
    | { kind: 'case_not_found' }
    | { kind: 'case_terminal' }
  > {
    return this.withTransaction(async (tx) => {
      const owns = await tx.quotationCase.findFirst({
        where: { id: input.caseId, tenantId: input.tenantId },
        select: { id: true, status: true },
      });
      if (!owns) return { kind: 'case_not_found' } as const;
      if (isTerminalStatus(owns.status as QuotationCaseStatus)) {
        return { kind: 'case_terminal' } as const;
      }
      const existing = await tx.quotationCaseField.findFirst({
        where: { tenantId: input.tenantId, caseId: input.caseId, fieldName: input.fieldName },
        select: { id: true, version: true },
      });
      if (existing) {
        if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
          return { kind: 'conflict' } as const;
        }
        const updated = await tx.quotationCaseField.updateMany({
          where: { id: existing.id, version: existing.version },
          data: {
            state: input.state as never,
            sourceKind: input.sourceKind as never,
            value: input.value === null ? Prisma.DbNull : (input.value as Prisma.InputJsonValue),
            normalizedValue:
              input.normalizedValue === null
                ? Prisma.DbNull
                : (input.normalizedValue as Prisma.InputJsonValue),
            provenance: input.provenance as Prisma.InputJsonValue,
            reviewRequired: input.reviewRequired,
            reviewReason: input.reviewReason ?? null,
            decidedByUserId: input.decidedByUserId ?? null,
            decidedAt: input.decidedByUserId ? new Date() : null,
            decisionReason: input.decisionReason ?? null,
            version: { increment: 1 },
          },
        });
        return updated.count === 1
          ? ({ kind: 'upserted', version: existing.version + 1 } as const)
          : ({ kind: 'conflict' } as const);
      }
      const created = await tx.quotationCaseField.create({
        data: {
          tenantId: input.tenantId,
          caseId: input.caseId,
          fieldName: input.fieldName,
          fieldType: input.fieldType,
          state: input.state as never,
          sourceKind: input.sourceKind as never,
          value: input.value === null ? Prisma.DbNull : (input.value as Prisma.InputJsonValue),
          normalizedValue:
            input.normalizedValue === null
              ? Prisma.DbNull
              : (input.normalizedValue as Prisma.InputJsonValue),
          ...(input.sourceExtractionResultId !== undefined
            ? { sourceExtractionResultId: input.sourceExtractionResultId }
            : {}),
          ...(input.sourceExtractionFieldId !== undefined
            ? { sourceExtractionFieldId: input.sourceExtractionFieldId }
            : {}),
          provenance: input.provenance as Prisma.InputJsonValue,
          reviewRequired: input.reviewRequired,
          reviewReason: input.reviewReason ?? null,
          decidedByUserId: input.decidedByUserId ?? null,
          decidedAt: input.decidedByUserId ? new Date() : null,
          decisionReason: input.decisionReason ?? null,
        },
        select: { version: true },
      });
      return { kind: 'upserted', version: created.version } as const;
    });
  }

  async createRequest(input: {
    tenantId: string;
    caseId: string;
    requestedByUserId: string;
    principalKind: 'human_initiated' | 'inbound_customer';
    correlationId: string;
    schemaId: string;
    schemaVersion: number;
    schemaDigest: string;
    inputSnapshot: Record<string, unknown>;
    inputHash: string;
    requestHash: string;
    idempotencyKey: string;
    adapterId: string;
    adapterVersion: string;
    deadlineAt: Date;
  }): Promise<
    | { kind: 'created'; request: QuotationRequestView }
    | { kind: 'replay'; request: QuotationRequestView }
    | { kind: 'incompatible' }
    | { kind: 'case_not_found' }
    | { kind: 'case_not_quoting' }
  > {
    return this.withTransaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{ id: string; status: string; version: number }>
      >`
        SELECT id, status::text AS status, version
        FROM quotation_cases
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.caseId}::uuid
        FOR UPDATE`;
      const quotation = rows[0];
      if (!quotation) return { kind: 'case_not_found' } as const;
      if (quotation.status !== 'quoting') return { kind: 'case_not_quoting' } as const;

      const existing = await tx.quotationRequest.findFirst({
        where: {
          tenantId: input.tenantId,
          caseId: input.caseId,
          idempotencyKey: input.idempotencyKey,
        },
        select: QUOTATION_REQUEST_SELECT,
      });
      if (existing) {
        return existing.requestHash === input.requestHash
          ? ({ kind: 'replay', request: existing } as const)
          : ({ kind: 'incompatible' } as const);
      }
      const created = await tx.quotationRequest.create({
        data: {
          tenantId: input.tenantId,
          caseId: input.caseId,
          requestedByUserId: input.requestedByUserId,
          principalKind: input.principalKind,
          correlationId: input.correlationId,
          schemaId: input.schemaId,
          schemaVersion: input.schemaVersion,
          schemaDigest: input.schemaDigest,
          inputSnapshot: input.inputSnapshot as Prisma.InputJsonValue,
          inputHash: input.inputHash,
          requestHash: input.requestHash,
          idempotencyKey: input.idempotencyKey,
          adapterId: input.adapterId,
          adapterVersion: input.adapterVersion,
          deadlineAt: input.deadlineAt,
        },
        select: QUOTATION_REQUEST_SELECT,
      });
      await tx.quotationCaseEvent.create({
        data: {
          tenantId: input.tenantId,
          caseId: input.caseId,
          eventType: 'quotation.requested',
          fromStatus: 'quoting',
          toStatus: 'quoting',
          actorUserId: input.requestedByUserId,
          requestId: created.id,
          payload: { requestHash: input.requestHash, adapterId: input.adapterId },
        },
      });
      return { kind: 'created', request: created } as const;
    });
  }

  findActiveRequest(
    tenantId: string,
    caseId: string,
  ): Promise<QuotationRequestView | null> {
    return this.prisma.quotationRequest.findFirst({
      where: { tenantId, caseId, status: { in: ['pending', 'running'] } },
      select: QUOTATION_REQUEST_SELECT,
    });
  }

  async readProcessingResultOwner(
    tenantId: string,
    processingResultId: string,
  ): Promise<{ attachmentId: string; jobStatus: string } | null> {
    const result = await this.prisma.documentProcessingResult.findFirst({
      where: { id: processingResultId, tenantId },
      select: { attachmentId: true, job: { select: { status: true } } },
    });
    return result
      ? { attachmentId: result.attachmentId, jobStatus: result.job.status }
      : null;
  }

  findRequestForTenant(tenantId: string, requestId: string): Promise<QuotationRequestView | null> {
    return this.prisma.quotationRequest.findFirst({
      where: { id: requestId, tenantId },
      select: QUOTATION_REQUEST_SELECT,
    });
  }

  findResultForTenant(
    tenantId: string,
    requestId: string,
  ): Promise<QuotationResultView | null> {
    return this.prisma.quotationResult.findFirst({
      where: { tenantId, requestId },
      select: QUOTATION_RESULT_SELECT,
    });
  }

  async claimNext(input: {
    workerId: string;
    leaseSeconds: number;
  }): Promise<QuotationClaim | null> {
    return this.withTransaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          Array<{
            id: string;
            tenant_id: string;
            case_id: string;
            correlation_id: string;
            request_hash: string;
            input_hash: string;
            idempotency_key: string;
            schema_id: string;
            schema_version: number;
            input_snapshot: Record<string, unknown>;
            adapter_id: string;
            adapter_version: string;
            attempt_token: string;
            lease_expires_at: Date;
            deadline_at: Date;
            attempts: number;
            max_attempts: number;
          }>
        >`
          WITH eligible AS (
            SELECT r.id, r.tenant_id, r.created_at
            FROM quotation_requests r
            JOIN tenants t ON t.id = r.tenant_id AND t.status = 'active'
            WHERE r.status = 'pending'
              AND r.deadline_at > clock_timestamp()
          ),
          in_flight AS (
            SELECT tenant_id, count(*)::int AS running
            FROM quotation_requests
            WHERE status = 'running'
            GROUP BY tenant_id
          ),
          tenant_candidates AS (
            SELECT DISTINCT e.tenant_id,
                   COALESCE(s.last_served_at, '-infinity'::timestamptz) AS last_served_at
            FROM eligible e
            LEFT JOIN tenant_work_scheduler s
              ON s.tenant_id = e.tenant_id AND s.work_class = ${WORK_CLASS.quotation}
            LEFT JOIN in_flight i ON i.tenant_id = e.tenant_id
            WHERE (s.deferred_until IS NULL OR s.deferred_until <= clock_timestamp())
              AND COALESCE(i.running, 0) < ${this.maxInFlightPerTenant}
          ),
          available_tenants AS (
            SELECT tc.tenant_id,
                   (row_number() OVER (ORDER BY tc.last_served_at, tc.tenant_id))::int AS tenant_position
            FROM tenant_candidates tc
            WHERE pg_try_advisory_xact_lock(
              hashtextextended('tenant-schedule:' || tc.tenant_id::text, 0)
            )
            ORDER BY tc.last_served_at, tc.tenant_id
            LIMIT ${this.maxTenantsPerRound}
          ),
          ranked AS (
            SELECT e.id, e.tenant_id, at.tenant_position,
                   row_number() OVER (
                     PARTITION BY e.tenant_id
                     ORDER BY e.created_at, e.id
                   ) AS tenant_rank
            FROM eligible e
            JOIN available_tenants at ON at.tenant_id = e.tenant_id
          ),
          chosen AS (
            SELECT id, tenant_id
            FROM ranked
            ORDER BY tenant_rank, tenant_position, id
            LIMIT 1
          )
          UPDATE quotation_requests r
          SET status = 'running',
              attempt_token = gen_random_uuid(),
              lease_owner = ${input.workerId},
              lease_expires_at = LEAST(
                r.deadline_at,
                clock_timestamp() + make_interval(secs => ${input.leaseSeconds})
              ),
              attempts = r.attempts + 1,
              started_at = COALESCE(r.started_at, clock_timestamp()),
              updated_at = clock_timestamp()
          FROM chosen
          WHERE r.id = chosen.id
          RETURNING r.id, r.tenant_id, r.case_id, r.correlation_id, r.request_hash,
                    r.input_hash, r.idempotency_key, r.schema_id, r.schema_version,
                    r.input_snapshot, r.adapter_id, r.adapter_version, r.attempt_token,
                    r.lease_expires_at, r.deadline_at, r.attempts, r.max_attempts`;
        const claimed = rows[0];
        if (!claimed) return null;
        // Ordering cursor advances only for the tenant actually served.
        await this.scheduler.markServed([claimed.tenant_id], WORK_CLASS.quotation, tx);
        return {
          requestId: claimed.id,
          tenantId: claimed.tenant_id,
          caseId: claimed.case_id,
          correlationId: claimed.correlation_id,
          requestHash: claimed.request_hash,
          inputHash: claimed.input_hash,
          idempotencyKey: claimed.idempotency_key,
          schemaId: claimed.schema_id,
          schemaVersion: claimed.schema_version,
          inputSnapshot: claimed.input_snapshot,
          adapterId: claimed.adapter_id,
          adapterVersion: claimed.adapter_version,
          attemptToken: claimed.attempt_token,
          leaseExpiresAt: claimed.lease_expires_at,
          deadlineAt: claimed.deadline_at,
          attempts: claimed.attempts,
          maxAttempts: claimed.max_attempts,
        } satisfies QuotationClaim;
      },
      { timeout: 15_000 },
    );
  }

  /** Fenced settlement. A stale attempt token changes nothing. */
  async settle(input: {
    requestId: string;
    attemptToken: string;
    settlement: QuotationSettlement;
  }): Promise<boolean> {
    return this.withTransaction(
      async (tx) => {
        const request = await tx.quotationRequest.findFirst({
          where: { id: input.requestId, status: 'running', attemptToken: input.attemptToken },
          select: { id: true, tenantId: true, caseId: true, inputHash: true, requestHash: true },
        });
        if (!request) return false;
        const terminal = input.settlement.status;
        const updated = await tx.quotationRequest.updateMany({
          where: { id: request.id, status: 'running', attemptToken: input.attemptToken },
          data: {
            status: terminal,
            stopReason:
              terminal === 'quoted'
                ? 'completed'
                : terminal === 'uncertain'
                  ? 'adapter_uncertain'
                  : terminal === 'rejected'
                    ? 'adapter_rejected'
                    : input.settlement.status === 'timed_out'
                      ? 'deadline_exceeded'
                      : 'adapter_failed',
            errorCode:
              input.settlement.status === 'failed' || input.settlement.status === 'timed_out'
                ? input.settlement.errorCode
                : null,
            ...(input.settlement.status === 'quoted' ||
            input.settlement.status === 'rejected' ||
            input.settlement.status === 'uncertain'
              ? {
                  result: input.settlement.result as Prisma.InputJsonValue,
                  resultHash: input.settlement.resultHash,
                }
              : {}),
            leaseOwner: null,
            leaseExpiresAt: null,
            finishedAt: new Date(),
            updatedAt: new Date(),
          },
        });
        if (updated.count !== 1) return false;

        if (
          input.settlement.status === 'quoted' ||
          input.settlement.status === 'rejected' ||
          input.settlement.status === 'uncertain'
        ) {
          const outcome = input.settlement.outcome;
          await tx.quotationResult.create({
            data: {
              tenantId: request.tenantId,
              caseId: request.caseId,
              requestId: request.id,
              adapterId: outcome.adapterId,
              adapterVersion: outcome.adapterVersion,
              status: input.settlement.status,
              simulated: true,
              options: outcome.options as Prisma.InputJsonValue,
              amounts: outcome.amounts as Prisma.InputJsonValue,
              warnings: outcome.warnings as Prisma.InputJsonValue,
              evidence: outcome.evidence as Prisma.InputJsonValue,
              resultHash: input.settlement.resultHash,
            },
          });
        }

        const caseStatus =
          input.settlement.status === 'quoted' ? 'quoted' : 'review_required';
        await tx.$executeRaw`
          UPDATE quotation_cases
          SET status = ${caseStatus}::quotation_case_status,
              status_reason = ${input.settlement.status},
              version = version + 1,
              updated_at = clock_timestamp()
          WHERE id = ${request.caseId}::uuid
            AND status = 'quoting'`;
        const settlement = input.settlement;
        const eventPayload =
          'resultHash' in settlement
            ? { requestHash: request.requestHash, resultHash: settlement.resultHash }
            : { requestHash: request.requestHash, errorCode: settlement.errorCode };
        await tx.quotationCaseEvent.create({
          data: {
            tenantId: request.tenantId,
            caseId: request.caseId,
            eventType: `quotation.${input.settlement.status}`,
            fromStatus: 'quoting',
            toStatus: caseStatus as never,
            requestId: request.id,
            payload: eventPayload,
          },
        });
        return true;
      },
      { timeout: 15_000 },
    );
  }

  async releaseForRetry(input: {
    requestId: string;
    attemptToken: string;
    errorCode: string;
  }): Promise<boolean> {
    const updated = await this.prisma.quotationRequest.updateMany({
      where: { id: input.requestId, status: 'running', attemptToken: input.attemptToken },
      data: {
        status: 'pending',
        attemptToken: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        errorCode: input.errorCode,
        updatedAt: new Date(),
      },
    });
    return updated.count === 1;
  }

  async recoverExpired(input: { maxAttempts: number; limit?: number }): Promise<{
    recovered: number;
    failed: number;
  }> {
    return this.withTransaction(async (tx) => {
      const expired = await tx.$queryRaw<
        Array<{ id: string; attempts: number; max_attempts: number; case_id: string; tenant_id: string }>
      >`
        SELECT id, attempts, max_attempts, case_id, tenant_id
        FROM quotation_requests
        WHERE status = 'running' AND lease_expires_at <= clock_timestamp()
        ORDER BY lease_expires_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT ${input.limit ?? 20}`;
      let recovered = 0;
      let failed = 0;
      for (const request of expired) {
        if (request.attempts >= request.max_attempts || request.attempts >= input.maxAttempts) {
          await tx.$executeRaw`
            UPDATE quotation_requests
            SET status = 'failed', error_code = 'quotation_lease_expired',
                stop_reason = 'lease_expired', attempt_token = NULL,
                lease_owner = NULL, lease_expires_at = NULL,
                finished_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE id = ${request.id}::uuid AND status = 'running'`;
          const moved = await tx.$queryRaw<Array<{ id: string }>>`
            UPDATE quotation_cases
            SET status = 'review_required', status_reason = 'quotation_failed',
                version = version + 1, updated_at = clock_timestamp()
            WHERE id = ${request.case_id}::uuid AND tenant_id = ${request.tenant_id}::uuid
              AND status = 'quoting'
            RETURNING id`;
          if (moved.length === 1) {
            await tx.quotationCaseEvent.create({
              data: {
                tenantId: request.tenant_id,
                caseId: request.case_id,
                eventType: 'quotation.failed',
                fromStatus: 'quoting',
                toStatus: 'review_required',
                requestId: request.id,
                payload: { errorCode: 'quotation_lease_expired' },
              },
            });
          }
          failed += 1;
          continue;
        }
        await tx.$executeRaw`
          UPDATE quotation_requests
          SET status = 'pending', attempt_token = NULL, lease_owner = NULL,
              lease_expires_at = NULL, error_code = 'quotation_lease_expired',
              updated_at = clock_timestamp()
          WHERE id = ${request.id}::uuid AND status = 'running'`;
        recovered += 1;
      }
      return { recovered, failed };
    });
  }

  async expireDeadlines(limit = 20): Promise<number> {
    return this.withTransaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{ id: string; case_id: string; tenant_id: string }>
      >`
        UPDATE quotation_requests
        SET status = 'timed_out', error_code = 'quotation_deadline_exceeded',
            stop_reason = 'deadline_exceeded', attempt_token = NULL,
            lease_owner = NULL, lease_expires_at = NULL,
            finished_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE id IN (
          SELECT id FROM quotation_requests
          WHERE status IN ('pending', 'running') AND deadline_at <= clock_timestamp()
          ORDER BY deadline_at ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        AND status IN ('pending', 'running')
        RETURNING id, case_id, tenant_id`;
      for (const request of rows) {
        const moved = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE quotation_cases
          SET status = 'review_required', status_reason = 'quotation_timed_out',
              version = version + 1, updated_at = clock_timestamp()
          WHERE id = ${request.case_id}::uuid AND tenant_id = ${request.tenant_id}::uuid
            AND status = 'quoting'
          RETURNING id`;
        if (moved.length === 1) {
          await tx.quotationCaseEvent.create({
            data: {
              tenantId: request.tenant_id,
              caseId: request.case_id,
              eventType: 'quotation.timed_out',
              fromStatus: 'quoting',
              toStatus: 'review_required',
              requestId: request.id,
              payload: { errorCode: 'quotation_deadline_exceeded' },
            },
          });
        }
      }
      return rows.length;
    });
  }

  async cancelRequest(input: {
    tenantId: string;
    requestId: string;
    actorUserId: string;
  }): Promise<{ kind: 'cancelled' } | { kind: 'not_found' } | { kind: 'terminal' }> {
    return this.withTransaction(async (tx) => {
      const request = await tx.quotationRequest.findFirst({
        where: { id: input.requestId, tenantId: input.tenantId },
        select: { id: true, status: true, caseId: true },
      });
      if (!request) return { kind: 'not_found' } as const;
      if (['quoted', 'rejected', 'uncertain', 'failed', 'timed_out', 'cancelled'].includes(request.status)) {
        return { kind: 'terminal' } as const;
      }
      const updated = await tx.quotationRequest.updateMany({
        where: { id: request.id, status: { in: ['pending', 'running'] } },
        data: {
          status: 'cancelled',
          stopReason: 'cancelled_by_actor',
          errorCode: 'quotation_cancelled',
          attemptToken: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          finishedAt: new Date(),
          updatedAt: new Date(),
        },
      });
      if (updated.count !== 1) return { kind: 'terminal' } as const;
      await tx.$executeRaw`
        UPDATE quotation_cases
        SET status = 'cancelled', status_reason = 'quotation_cancelled',
            cancelled_at = clock_timestamp(), version = version + 1,
            updated_at = clock_timestamp()
        WHERE id = ${request.caseId}::uuid AND tenant_id = ${input.tenantId}::uuid
          AND status = 'quoting'`;
      await tx.quotationCaseEvent.create({
        data: {
          tenantId: input.tenantId,
          caseId: request.caseId,
          eventType: 'quotation.cancelled',
          fromStatus: 'quoting',
          toStatus: 'cancelled',
          actorUserId: input.actorUserId,
          requestId: request.id,
          payload: { reason: 'cancelled_by_actor' },
        },
      });
      return { kind: 'cancelled' } as const;
    });
  }

  async cancelCase(input: {
    tenantId: string;
    caseId: string;
    actorUserId: string;
    expectedVersion?: number;
  }): Promise<
    | { kind: 'cancelled'; case: QuotationCaseView }
    | { kind: 'not_found' }
    | { kind: 'terminal' }
    | { kind: 'conflict' }
  > {
    return this.withTransaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{ id: string; status: string; version: number }>
      >`
        SELECT id, status::text AS status, version FROM quotation_cases
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.caseId}::uuid
        FOR UPDATE`;
      const current = rows[0];
      if (!current) return { kind: 'not_found' } as const;
      if (isTerminalStatus(current.status as QuotationCaseStatus)) {
        return { kind: 'terminal' } as const;
      }
      if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
        return { kind: 'conflict' } as const;
      }
      if (!canTransition(current.status as QuotationCaseStatus, 'cancelled')) {
        return { kind: 'conflict' } as const;
      }
      // A cancelled case cannot leave a live request behind: its attempt is
      // fenced out before the case becomes terminal.
      await tx.$executeRaw`
        UPDATE quotation_requests
        SET status = 'cancelled', stop_reason = 'case_cancelled',
            error_code = 'quotation_case_cancelled', attempt_token = NULL,
            lease_owner = NULL, lease_expires_at = NULL,
            finished_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE tenant_id = ${input.tenantId}::uuid AND case_id = ${input.caseId}::uuid
          AND status IN ('pending', 'running')`;
      await tx.quotationCase.update({
        where: { id: current.id },
        data: {
          status: 'cancelled',
          statusReason: 'cancelled_by_actor',
          cancelledAt: new Date(),
          version: { increment: 1 },
        },
      });
      await tx.quotationCaseEvent.create({
        data: {
          tenantId: input.tenantId,
          caseId: input.caseId,
          eventType: 'case.cancelled',
          fromStatus: current.status as never,
          toStatus: 'cancelled',
          actorUserId: input.actorUserId,
          payload: { reason: 'cancelled_by_actor' },
        },
      });
      const view = await tx.quotationCase.findFirstOrThrow({
        where: { id: input.caseId, tenantId: input.tenantId },
        select: QUOTATION_CASE_SELECT,
      });
      return { kind: 'cancelled', case: view } as const;
    });
  }

  async linkWorkflow(input: {
    tenantId: string;
    caseId: string;
    executionId: string;
    purpose: string;
    createdByUserId: string;
  }): Promise<{ kind: 'linked'; id: string } | { kind: 'duplicate' } | { kind: 'case_not_found' }> {
    return this.withTransaction(async (tx) => {
      const owns = await tx.quotationCase.findFirst({
        where: { id: input.caseId, tenantId: input.tenantId },
        select: { id: true },
      });
      if (!owns) return { kind: 'case_not_found' } as const;
      const existing = await tx.quotationCaseWorkflow.findFirst({
        where: { tenantId: input.tenantId, executionId: input.executionId },
        select: { id: true },
      });
      if (existing) return { kind: 'duplicate' } as const;
      const created = await tx.quotationCaseWorkflow.create({
        data: {
          tenantId: input.tenantId,
          caseId: input.caseId,
          executionId: input.executionId,
          purpose: input.purpose,
          createdByUserId: input.createdByUserId,
        },
        select: { id: true },
      });
      return { kind: 'linked', id: created.id } as const;
    });
  }
}
