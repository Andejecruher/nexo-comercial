import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import type { DocumentProcessingService } from '../services/documents/document-processing.service';
import type { StructuredExtractionService } from '../services/extraction/structured-extraction.service';
import { TenantDocumentsController } from '../controllers/tenant-documents.controller';
import { TenantExtractionsController } from '../controllers/tenant-extractions.controller';

export interface TenantDocumentsRouterOptions {
  contexts: TenantContextService;
  service: DocumentProcessingService;
  extractionService: StructuredExtractionService;
}

/**
 * Manual document processing and structured extraction only.
 *
 *   JWT -> active session -> TenantContext -> membership -> both permissions
 *   -> messaging_media capability -> gate -> own Attachment/result
 *   -> validation -> backpressure -> durable admission
 *
 * No route returns document or page text.
 */
export function createTenantDocumentsRouter(options: TenantDocumentsRouterOptions): Router {
  const router = Router();
  const controller = new TenantDocumentsController(options.service);
  const extractions = new TenantExtractionsController(options.extractionService);
  const read = requireTenantPermission(TENANT_MESSAGING_READ_PERMISSION_SLUG);
  const execute = requireTenantPermission(TENANT_AI_EXECUTION_PERMISSION_SLUG);
  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts));

  router.post('/attachments/:attachmentId/processing', read, execute, handle(controller.request));
  router.get('/processing/:jobId', read, execute, handle(controller.status));
  router.get('/processing/:jobId/result', read, execute, handle(controller.result));
  router.post('/processing/:jobId/cancel', read, execute, handle(controller.cancel));

  // Structured extraction: source is a succeeded processing result.
  router.post('/results/:resultId/extractions', read, execute, handle(extractions.request));
  router.get('/extractions/:extractionId', read, execute, handle(extractions.status));
  router.get('/extractions/:extractionId/result', read, execute, handle(extractions.result));
  router.post('/extractions/:extractionId/cancel', read, execute, handle(extractions.cancel));
  router.post(
    '/extractions/:extractionId/fields/:fieldName/confirm',
    read,
    execute,
    handle(extractions.confirm),
  );

  return router;
}
