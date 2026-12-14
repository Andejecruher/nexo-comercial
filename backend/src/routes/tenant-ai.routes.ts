import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { AiConfigurationController, tenantAiConfigurationScopeFactory } from '../controllers/ai-configuration.controller';
import { AiExecutionController } from '../controllers/ai-execution.controller';
import { AiExecutionAuthorization } from '../ai/security/ai-execution-authorization';
import { authMiddleware } from '../middlewares/auth.middleware';
import { auditAiConfiguration } from '../middlewares/ai-configuration-audit.middleware';
import {
  requireTenantPermission,
  resolveTenantContext,
} from '../middlewares/tenant-context.middleware';
import {
  TENANT_AI_CONFIGURATION_MANAGE_PERMISSION_SLUG,
  TENANT_AI_CONFIGURATION_READ_PERMISSION_SLUG,
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import {
  AiExecutionProducer,
  type AiExecutionDispatcher,
} from '../services/ai/ai-execution-producer.service';
import type { PrismaService } from '../services/prisma.service';
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import type { TenantContextService } from '../services/tenants/tenant-context.service';
import type { RealtimeNotifier } from '../services/realtime/realtime-notifier.service';

export interface TenantAiRouterOptions {
  prisma: PrismaService;
  contexts: TenantContextService;
  capabilities: TenantCapabilityService;
  /**
   * Durable consumer port. No implementation exists in this checkpoint, so the
   * producer denies admission with `consumer_unavailable` instead of creating a
   * `running` row that nothing would execute. Phase 2.8D.2/D.3 wires it.
   */
  executionDispatcher?: AiExecutionDispatcher;
  /** Writes ticket/domain events in the same transaction as an AI tool effect. */
  realtimeNotifier?: RealtimeNotifier;
}

/**
 * Tenant-scoped AI configuration routes (Phase 2.8B).
 *
 *   JWT → active session → TenantContext → configuration permission → scope
 *   → repository (owner predicate last) → PostgreSQL ownership triggers.
 *
 * X-Tenant-ID selects context; it never authorizes. These routes administer
 * configuration only: they do not run an agent, a tool or a bot. No AI
 * capability is required or created because configuration alone has no
 * operational effect.
 */
export function createTenantAiRouter(options: TenantAiRouterOptions): Router {
  const router = Router();
  const ctrl = new AiConfigurationController(options.prisma, tenantAiConfigurationScopeFactory);
  const executionCtrl = new AiExecutionController(
    new AiExecutionProducer({
      prisma: options.prisma,
      authorization: new AiExecutionAuthorization(options.prisma, options.realtimeNotifier),
      capabilities: options.capabilities,
      dispatcher: options.executionDispatcher,
    }),
  );
  const read = requireTenantPermission(TENANT_AI_CONFIGURATION_READ_PERMISSION_SLUG);
  const manage = requireTenantPermission(TENANT_AI_CONFIGURATION_MANAGE_PERMISSION_SLUG);
  const execute = requireTenantPermission(TENANT_AI_EXECUTION_PERMISSION_SLUG);
  const audit = (operation: string) => auditAiConfiguration(options.prisma, operation);

  const handle =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      void fn(req, res, next);
    };

  router.use(authMiddleware, resolveTenantContext(options.contexts));

  // ── Authenticated manual execution producer (Phase 2.8D.1B) ───────────────
  // A transport, never an authority. The tenant comes from TenantContext, the
  // actor from the verified JWT, and admission from AiExecutionAuthorization.
  router.post('/executions', execute, handle(executionCtrl.request));
  router.get('/executions/:executionId', execute, handle(executionCtrl.status));
  router.get('/executions/:executionId/result', execute, handle(executionCtrl.result));
  router.post('/executions/:executionId/cancel', execute, handle(executionCtrl.cancel));

  router.get('/agents', read, handle(ctrl.listAgents));
  router.post('/agents', manage, audit('agent.create'), handle(ctrl.createAgent));
  router.get('/agents/:id', read, handle(ctrl.getAgent));
  router.get('/agents/:id/detail', read, handle(ctrl.getAgentDetail));
  router.put('/agents/:id/topics', manage, audit('agent.topics.replace'), handle(ctrl.assignAgentTopics));
  router.patch('/agents/:id', manage, audit('agent.update'), handle(ctrl.updateAgent));
  router.delete('/agents/:id', manage, audit('agent.deactivate'), handle(ctrl.deleteAgent));

  router.get('/tools', read, handle(ctrl.listTools));
  router.post('/tools', manage, audit('tool.create'), handle(ctrl.createTool));
  router.get('/tools/:id', read, handle(ctrl.getTool));
  router.patch('/tools/:id', manage, audit('tool.update'), handle(ctrl.updateTool));
  router.delete('/tools/:id', manage, audit('tool.deactivate'), handle(ctrl.deleteTool));

  router.get('/topics', read, handle(ctrl.listTopics));
  router.post('/topics', manage, audit('topic.create'), handle(ctrl.createTopic));
  router.get('/topics/:id', read, handle(ctrl.getTopic));
  router.patch('/topics/:id', manage, audit('topic.update'), handle(ctrl.updateTopic));
  router.delete('/topics/:id', manage, audit('topic.deactivate'), handle(ctrl.deleteTopic));
  router.post('/topics/:id/tools', manage, audit('topic.tools.replace'), handle(ctrl.assignTopicTools));

  router.get('/prompts', read, handle(ctrl.listPrompts));
  router.post('/prompts', manage, audit('prompt.create'), handle(ctrl.createPrompt));
  router.get('/prompts/:id', read, handle(ctrl.getPrompt));
  router.patch('/prompts/:id', manage, audit('prompt.update'), handle(ctrl.updatePrompt));
  router.delete('/prompts/:id', manage, audit('prompt.deactivate'), handle(ctrl.deletePrompt));
  router.post('/prompts/:id/activate', manage, audit('prompt.activate'), handle(ctrl.activatePrompt));

  // Line AI binding only: credentials are never administered here.
  router.get('/lines', read, handle(ctrl.listLines));
  router.get('/lines/:id', read, handle(ctrl.getLine));
  router.patch('/lines/:id', manage, audit('line.ai-binding.update'), handle(ctrl.bindLine));

  return router;
}
