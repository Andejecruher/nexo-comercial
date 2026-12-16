import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from '../utils/app-error';
import type { TenantContext } from '../services/tenants/tenant-context.service';
import type { QuotationService } from '../services/quotations/quotation.service';
import { QUOTATION_CASE_STATUSES } from '../services/quotations/quotation.contract';

const caseParams = z.object({ caseId: z.string().uuid() });
const requestParams = z.object({ requestId: z.string().uuid() });
const fieldParams = z.object({
  caseId: z.string().uuid(),
  fieldName: z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/),
});
const createBody = z.object({
  quotationType: z.literal('vehicle').optional(),
  citizenId: z.string().uuid().optional(),
  conversationId: z.string().uuid().optional(),
  schemaVersion: z.number().int().min(1).max(1000).optional(),
});
const listQuery = z.object({
  status: z.enum(QUOTATION_CASE_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
const linkBody = z.object({
  attachmentId: z.string().uuid(),
  processingResultId: z.string().uuid().optional(),
  extractionResultId: z.string().uuid().optional(),
});
const fieldBody = z.object({
  value: z.union([z.string(), z.number(), z.boolean()]),
  source: z.enum(['operator', 'customer', 'confirm']),
  reason: z.string().min(1).max(200),
  expectedVersion: z.number().int().min(1).optional(),
});

const contextOf = (req: Request): TenantContext => {
  if (!req.tenantContext) {
    throw new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
  }
  return req.tenantContext;
};

/** Tenant-scoped quotation case surface. It never returns document text. */
export class TenantQuotationsController {
  constructor(private readonly service: QuotationService) {}

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(201).json(await this.service.createCase(contextOf(req), createBody.parse(req.body)));
    } catch (error) {
      next(error);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = listQuery.parse(req.query);
      res.status(200).json(await this.service.listCases(contextOf(req), query));
    } catch (error) {
      next(error);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { caseId } = caseParams.parse(req.params);
      res.status(200).json(await this.service.getCase(contextOf(req), caseId));
    } catch (error) {
      next(error);
    }
  };

  linkDocument = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { caseId } = caseParams.parse(req.params);
      res
        .status(200)
        .json(await this.service.linkDocument(contextOf(req), caseId, linkBody.parse(req.body)));
    } catch (error) {
      next(error);
    }
  };

  updateField = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { caseId, fieldName } = fieldParams.parse(req.params);
      res
        .status(200)
        .json(
          await this.service.updateField(contextOf(req), caseId, fieldName, fieldBody.parse(req.body)),
        );
    } catch (error) {
      next(error);
    }
  };

  missingInformation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { caseId } = caseParams.parse(req.params);
      res.status(200).json(await this.service.missingInformation(contextOf(req), caseId));
    } catch (error) {
      next(error);
    }
  };

  requestQuotation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { caseId } = caseParams.parse(req.params);
      const outcome = await this.service.requestQuotation(contextOf(req), caseId);
      res.status(outcome.replay ? 200 : 202).json(outcome);
    } catch (error) {
      next(error);
    }
  };

  getRequest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { requestId } = requestParams.parse(req.params);
      res.status(200).json(await this.service.getRequest(contextOf(req), requestId));
    } catch (error) {
      next(error);
    }
  };

  getResult = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { requestId } = requestParams.parse(req.params);
      res.status(200).json(await this.service.getResult(contextOf(req), requestId));
    } catch (error) {
      next(error);
    }
  };

  cancelRequest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { requestId } = requestParams.parse(req.params);
      res.status(200).json(await this.service.cancelRequest(contextOf(req), requestId));
    } catch (error) {
      next(error);
    }
  };

  cancelCase = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { caseId } = caseParams.parse(req.params);
      res.status(200).json(await this.service.cancelCase(contextOf(req), caseId));
    } catch (error) {
      next(error);
    }
  };
}
