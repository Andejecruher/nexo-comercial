import type { NextFunction, Request, Response } from 'express';
import { AuditService } from '../services/audit.service';
import type { PrismaService } from '../services/prisma.service';

const correlationIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Audit for AI configuration mutations (Phase 2.8B).
 *
 * Records actor, tenant, operation, resource id, HTTP method/path and
 * correlation id after a successful response. It never records request or
 * response bodies: prompts, credentials and header values must not reach the
 * audit log. Before/after field snapshots are deliberately out of scope.
 */
export function auditAiConfiguration(
  prisma: PrismaService,
  operation: string,
): (req: Request, res: Response, next: NextFunction) => void {
  const audit = new AuditService(prisma);
  return (req, res, next) => {
    res.on('finish', () => {
      if (res.statusCode < 200 || res.statusCode >= 300) return;
      const tenantId =
        req.tenantContext?.kind === 'tenant' ? req.tenantContext.tenantId : null;
      const correlationId = req.headers['x-correlation-id'];
      void audit
        .log({
          actorId: req.user?.id ?? null,
          action: 'ai.configuration.change',
          targetType: 'ai_configuration',
          targetId: req.params.id ?? null,
          metadata: {
            operation,
            tenantId,
            method: req.method,
            path: req.baseUrl + req.path,
            correlationId:
              typeof correlationId === 'string' && correlationIdPattern.test(correlationId)
                ? correlationId
                : null,
          },
        })
        .catch(() => undefined);
    });
    next();
  };
}
