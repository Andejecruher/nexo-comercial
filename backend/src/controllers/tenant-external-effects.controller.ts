import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from '../utils/app-error';
import type { TenantContext } from '../services/tenants/tenant-context.service';
import type {
  ExternalEffectReconciliationService,
} from '../services/external/external-effect-reconciliation.service';
import type {
  ExternalOperationApprovalService,
} from '../services/external/external-operation-approval.service';

const bindingParams = z.object({ bindingId: z.string().uuid() });
const reconciliationParams = z.object({ reconciliationId: z.string().uuid() });
const approvalParams = z.object({ approvalId: z.string().uuid() });

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
const approvalListQuery = z.object({
  status: z
    .enum(['pending', 'approved', 'rejected', 'expired', 'revoked', 'consumed'])
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const requestReconciliationBody = z.object({
  reconciliationKey: z.string().min(1).max(128),
  reason: z.string().min(1).max(200),
  correlationId: z.string().min(1).max(128).optional(),
});
const evidenceBody = z.object({
  evidenceKey: z.string().min(1).max(64),
  source: z.enum([
    'provider_status_response',
    'provider_receipt',
    'local_checkpoint',
    'operator_attestation',
    'unavailable',
  ]),
  reference: z.string().min(1).max(160).optional(),
  payloadDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  observedAt: z.string().datetime(),
  reason: z.string().min(1).max(200).optional(),
  detail: z
    .record(
      z.string(),
      z.union([z.string().max(200), z.number(), z.boolean(), z.null()]),
    )
    .optional(),
});
const decideReconciliationBody = z.object({
  outcome: z.enum([
    'confirmed_executed',
    'confirmed_not_executed',
    'insufficient_evidence',
    'contradictory_evidence',
  ]),
  reason: z.string().min(1).max(200),
  consumption: z
    .union([
      z.object({
        certainty: z.literal('known'),
        quantities: z
          .array(
            z.object({
              unit: z.string().min(1).max(32),
              quantity: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
            }),
          )
          .min(1)
          .max(10),
      }),
      z.object({ certainty: z.literal('unknown') }),
    ])
    .optional(),
});
const cancelBody = z.object({ reason: z.string().min(1).max(200) });

const requestApprovalBody = z.object({
  requestKey: z.string().min(1).max(128),
  executionPrincipalKind: z.enum(['user', 'service', 'ai', 'system']),
  executionPrincipalId: z.string().min(1).max(128),
  effectKind: z.enum([
    'workflow_step_effect',
    'ai_tool_call',
    'quotation_request',
    'outbox_event',
  ]),
  effectId: z.string().uuid(),
  providerId: z.string().min(1).max(64),
  operation: z.string().min(1).max(64),
  payload: z.record(z.string(), z.unknown()),
});
const decideApprovalBody = z.object({
  decision: z.enum(['approve', 'reject']),
  reason: z.string().min(1).max(200),
});

const contextOf = (req: Request): TenantContext => {
  if (!req.tenantContext) {
    throw new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
  }
  return req.tenantContext;
};

/**
 * Tenant-scoped surface for uncertain external effects, their reconciliation
 * and operation-specific human approvals.
 *
 * It never executes, re-sends, retries or compensates anything, never returns a
 * credential, token, lease or provider body, and never exposes another tenant.
 */
export class TenantExternalEffectsController {
  constructor(
    private readonly reconciliation: ExternalEffectReconciliationService,
    private readonly approvals: ExternalOperationApprovalService,
  ) {}

  listUncertain = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(200).json(await this.reconciliation.listUncertain(contextOf(req), listQuery.parse(req.query)));
    } catch (error) {
      next(error);
    }
  };

  getBinding = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { bindingId } = bindingParams.parse(req.params);
      res.status(200).json(await this.reconciliation.getBinding(contextOf(req), bindingId));
    } catch (error) {
      next(error);
    }
  };

  requestReconciliation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { bindingId } = bindingParams.parse(req.params);
      const result = await this.reconciliation.requestReconciliation(
        contextOf(req),
        bindingId,
        requestReconciliationBody.parse(req.body),
      );
      res.status(result.replayed ? 200 : 201).json(result);
    } catch (error) {
      next(error);
    }
  };

  getReconciliation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { reconciliationId } = reconciliationParams.parse(req.params);
      res
        .status(200)
        .json(await this.reconciliation.getReconciliation(contextOf(req), reconciliationId));
    } catch (error) {
      next(error);
    }
  };

  listEvidence = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { reconciliationId } = reconciliationParams.parse(req.params);
      res.status(200).json(await this.reconciliation.listEvidence(contextOf(req), reconciliationId));
    } catch (error) {
      next(error);
    }
  };

  attachEvidence = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { reconciliationId } = reconciliationParams.parse(req.params);
      res
        .status(201)
        .json(
          await this.reconciliation.attachEvidence(
            contextOf(req),
            reconciliationId,
            evidenceBody.parse(req.body),
          ),
        );
    } catch (error) {
      next(error);
    }
  };

  decideReconciliation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { reconciliationId } = reconciliationParams.parse(req.params);
      res
        .status(200)
        .json(
          await this.reconciliation.decide(
            contextOf(req),
            reconciliationId,
            decideReconciliationBody.parse(req.body),
          ),
        );
    } catch (error) {
      next(error);
    }
  };

  cancelReconciliation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { reconciliationId } = reconciliationParams.parse(req.params);
      res
        .status(200)
        .json(
          await this.reconciliation.cancel(contextOf(req), reconciliationId, cancelBody.parse(req.body)),
        );
    } catch (error) {
      next(error);
    }
  };

  listApprovals = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res
        .status(200)
        .json(await this.approvals.list(contextOf(req), approvalListQuery.parse(req.query)));
    } catch (error) {
      next(error);
    }
  };

  getApproval = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { approvalId } = approvalParams.parse(req.params);
      res.status(200).json(await this.approvals.get(contextOf(req), approvalId));
    } catch (error) {
      next(error);
    }
  };

  requestApproval = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.approvals.request(contextOf(req), requestApprovalBody.parse(req.body));
      res.status(result.replayed ? 200 : 201).json(result);
    } catch (error) {
      next(error);
    }
  };

  decideApproval = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { approvalId } = approvalParams.parse(req.params);
      res
        .status(200)
        .json(
          await this.approvals.decide(contextOf(req), approvalId, decideApprovalBody.parse(req.body)),
        );
    } catch (error) {
      next(error);
    }
  };

  revokeApproval = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { approvalId } = approvalParams.parse(req.params);
      res
        .status(200)
        .json(await this.approvals.revoke(contextOf(req), approvalId, cancelBody.parse(req.body)));
    } catch (error) {
      next(error);
    }
  };
}
