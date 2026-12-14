import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from '../utils/app-error';
import { tenantWorkflowConfigurationScope } from '../services/workflows/workflow-configuration.scope';
import type { WorkflowConfigurationService } from '../services/workflows/workflow-configuration.service';

const CreateDefinitionSchema = z
  .object({
    name: z.string().min(1).max(150),
    slug: z.string().min(2).max(64),
    description: z.string().max(2000).optional(),
  })
  .strict();

const UpdateDefinitionSchema = z
  .object({
    name: z.string().min(1).max(150).optional(),
    description: z.string().max(2000).nullable().optional(),
    status: z.enum(['active', 'inactive']).optional(),
  })
  .strict();

const CreateVersionSchema = z
  .object({
    graph: z.unknown(),
    inputSchema: z.unknown(),
    outputSchema: z.unknown(),
  })
  .strict();

function invalid(): AppError {
  return new AppError('Invalid workflow request', 400, 'VALIDATION_ERROR');
}

function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw invalid();
  return result.data;
}

export class WorkflowConfigurationController {
  constructor(private readonly service: WorkflowConfigurationService) {}

  private scope(req: Request, access: 'read' | 'write' | 'publish') {
    if (!req.tenantContext) throw AppError.forbidden('Workspace context required');
    return tenantWorkflowConfigurationScope(req.tenantContext, access);
  }

  listDefinitions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await this.service.listDefinitions(this.scope(req, 'read'));
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  createDefinition = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parsed(CreateDefinitionSchema, req.body);
      const data = await this.service.createDefinition(this.scope(req, 'write'), body);
      res.status(201).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getDefinition = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await this.service.getDefinition(this.scope(req, 'read'), req.params.id);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  updateDefinition = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parsed(UpdateDefinitionSchema, req.body);
      const data = await this.service.updateDefinition(this.scope(req, 'write'), req.params.id, body);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  deactivateDefinition = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await this.service.deactivateDefinition(this.scope(req, 'write'), req.params.id);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  listVersions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await this.service.listVersions(this.scope(req, 'read'), req.params.id);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getVersion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await this.service.getVersion(
        this.scope(req, 'read'),
        req.params.id,
        req.params.versionId,
      );
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  createVersion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parsed(CreateVersionSchema, req.body);
      const data = await this.service.createVersion(this.scope(req, 'write'), req.params.id, body);
      res.status(201).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  publishVersion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await this.service.publishVersion(
        this.scope(req, 'publish'),
        req.params.id,
        req.params.versionId,
      );
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };
}
