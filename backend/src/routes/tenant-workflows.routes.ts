import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { WorkflowConfigurationController } from '../controllers/workflow-configuration.controller';
import { WorkflowExecutionController } from '../controllers/workflow-execution.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_WORKFLOWS_CONFIGURATION_MANAGE_PERMISSION_SLUG,
  TENANT_WORKFLOWS_CONFIGURATION_PUBLISH_PERMISSION_SLUG,
  TENANT_WORKFLOWS_CONFIGURATION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_RESUME_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { PrismaService } from '../services/prisma.service';
import { WorkflowConfigurationService } from '../services/workflows/workflow-configuration.service';
import {
  WorkflowExecutionService,
  type WorkflowExecutionServiceOptions,
} from '../services/workflows/workflow-execution.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';

export interface TenantWorkflowsRouterOptions {
  prisma: PrismaService;
  contexts: TenantContextService;
  execution?: WorkflowExecutionServiceOptions;
}

/**
 * Phase 2.8D.2C - workflow configuration AND durable execution routes.
 *
 *   JWT -> active session -> TenantContext -> RBAC -> branded tenant scope -> service
 *
 * Configuration never grants execution: starting additionally requires the
 * `workflows_execution` capability (which ANDs the global
 * TENANT_WORKFLOW_EXECUTION_ENABLED gate) and a running consumer. Reads and
 * cancellation stay available so admitted work can always be inspected/stopped.
 */
export function createTenantWorkflowsRouter(options: TenantWorkflowsRouterOptions): Router {
  const router = Router();
  const configuration = new WorkflowConfigurationController(
    new WorkflowConfigurationService(options.prisma),
  );
  const execution = new WorkflowExecutionController(
    new WorkflowExecutionService(options.prisma, options.execution),
  );
  const read = requireTenantPermission(TENANT_WORKFLOWS_CONFIGURATION_READ_PERMISSION_SLUG);
  const manage = requireTenantPermission(TENANT_WORKFLOWS_CONFIGURATION_MANAGE_PERMISSION_SLUG);
  const publish = requireTenantPermission(TENANT_WORKFLOWS_CONFIGURATION_PUBLISH_PERMISSION_SLUG);
  const executionStart = requireTenantPermission(TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG);
  const executionRead = requireTenantPermission(TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG);
  const executionCancel = requireTenantPermission(TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG);
  const executionResume = requireTenantPermission(TENANT_WORKFLOWS_EXECUTION_RESUME_PERMISSION_SLUG);

  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts));

  // Execution routes are declared before the `/:id` configuration routes.
  router.post('/:definitionId/executions', executionStart, handle(execution.start));
  router.get('/executions/:executionId', executionRead, handle(execution.get));
  router.get('/executions/:executionId/steps', executionRead, handle(execution.steps));
  router.get('/executions/:executionId/result', executionRead, handle(execution.result));
  router.get('/executions/:executionId/waits', executionRead, handle(execution.waits));
  router.post(
    '/executions/:executionId/waits/:waitId/resume',
    executionResume,
    handle(execution.resume),
  );
  router.post('/executions/:executionId/cancel', executionCancel, handle(execution.cancel));

  router.get('/', read, handle(configuration.listDefinitions));
  router.post('/', manage, handle(configuration.createDefinition));
  router.get('/:id', read, handle(configuration.getDefinition));
  router.patch('/:id', manage, handle(configuration.updateDefinition));
  router.post('/:id/deactivate', manage, handle(configuration.deactivateDefinition));

  router.get('/:id/versions', read, handle(configuration.listVersions));
  router.post('/:id/versions', manage, handle(configuration.createVersion));
  router.get('/:id/versions/:versionId', read, handle(configuration.getVersion));
  router.post('/:id/versions/:versionId/publish', publish, handle(configuration.publishVersion));

  return router;
}
