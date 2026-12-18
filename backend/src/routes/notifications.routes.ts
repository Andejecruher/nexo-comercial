import { Router } from 'express';
import { NotificationsController } from '../controllers/notifications.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import { requirePanelRole } from '../middlewares/panel-role.middleware';
import type { PrismaService } from '../services/prisma.service';
import { createTenantContextMiddleware } from '../middlewares/tenant-context.middleware';

export function createNotificationsRouter(prisma: PrismaService): Router {
  const router = Router();
  const ctrl = new NotificationsController(prisma);

  router.use(authMiddleware, requirePanelRole());
  router.use(createTenantContextMiddleware(prisma));

  /* eslint-disable @typescript-eslint/no-misused-promises */
  router.get('/notifications', ctrl.list);
  /* eslint-enable @typescript-eslint/no-misused-promises */

  return router;
}
