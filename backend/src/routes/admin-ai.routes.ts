/**
 * Rutas de administración de IA.
 * Base: /api/v1/admin/ai
 * Acceso: permisos ai.view + ai.create (por el seed, solo SUPER_ADMIN los posee).
 *
 * Phase 2.8B: esta superficie es exclusivamente histórica. Solo alcanza filas de
 * la partición histórica (owner_scope = platform_historical, tenant_id NULL) y
 * líneas históricas. No puede leer ni modificar configuraciones de tenant ni
 * líneas privadas, y no devuelve credenciales.
 */
import { Router } from 'express';
import {
  AiConfigurationController,
  historicalAiConfigurationScope,
} from '../controllers/ai-configuration.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import { auditAiConfiguration } from '../middlewares/ai-configuration-audit.middleware';
import { requirePermissions } from '../middlewares/permission.middleware';
import type { PrismaService } from '../services/prisma.service';

export function createAdminAiRouter(prisma: PrismaService): Router {
  const router = Router();
  const ctrl = new AiConfigurationController(prisma, historicalAiConfigurationScope);
  const audit = (operation: string) => auditAiConfiguration(prisma, operation);

  router.use(authMiddleware, requirePermissions(prisma, ['ai.view', 'ai.create'], 'all'));

  /* eslint-disable @typescript-eslint/no-misused-promises */

  // ── Agents ──────────────────────────────────────────────────────────────────
  router.get('/agents', ctrl.listAgents);
  router.post('/agents', audit('agent.create'), ctrl.createAgent);
  router.get('/agents/:id', ctrl.getAgent);
  router.get('/agents/:id/detail', ctrl.getAgentDetail);
  router.put('/agents/:id/topics', audit('agent.topics.replace'), ctrl.assignAgentTopics);
  router.patch('/agents/:id', audit('agent.update'), ctrl.updateAgent);
  router.delete('/agents/:id', audit('agent.deactivate'), ctrl.deleteAgent);

  // ── Tools ────────────────────────────────────────────────────────────────────
  router.get('/tools', ctrl.listTools);
  router.post('/tools', audit('tool.create'), ctrl.createTool);
  router.get('/tools/:id', ctrl.getTool);
  router.patch('/tools/:id', audit('tool.update'), ctrl.updateTool);
  router.delete('/tools/:id', audit('tool.deactivate'), ctrl.deleteTool);

  // ── Topics ───────────────────────────────────────────────────────────────────
  router.get('/topics', ctrl.listTopics);
  router.post('/topics', audit('topic.create'), ctrl.createTopic);
  router.get('/topics/:id', ctrl.getTopic);
  router.patch('/topics/:id', audit('topic.update'), ctrl.updateTopic);
  router.delete('/topics/:id', audit('topic.deactivate'), ctrl.deleteTopic);
  router.post('/topics/:id/tools', audit('topic.tools.replace'), ctrl.assignTopicTools);

  // ── Prompts ──────────────────────────────────────────────────────────────────
  router.get('/prompts', ctrl.listPrompts);
  router.post('/prompts', audit('prompt.create'), ctrl.createPrompt);
  router.get('/prompts/:id', ctrl.getPrompt);
  router.patch('/prompts/:id', audit('prompt.update'), ctrl.updatePrompt);
  router.delete('/prompts/:id', audit('prompt.deactivate'), ctrl.deletePrompt);
  router.post('/prompts/:id/activate', audit('prompt.activate'), ctrl.activatePrompt);

  // ── Lines (historical partition only) ───────────────────────────────────────
  router.get('/lines', ctrl.listLines);
  router.post('/lines', audit('line.create'), ctrl.createLine);
  router.get('/lines/:id', ctrl.getLine);
  router.patch('/lines/:id', audit('line.update'), ctrl.updateLine);

  /* eslint-enable @typescript-eslint/no-misused-promises */

  return router;
}
