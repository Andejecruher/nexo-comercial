import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from '../utils/app-error';
import type { TenantContext } from '../services/tenants/tenant-context.service';
import type { StructuredExtractionService } from '../services/extraction/structured-extraction.service';
import type { JsonScalar } from '../services/extraction/extraction-field.contract';

const resultParams = z.object({ resultId: z.string().uuid() });
const extractionParams = z.object({ extractionId: z.string().uuid() });
const fieldParams = z.object({
  extractionId: z.string().uuid(),
  fieldName: z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/),
});
const requestBody = z.object({
  schemaId: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
  schemaVersion: z.number().int().min(1).max(1000),
});
const confirmBody = z.object({
  reason: z.string().min(1).max(200),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
});

const contextOf = (req: Request): TenantContext => {
  if (!req.tenantContext) {
    throw new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
  }
  return req.tenantContext;
};

/** Tenant-scoped structured extraction surface. It never returns page text. */
export class TenantExtractionsController {
  constructor(private readonly service: StructuredExtractionService) {}

  request = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { resultId } = resultParams.parse(req.params);
      const body = requestBody.parse(req.body);
      const outcome = await this.service.requestExtraction(contextOf(req), resultId, body);
      res.status(outcome.replay ? 200 : 202).json(outcome);
    } catch (error) {
      next(error);
    }
  };

  status = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { extractionId } = extractionParams.parse(req.params);
      res.status(200).json(await this.service.getExtraction(contextOf(req), extractionId));
    } catch (error) {
      next(error);
    }
  };

  result = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { extractionId } = extractionParams.parse(req.params);
      res.status(200).json(await this.service.getResult(contextOf(req), extractionId));
    } catch (error) {
      next(error);
    }
  };

  cancel = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { extractionId } = extractionParams.parse(req.params);
      res.status(200).json(await this.service.cancelExtraction(contextOf(req), extractionId));
    } catch (error) {
      next(error);
    }
  };

  confirm = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { extractionId, fieldName } = fieldParams.parse(req.params);
      const body = confirmBody.parse(req.body);
      res.status(200).json(
        await this.service.confirmField(contextOf(req), extractionId, fieldName, {
          reason: body.reason,
          value: body.value as JsonScalar | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };
}
