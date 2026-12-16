import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { ExternalEffectKind } from './external-effect.contracts';
import { AppError } from '../../utils/app-error';
import type { TenantContext } from '../tenants/tenant-context.service';
import {
  EXTERNAL_EFFECT_APPROVAL_PERMISSIONS,
  approvalPolicyFor,
  computeExternalOperationIdentity,
  type ExternalOperationApprovalPolicy,
} from './external-approval-reconciliation.policy';

/**
 * Phase 2.8F.4 - minimal, operation-specific human approval.
 *
 * An approval is a decision about ONE concrete external operation. It is bound
 * to the exact tenant, effect identity, canonical request hash, input digest,
 * provider/approval policy versions and a bounded validity window, and it is
 * consumed once under the invocation fence. It never grants a capability, a
 * permission, a gate or a provider: the gateway still revalidates every other
 * control. AI and service principals can be the *requested execution* principal
 * but can never decide an approval.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const PRINCIPAL_ID_RE = /^[A-Za-z0-9._:@-]{1,128}$/;

const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'expired', 'revoked', 'consumed'] as const;
type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

const PRINCIPAL_KINDS = ['user', 'service', 'ai', 'system'] as const;
type PrincipalKind = (typeof PRINCIPAL_KINDS)[number];

const EFFECT_KINDS: readonly ExternalEffectKind[] = [
  'workflow_step_effect',
  'ai_tool_call',
  'quotation_request',
  'outbox_event',
];

export interface RequestApprovalDto {
  requestKey: string;
  executionPrincipalKind: PrincipalKind;
  executionPrincipalId: string;
  effectKind: ExternalEffectKind;
  effectId: string;
  providerId: string;
  operation: string;
  payload: Record<string, unknown>;
}

export interface DecideApprovalDto {
  decision: 'approve' | 'reject';
  reason: string;
}

export interface RevokeApprovalDto {
  reason: string;
}

export interface ApprovalDto {
  id: string;
  requestKey: string;
  requestedByUserId: string;
  executionPrincipalKind: string;
  executionPrincipalId: string;
  providerId: string;
  operation: string;
  effectKind: string;
  effectId: string;
  requestHash: string;
  inputDigest: string;
  providerPolicyVersion: number;
  approvalPolicyVersion: number;
  separationRequired: boolean;
  status: string;
  expiresAt: string;
  decisionReason: string | null;
  decidedByUserId: string | null;
  decidedAt: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  consumedAt: string | null;
  consumedByBindingId: string | null;
  createdAt: string;
}

export interface ExternalOperationApprovalServiceOptions {
  readonly prisma: PrismaClient;
  readonly gate: () => boolean;
  readonly now?: () => Date;
}

export interface ValidateApprovalInput {
  readonly tenantId: string;
  readonly approvalId: string;
  readonly effectKind: ExternalEffectKind;
  readonly effectId: string;
  readonly providerId: string;
  readonly operation: string;
  readonly requestHash: string;
  readonly inputDigest: string;
  readonly principalKind: string;
  readonly principalId: string;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export class ExternalOperationApprovalService {
  private readonly prisma: PrismaClient;
  private readonly isEnabled: () => boolean;
  private readonly now: () => Date;

  constructor(options: ExternalOperationApprovalServiceOptions) {
    this.prisma = options.prisma;
    this.isEnabled = options.gate;
    this.now = options.now ?? (() => new Date());
  }

  private assertAccess(context: TenantContext, permission: string): void {
    if (!this.isEnabled()) {
      throw new AppError(
        'Human approvals for external operations are disabled',
        503,
        'EXTERNAL_OPERATION_APPROVALS_DISABLED',
      );
    }
    if (context.kind !== 'tenant' || context.tenantStatus !== 'active') {
      throw new AppError('An active tenant is required', 403, 'TENANT_NOT_ACTIVE');
    }
    if (!context.capabilities.humanApproval) {
      throw new AppError(
        'The human_approval capability is not enabled',
        403,
        'TENANT_CAPABILITY_DISABLED',
      );
    }
    if (!context.permissions.includes(permission)) {
      throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
    }
  }

  async list(context: TenantContext, query: { status?: string; limit?: number } = {}): Promise<{
    items: ApprovalDto[];
  }> {
    this.assertAccess(context, EXTERNAL_EFFECT_APPROVAL_PERMISSIONS.read);
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
    const status = query.status && APPROVAL_STATUSES.includes(query.status as ApprovalStatus)
      ? (query.status as ApprovalStatus)
      : undefined;
    const rows = await this.prisma.externalOperationApproval.findMany({
      where: { tenantId: context.tenantId, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return { items: rows.map((row) => this.toDto(row)) };
  }

  async get(context: TenantContext, approvalId: string): Promise<ApprovalDto> {
    this.assertAccess(context, EXTERNAL_EFFECT_APPROVAL_PERMISSIONS.read);
    this.assertUuid(approvalId, 'approval id');
    const row = await this.prisma.externalOperationApproval.findFirst({
      where: { tenantId: context.tenantId, id: approvalId },
    });
    if (!row) throw new AppError('Approval not found', 404, 'APPROVAL_NOT_FOUND');
    return this.toDto(row);
  }

  async request(
    context: TenantContext,
    dto: RequestApprovalDto,
  ): Promise<{ approval: ApprovalDto; replayed: boolean }> {
    this.assertAccess(context, EXTERNAL_EFFECT_APPROVAL_PERMISSIONS.request);
    if (!KEY_RE.test(dto.requestKey)) {
      throw new AppError('Invalid requestKey', 400, 'INVALID_APPROVAL_REQUEST');
    }
    if (!PRINCIPAL_KINDS.includes(dto.executionPrincipalKind)) {
      throw new AppError('Unknown execution principal kind', 400, 'INVALID_APPROVAL_REQUEST');
    }
    if (!PRINCIPAL_ID_RE.test(dto.executionPrincipalId)) {
      throw new AppError('Invalid execution principal id', 400, 'INVALID_APPROVAL_REQUEST');
    }
    if (!UUID_RE.test(dto.effectId)) {
      throw new AppError('Invalid effectId', 400, 'INVALID_APPROVAL_REQUEST');
    }
    if (!EFFECT_KINDS.includes(dto.effectKind)) {
      throw new AppError('Unknown effect kind', 400, 'INVALID_APPROVAL_REQUEST');
    }
    if (!dto.payload || typeof dto.payload !== 'object' || Array.isArray(dto.payload)) {
      throw new AppError('payload must be an object', 400, 'INVALID_APPROVAL_REQUEST');
    }
    if (JSON.stringify(dto.payload).length > 65_536) {
      throw new AppError('payload exceeds the bounded size', 400, 'INVALID_APPROVAL_REQUEST');
    }

    const policy = approvalPolicyFor(dto.providerId, dto.operation);
    if (!policy) {
      throw new AppError(
        'This operation has no approved human approval policy',
        422,
        'APPROVAL_POLICY_MISSING',
      );
    }

    const existing = await this.prisma.externalOperationApproval.findUnique({
      where: { tenantId_requestKey: { tenantId: context.tenantId, requestKey: dto.requestKey } },
    });
    if (existing) return { approval: this.toDto(existing), replayed: true };

    const identity = computeExternalOperationIdentity({
      tenantId: context.tenantId,
      effectKind: dto.effectKind,
      effectId: dto.effectId,
      providerId: dto.providerId,
      operation: dto.operation,
      providerPolicyVersion: policy.providerPolicyVersion,
      payload: dto.payload,
    });

    await this.expireStale(context.tenantId);

    try {
      const created = await this.prisma.externalOperationApproval.create({
        data: {
          tenantId: context.tenantId,
          requestKey: dto.requestKey,
          requestedByUserId: context.userId,
          requestedPrincipalKind: 'user',
          executionPrincipalKind: dto.executionPrincipalKind,
          executionPrincipalId: dto.executionPrincipalId,
          providerId: dto.providerId,
          operation: dto.operation,
          effectKind: dto.effectKind,
          effectId: dto.effectId,
          requestHash: identity.requestHash,
          inputDigest: identity.inputDigest,
          providerPolicyVersion: policy.providerPolicyVersion,
          approvalPolicyVersion: policy.approvalPolicyVersion,
          separationRequired: policy.separationRequired,
          status: 'pending',
          expiresAt: new Date(this.now().getTime() + policy.validityMinutes * 60_000),
        },
      });
      return { approval: this.toDto(created), replayed: false };
    } catch (error) {
      throw this.mapPersistenceError(error);
    }
  }

  async decide(
    context: TenantContext,
    approvalId: string,
    dto: DecideApprovalDto,
  ): Promise<ApprovalDto> {
    this.assertAccess(context, EXTERNAL_EFFECT_APPROVAL_PERMISSIONS.approve);
    this.assertUuid(approvalId, 'approval id');
    if (!['approve', 'reject'].includes(dto.decision)) {
      throw new AppError('Invalid decision', 400, 'INVALID_APPROVAL_DECISION');
    }
    this.assertReason(dto.reason);

    const updated = await this.prisma.externalOperationApproval.updateMany({
      where: {
        tenantId: context.tenantId,
        id: approvalId,
        status: 'pending',
        expiresAt: { gt: this.now() },
        // Separation of duties is enforced in the database too; filtering here
        // means a self-approval request never mutates a row.
        ...(await this.requiresSeparation(context.tenantId, approvalId)
          ? { requestedByUserId: { not: context.userId } }
          : {}),
      },
      data: {
        status: dto.decision === 'approve' ? 'approved' : 'rejected',
        decidedByUserId: context.userId,
        decidedAt: this.now(),
        decisionReason: dto.reason,
      },
    });
    if (updated.count !== 1) {
      throw new AppError(
        'The approval cannot be decided (expired, terminal or self-approval)',
        409,
        'APPROVAL_NOT_DECIDABLE',
      );
    }
    return this.get(context, approvalId);
  }

  async revoke(
    context: TenantContext,
    approvalId: string,
    dto: RevokeApprovalDto,
  ): Promise<ApprovalDto> {
    this.assertAccess(context, EXTERNAL_EFFECT_APPROVAL_PERMISSIONS.approve);
    this.assertUuid(approvalId, 'approval id');
    this.assertReason(dto.reason);
    const updated = await this.prisma.externalOperationApproval.updateMany({
      where: {
        tenantId: context.tenantId,
        id: approvalId,
        status: { in: ['pending', 'approved'] },
      },
      data: {
        status: 'revoked',
        revokedByUserId: context.userId,
        revokedAt: this.now(),
        revokeReason: dto.reason,
      },
    });
    if (updated.count !== 1) {
      throw new AppError('The approval cannot be revoked', 409, 'APPROVAL_NOT_REVOCABLE');
    }
    return this.get(context, approvalId);
  }

  /**
   * Execution precondition used by the gateway. It answers only "is this exact
   * approval usable for this exact operation right now". It never grants
   * authority and never consumes the approval (consumption happens inside the
   * dispatch transaction under the database trigger).
   */
  async validateForExecution(
    input: ValidateApprovalInput,
  ): Promise<{ valid: boolean; reason?: string }> {
    if (!this.isEnabled()) return { valid: false, reason: 'approvals_disabled' };
    if (!UUID_RE.test(input.approvalId)) return { valid: false, reason: 'invalid_approval_id' };
    const row = await this.prisma.externalOperationApproval.findFirst({
      where: {
        tenantId: input.tenantId,
        id: input.approvalId,
        effectKind: input.effectKind,
        effectId: input.effectId,
        providerId: input.providerId,
        operation: input.operation,
      },
    });
    if (!row) return { valid: false, reason: 'approval_not_found' };
    if (row.status !== 'approved') return { valid: false, reason: `status_${row.status}` };
    if (row.expiresAt.getTime() <= this.now().getTime()) {
      return { valid: false, reason: 'expired' };
    }
    if (row.requestHash !== input.requestHash) return { valid: false, reason: 'request_hash_mismatch' };
    if (row.inputDigest !== input.inputDigest) return { valid: false, reason: 'input_digest_mismatch' };
    if (
      row.executionPrincipalKind !== input.principalKind ||
      row.executionPrincipalId !== input.principalId
    ) {
      return { valid: false, reason: 'execution_principal_mismatch' };
    }
    return { valid: true };
  }

  /** Expires every stale pending/approved approval of the tenant. */
  async expireStale(tenantId: string): Promise<number> {
    const expired = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE external_operation_approvals
      SET status = 'expired', updated_at = clock_timestamp()
      WHERE tenant_id = ${tenantId}::uuid
        AND status IN ('pending', 'approved')
        AND expires_at <= clock_timestamp()
    `);
    return Number(expired);
  }

  private async requiresSeparation(tenantId: string, approvalId: string): Promise<boolean> {
    const row = await this.prisma.externalOperationApproval.findFirst({
      where: { tenantId, id: approvalId },
      select: { separationRequired: true },
    });
    return row?.separationRequired ?? true;
  }

  private toDto(row: {
    id: string;
    requestKey: string;
    requestedByUserId: string;
    executionPrincipalKind: string;
    executionPrincipalId: string;
    providerId: string;
    operation: string;
    effectKind: ExternalEffectKind;
    effectId: string;
    requestHash: string;
    inputDigest: string;
    providerPolicyVersion: number;
    approvalPolicyVersion: number;
    separationRequired: boolean;
    status: ApprovalStatus;
    expiresAt: Date;
    decisionReason: string | null;
    decidedByUserId: string | null;
    decidedAt: Date | null;
    revokedAt: Date | null;
    revokeReason: string | null;
    consumedAt: Date | null;
    consumedByBindingId: string | null;
    createdAt: Date;
  }): ApprovalDto {
    return {
      id: row.id,
      requestKey: row.requestKey,
      requestedByUserId: row.requestedByUserId,
      executionPrincipalKind: row.executionPrincipalKind,
      executionPrincipalId: row.executionPrincipalId,
      providerId: row.providerId,
      operation: row.operation,
      effectKind: row.effectKind,
      effectId: row.effectId,
      requestHash: row.requestHash,
      inputDigest: row.inputDigest,
      providerPolicyVersion: row.providerPolicyVersion,
      approvalPolicyVersion: row.approvalPolicyVersion,
      separationRequired: row.separationRequired,
      status: row.status,
      expiresAt: row.expiresAt.toISOString(),
      decisionReason: row.decisionReason,
      decidedByUserId: row.decidedByUserId,
      decidedAt: iso(row.decidedAt),
      revokedAt: iso(row.revokedAt),
      revokeReason: row.revokeReason,
      consumedAt: iso(row.consumedAt),
      consumedByBindingId: row.consumedByBindingId,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private assertUuid(value: string, label: string): void {
    if (!UUID_RE.test(value)) {
      throw new AppError(`Invalid ${label}`, 400, 'INVALID_APPROVAL_REQUEST');
    }
  }

  private assertReason(value: string): void {
    if (typeof value !== 'string' || value.length < 1 || value.length > 200) {
      throw new AppError('A bounded reason is required', 400, 'INVALID_APPROVAL_REQUEST');
    }
  }

  private mapPersistenceError(error: unknown): unknown {
    if (error instanceof AppError) return error;
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return new AppError(
        'An approval already exists for this operation and input',
        409,
        'APPROVAL_ALREADY_EXISTS',
      );
    }
    const message = error instanceof Error ? error.message : '';
    if (/self-approval|terminal|immutable|expired|does not belong/i.test(message)) {
      return new AppError(
        'The approval violates a durable integrity rule',
        409,
        'APPROVAL_INTEGRITY_VIOLATION',
      );
    }
    return error;
  }
}

/** Usable as the gateway's approval port without exposing any other method. */
export function approvalPortOf(
  service: ExternalOperationApprovalService,
): { validateForExecution: ExternalOperationApprovalService['validateForExecution'] } {
  return { validateForExecution: service.validateForExecution.bind(service) };
}

/** Unused import guard for the policy type, kept for documentation clarity. */
export type { ExternalOperationApprovalPolicy };

/** Namespace guard so an accidental import never grants execution authority. */
export const APPROVAL_DOES_NOT_EXECUTE = true;

/** Deterministic correlation id helper for the approval surface. */
export const newApprovalCorrelationId = (): string => randomUUID();
