import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from '../utils/app-error';
import { tenantWorkflowExecutionScope } from '../services/workflows/workflow-execution.scope';
import type { WorkflowExecutionService } from '../services/workflows/workflow-execution.service';

/**
 * Phase 2.8D.2C - HTTP boundary for durable workflow executions.
 *
 * The tenant, the actor and the pinned version are resolved on the server. The
 * body can select an owned published version and provide input, but it can
 * never provide a tenant, a principal, a permission, a scope or credentials as
 * authority.
 */

const StartExecutionSchema = z
  .object({
    input: z.record(z.string(), z.unknown()),
    idempotencyKey: z.string().min(1).max(128),
    versionId: z.string().uuid().optional(),
    correlationId: z.string().uuid().optional(),
    deadlineSeconds: z.number().int().min(1).max(3600).optional(),
  })
  .strict();

const CancelExecutionSchema = z
  .object({ reason: z.string().min(1).max(100).optional() })
  .strict();

/**
 * Manual wait resume. The body can only deliver a bounded payload under an
 * idempotency key: it never names a tenant, an actor, a principal, a scope, a
 * permission or a different step.
 */
const ResumeWaitSchema = z
  .object({
    payload: z.record(z.string(), z.unknown()),
    idempotencyKey: z.string().min(1).max(128),
  })
  .strict();

function invalid(): AppError {
  return new AppError('Invalid workflow execution request', 400, 'VALIDATION_ERROR');
}

function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw invalid();
  return result.data;
}

export class WorkflowExecutionController {
  constructor(private readonly service: WorkflowExecutionService) {}

  private scope(req: Request, access: 'start' | 'read' | 'cancel' | 'resume') {
    if (!req.tenantContext) throw AppError.forbidden('Workspace context required');
    return tenantWorkflowExecutionScope(req.tenantContext, access);
  }

  start = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parsed(StartExecutionSchema, req.body);
      const outcome = await this.service.start(this.scope(req, 'start'), {
        definitionId: req.params.definitionId,
        input: body.input,
        idempotencyKey: body.idempotencyKey,
        ...(body.versionId !== undefined ? { versionId: body.versionId } : {}),
        ...(body.correlationId !== undefined ? { correlationId: body.correlationId } : {}),
        ...(body.deadlineSeconds !== undefined ? { deadlineSeconds: body.deadlineSeconds } : {}),
      });
      res.status(outcome.replay ? 200 : 202).json({
        success: true,
        data: outcome.execution,
        meta: { replay: outcome.replay, stepCount: outcome.stepCount },
      });
    } catch (error) {
      next(error);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await this.service.get(this.scope(req, 'read'), req.params.executionId);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  steps = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await this.service.steps(this.scope(req, 'read'), req.params.executionId);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  result = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await this.service.result(this.scope(req, 'read'), req.params.executionId);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  waits = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await this.service.waits(this.scope(req, 'read'), req.params.executionId);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  resume = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parsed(ResumeWaitSchema, req.body);
      const outcome = await this.service.resume(
        this.scope(req, 'resume'),
        req.params.executionId,
        req.params.waitId,
        body.payload,
        body.idempotencyKey,
      );
      res.status(outcome.replay ? 200 : 202).json({
        success: true,
        data: outcome,
        meta: { replay: outcome.replay },
      });
    } catch (error) {
      next(error);
    }
  };

  cancel = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parsed(CancelExecutionSchema, req.body ?? {});
      const outcome = await this.service.cancel(
        this.scope(req, 'cancel'),
        req.params.executionId,
        body.reason ?? 'cancelled_by_actor',
      );
      res.status(200).json({
        success: true,
        data: outcome.execution,
        meta: { changed: outcome.changed },
      });
    } catch (error) {
      next(error);
    }
  };
}
