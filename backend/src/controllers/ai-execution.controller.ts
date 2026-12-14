import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  AI_EXECUTION_DENIAL_REASON,
  denialError,
} from '../ai/security/ai-execution-denials';
import type {
  AiExecutionProducer,
  AiExecutionReadOutcome,
  AiExecutionRequestOutcome,
} from '../services/ai/ai-execution-producer.service';

/**
 * Strict, closed admission schema. Unknown fields are rejected, not stripped:
 * `tenantId`, `actorId`, `permissions`, `capabilities`, `scope`, `principal`,
 * `toolName`, credentials or execution configuration can never enter the
 * request.
 */
const AdmissionSchema = z
  .object({
    messageId: z.string().uuid(),
    conversationId: z.string().uuid().optional(),
    agentId: z.string().uuid().optional(),
  })
  .strict();

function parseBody(body: unknown): z.infer<typeof AdmissionSchema> | undefined {
  const parsed = AdmissionSchema.safeParse(body);
  return parsed.success ? parsed.data : undefined;
}

function tenantOf(req: Request): { tenantId: string; actorUserId: string } | undefined {
  const context = req.tenantContext;
  const user = req.user;
  if (!context || context.kind !== 'tenant' || !user) return undefined;
  return { tenantId: context.tenantId, actorUserId: user.id };
}

function respond<T>(res: Response, outcome: AiExecutionReadOutcome<T>, status: number): void {
  if (outcome.kind === 'denied') {
    throw denialError(outcome.reason);
  }
  res.status(status).json({ success: true, data: outcome.value });
}

export class AiExecutionController {
  constructor(private readonly producer: AiExecutionProducer) {}

  request = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenant = tenantOf(req);
      if (!tenant) throw denialError(AI_EXECUTION_DENIAL_REASON.membershipInvalid);
      const body = parseBody(req.body);
      if (!body) throw denialError(AI_EXECUTION_DENIAL_REASON.invalidRequest);

      const outcome: AiExecutionRequestOutcome = await this.producer.request({
        ...tenant,
        messageId: body.messageId,
        conversationId: body.conversationId,
        agentId: body.agentId,
      });
      if (outcome.kind === 'denied') throw denialError(outcome.reason);

      res
        .status(202)
        .set('Cache-Control', 'private, no-store')
        .json({ success: true, data: outcome.admission });
    } catch (error) {
      next(error);
    }
  };

  status = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenant = tenantOf(req);
      if (!tenant) throw denialError(AI_EXECUTION_DENIAL_REASON.membershipInvalid);
      respond(
        res,
        await this.producer.status(tenant.actorUserId, tenant.tenantId, req.params.executionId),
        200,
      );
    } catch (error) {
      next(error);
    }
  };

  result = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenant = tenantOf(req);
      if (!tenant) throw denialError(AI_EXECUTION_DENIAL_REASON.membershipInvalid);
      respond(
        res,
        await this.producer.result(tenant.actorUserId, tenant.tenantId, req.params.executionId),
        200,
      );
    } catch (error) {
      next(error);
    }
  };

  cancel = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenant = tenantOf(req);
      if (!tenant) throw denialError(AI_EXECUTION_DENIAL_REASON.membershipInvalid);
      respond(
        res,
        await this.producer.cancel(tenant.actorUserId, tenant.tenantId, req.params.executionId),
        202,
      );
    } catch (error) {
      next(error);
    }
  };
}
