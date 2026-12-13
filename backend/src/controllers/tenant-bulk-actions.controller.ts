import type { NextFunction, Request, Response } from 'express';
import { z, ZodError } from 'zod';
import type { TenantBulkActionService } from '../services/bulk/tenant-bulk-action.service';
import { AppError } from '../utils/app-error';

const JobId = z.string().uuid();
const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().uuid().optional(),
});

/**
 * Tenant-aware bulk HTTP boundary. The tenant is never read from the body:
 * X-Tenant-ID resolves a TenantContext and the service derives ownership from it.
 */
export class TenantBulkActionsController {
  constructor(private readonly service: TenantBulkActionService) {}

  private context(req: Request) {
    const context = req.tenantContext;
    if (!context) throw new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
    return context;
  }

  enqueue = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const requestKey = z.string().uuid().parse(req.get('Idempotency-Key'));
      const result = await this.service.enqueue(this.context(req), requestKey, req.body);
      res.status(202).json(result);
    } catch (error) {
      if (error instanceof ZodError) {
        res.status(400).json({ error: 'Solicitud masiva inválida', details: error.issues });
        return;
      }
      next(error);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const query = PageQuery.parse(req.query);
      res.json(await this.service.list(this.context(req), query));
    } catch (error) {
      if (error instanceof ZodError) {
        res.status(400).json({ error: 'Consulta inválida' });
        return;
      }
      next(error);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      res.json(await this.service.get(this.context(req), JobId.parse(req.params.jobId)));
    } catch (error) {
      if (error instanceof ZodError) {
        res.status(400).json({ error: 'Identificador inválido' });
        return;
      }
      next(error);
    }
  };

  items = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const query = PageQuery.parse(req.query);
      res.json(
        await this.service.items(
          this.context(req),
          JobId.parse(req.params.jobId),
          { limit: query.limit, ...(query.cursor ? { cursor: query.cursor } : {}) },
        ),
      );
    } catch (error) {
      if (error instanceof ZodError) {
        res.status(400).json({ error: 'Consulta inválida' });
        return;
      }
      next(error);
    }
  };
}
