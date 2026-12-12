import type { NextFunction, Request, Response } from 'express';
import { z, ZodError } from 'zod';
import { tenantTemplateScope } from '../repositories/template-scope';
import type { PrismaService } from '../services/prisma.service';
import { TemplateManagementService } from '../services/templates/template-management.service';
import { templateInputSchema } from '../services/templates/template.schemas';
import { AppError, ValidationError } from '../utils/app-error';
import { parseMultipartForm } from '../utils/multipart';

const Uuid = z.string().uuid();
const TemplateId = z.string().regex(/^\d+$/).max(100);
const ListQuery = z.object({
  after: z.string().trim().min(1).max(2048).optional(),
  name: z.string().trim().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
const RemoveQuery = z.object({ name: z.string().regex(/^[a-z0-9_]+$/).max(512) });

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  try {
    return schema.parse(input);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ValidationError(
        'Invalid request',
        error.issues.map((issue) => ({
          path: issue.path.join('.') || 'request',
          message: issue.message,
        })),
      );
    }
    throw error;
  }
}

function requireContext(req: Request) {
  if (!req.tenantContext) {
    throw new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
  }
  return req.tenantContext;
}

/**
 * Tenant-aware template administration (Phase 2.6E).
 *
 * Every operation builds a branded template scope from the authorized
 * TenantContext. The line, WABA, template identity and credentials are resolved
 * server-side; a client-supplied WABA or phone number id is never accepted.
 * These are administration calls, distinct from message sends.
 */
export class TenantTemplatesController {
  constructor(private readonly prisma: PrismaService) {}

  private service(req: Request, access: 'read' | 'write'): TemplateManagementService {
    return new TemplateManagementService(
      this.prisma,
      tenantTemplateScope(requireContext(req), access),
    );
  }

  lines = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    res.json(await this.service(req, 'read').lines());
  };

  list = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const lineId = parse(Uuid, req.params.lineId);
    const query = parse(ListQuery, req.query);
    const service = this.service(req, 'read');
    const page = await service.list(lineId, query.after, {
      name: query.name,
      limit: query.limit,
    });
    res.json(page);
  };

  analytics = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const lineId = parse(Uuid, req.params.lineId);
    const templateId = parse(TemplateId, req.params.templateId);
    res.json(await this.service(req, 'read').analytics(lineId, templateId));
  };

  create = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const lineId = parse(Uuid, req.params.lineId);
    const input = parse(templateInputSchema, req.body);
    res.status(201).json(await this.service(req, 'write').create(lineId, input));
  };

  edit = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const lineId = parse(Uuid, req.params.lineId);
    const templateId = parse(TemplateId, req.params.templateId);
    const input = parse(templateInputSchema, req.body);
    res.json(await this.service(req, 'write').edit(lineId, templateId, input));
  };

  remove = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const lineId = parse(Uuid, req.params.lineId);
    const { name } = parse(RemoveQuery, req.query);
    res.json(await this.service(req, 'write').remove(lineId, name));
  };

  uploadSample = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const lineId = parse(Uuid, req.params.lineId);
    const file = parseMultipartForm(req).files.file;
    if (!file) throw AppError.badRequest('Archivo de muestra requerido');
    res.json(await this.service(req, 'write').uploadSample(lineId, file));
  };
}
