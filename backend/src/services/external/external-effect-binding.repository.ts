import {
  ExternalEffectEvidenceKind as PrismaEvidenceKind,
  ExternalEffectKind as PrismaEffectKind,
  ExternalEffectStatus as PrismaEffectStatus,
  Prisma,
  ResourceBudgetUnit as PrismaBudgetUnit,
  type PrismaClient,
} from '@prisma/client';
import { ExternalEffectError } from './external-effect.contracts';
import type {
  ExternalEffectBindingPort,
  ExternalEffectBindingStatus,
  ExternalEffectKind,
  ExternalEffectTerminalStatus,
  OpenBindingRecord,
  OpenDispatchCommand,
} from './external-effect.contracts';

/**
 * Phase 2.8F.3 - durable external effect binding repository.
 *
 * The intent (`authorized` -> `in_flight`) is committed BEFORE any provider
 * call. Database triggers own the integrity rules (owner, credential scope,
 * immutable identity/snapshot, closed lifecycle, budget hold binding), so a
 * repository bug still cannot bypass them. A stale attempt token updates zero
 * rows and can never settle another attempt.
 */
export type OpenDispatchInput = OpenDispatchCommand;

export type OpenDispatchResult =
  | { readonly kind: 'dispatched'; readonly bindingId: string }
  | { readonly kind: 'existing'; readonly record: OpenBindingRecord };

type BindingRow = Prisma.ExternalEffectBindingGetPayload<Record<string, never>>;

function toRecord(row: BindingRow): OpenBindingRecord {
  return {
    bindingId: row.id,
    tenantId: row.tenantId,
    effectKind: row.effectKind as ExternalEffectKind,
    effectId: row.effectId,
    providerId: row.providerId,
    operation: row.operation,
    credentialReferenceId: row.credentialReferenceId,
    credentialVersion: row.credentialVersion,
    attemptToken: row.attemptToken,
    attemptOrdinal: row.attemptOrdinal,
    idempotencyMode: row.idempotencyMode,
    idempotencyKey: row.idempotencyKey,
    requestHash: row.requestHash,
    status: row.status as ExternalEffectBindingStatus,
    resultHash: row.resultHash,
    errorCode: row.errorCode,
  };
}

export class ExternalEffectBindingRepository implements ExternalEffectBindingPort {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Commits the durable intent plus its budget holds and marks it `in_flight`.
   * A unique conflict on the idempotency identity returns the existing binding
   * instead of opening a second attempt.
   */
  async openDispatch(input: OpenDispatchInput): Promise<OpenDispatchResult> {
    if (input.reservations.length === 0) {
      throw new Error('A durable budget hold is required before dispatch');
    }
    try {
      const bindingId = await this.prisma.$transaction(async (tx) => {
        const created = await tx.externalEffectBinding.create({
          data: {
            tenantId: input.tenantId,
            effectKind: input.effectKind as PrismaEffectKind,
            effectId: input.effectId,
            // Verifiable ownership: the composite FK proves the job belongs to
            // this tenant. A CHECK ties it to effect_id and the effect kind.
            structuredExtractionJobId:
              input.effectKind === 'structured_extraction_job' ? input.effectId : null,
            providerId: input.providerId,
            operation: input.operation,
            credentialReferenceId: input.credentialReferenceId,
            credentialVersion: input.credentialVersion,
            attemptToken: input.attemptToken,
            attemptOrdinal: input.attemptOrdinal,
            idempotencyMode: input.idempotencyMode,
            idempotencyKey: input.idempotencyKey,
            requestHash: input.requestHash,
            intentSnapshot: input.intentSnapshot as Prisma.InputJsonValue,
            principalKind: input.principalKind,
            principalId: input.principalId,
            correlationId: input.correlationId,
            approvalRequestHash: input.approvalRequestHash ?? null,
            approvalInputDigest: input.approvalInputDigest ?? null,
            status: PrismaEffectStatus.authorized,
          },
          select: { id: true },
        });

        await tx.externalEffectBudgetBinding.createMany({
          data: input.reservations.map((reservation) => ({
            tenantId: input.tenantId,
            bindingId: created.id,
            reservationId: reservation.reservationId,
            unit: reservation.unit as PrismaBudgetUnit,
          })),
        });

        await tx.externalEffectEvidence.create({
          data: {
            tenantId: input.tenantId,
            bindingId: created.id,
            evidenceKey: 'authorized',
            evidenceKind: PrismaEvidenceKind.authorized,
            actor: input.actor,
            detail: {
              idempotencyMode: input.idempotencyMode,
              credentialVersion: input.credentialVersion,
              reservationCount: input.reservations.length,
            },
          },
        });

        if (input.approvalId) {
          const consumed = await tx.externalOperationApproval.updateMany({
            where: {
              tenantId: input.tenantId,
              id: input.approvalId,
              status: 'approved',
            },
            data: {
              status: 'consumed',
              consumedAt: new Date(),
              consumedByBindingId: created.id,
            },
          });
          if (consumed.count !== 1) {
            throw new ExternalEffectError(
              'approval_rejected',
              'The approval is no longer usable for this dispatch',
            );
          }
        }

        await tx.externalEffectBinding.update({
          where: { tenantId_id: { tenantId: input.tenantId, id: created.id } },
          data: { status: PrismaEffectStatus.in_flight },
        });

        await tx.externalEffectEvidence.create({
          data: {
            tenantId: input.tenantId,
            bindingId: created.id,
            evidenceKey: 'dispatched',
            evidenceKind: PrismaEvidenceKind.dispatched,
            actor: input.actor,
            detail: { attemptOrdinal: input.attemptOrdinal },
          },
        });

        return created.id;
      });
      return { kind: 'dispatched', bindingId };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.externalEffectBinding.findUnique({
          where: {
            tenantId_providerId_operation_idempotencyKey: {
              tenantId: input.tenantId,
              providerId: input.providerId,
              operation: input.operation,
              idempotencyKey: input.idempotencyKey,
            },
          },
        });
        if (existing) {
          return { kind: 'existing', record: toRecord(existing) };
        }
      }
      throw error;
    }
  }

  async readById(tenantId: string, bindingId: string): Promise<OpenBindingRecord | null> {
    const row = await this.prisma.externalEffectBinding.findUnique({
      where: { tenantId_id: { tenantId, id: bindingId } },
    });
    return row ? toRecord(row) : null;
  }

  /**
   * Fenced settlement of an in-flight attempt. Returns `applied: false` when
   * the attempt token is stale or the binding is no longer in flight; nothing
   * is written in that case.
   */
  async completeInFlight(input: {
    readonly tenantId: string;
    readonly bindingId: string;
    readonly attemptToken: string;
    readonly status: Extract<ExternalEffectTerminalStatus, 'confirmed' | 'failed' | 'uncertain'>;
    readonly errorCode?: string;
    readonly resultHash?: string;
    readonly httpStatus?: number;
    readonly responseBytes?: number;
    readonly actor: string;
    readonly detail?: Readonly<Record<string, unknown>>;
  }): Promise<{ readonly applied: boolean }> {
    const finishedAt = new Date();
    const data: Prisma.ExternalEffectBindingUpdateManyMutationInput = {
      status: input.status as PrismaEffectStatus,
      finishedAt,
      ...(input.status === 'confirmed'
        ? {
            resultHash: input.resultHash ?? null,
            httpStatus: input.httpStatus ?? null,
            responseBytes: input.responseBytes ?? null,
            errorCode: null,
          }
        : {
            errorCode: input.errorCode ?? null,
            resultHash: null,
          }),
    };
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.externalEffectBinding.updateMany({
        where: {
          id: input.bindingId,
          tenantId: input.tenantId,
          attemptToken: input.attemptToken,
          status: PrismaEffectStatus.in_flight,
        },
        data,
      });
      if (updated.count !== 1) return { applied: false };

      await tx.externalEffectEvidence.create({
        data: {
          tenantId: input.tenantId,
          bindingId: input.bindingId,
          evidenceKey:
            input.status === 'confirmed'
              ? 'response'
              : input.status === 'uncertain'
                ? 'contained'
                : 'denied',
          evidenceKind:
            input.status === 'confirmed'
              ? PrismaEvidenceKind.response
              : input.status === 'uncertain'
                ? PrismaEvidenceKind.contained
                : PrismaEvidenceKind.denied,
          actor: input.actor,
          reason: input.errorCode ?? null,
          detail: (input.detail ?? {}) as Prisma.InputJsonValue,
        },
      });
      return { applied: true };
    });
  }
}
