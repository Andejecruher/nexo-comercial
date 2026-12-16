import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from '../utils/app-error';
import type { TenantContext } from '../services/tenants/tenant-context.service';
import type { DocumentProcessingService } from '../services/documents/document-processing.service';

const params = z.object({ jobId: z.string().uuid() });
const attachmentParams = z.object({ attachmentId: z.string().uuid() });

const contextOf = (req: Request): TenantContext => {
  if (!req.tenantContext) {
    throw new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
  }
  return req.tenantContext;
};

/** Tenant-scoped private document processing surface. No text download route. */
export class TenantDocumentsController {
  constructor(private readonly service: DocumentProcessingService) {}

  request = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { attachmentId } = attachmentParams.parse(req.params);
      const outcome = await this.service.requestProcessing(contextOf(req), attachmentId);
      res.status(outcome.replay ? 200 : 202).json(outcome);
    } catch (error) {
      next(error);
    }
  };

  status = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { jobId } = params.parse(req.params);
      res.status(200).json(await this.service.getProcessing(contextOf(req), jobId));
    } catch (error) {
      next(error);
    }
  };

  result = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { jobId } = params.parse(req.params);
      res.status(200).json(await this.service.getResultMetadata(contextOf(req), jobId));
    } catch (error) {
      next(error);
    }
  };

  cancel = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { jobId } = params.parse(req.params);
      res.status(200).json(await this.service.cancelProcessing(contextOf(req), jobId));
    } catch (error) {
      next(error);
    }
  };
}
