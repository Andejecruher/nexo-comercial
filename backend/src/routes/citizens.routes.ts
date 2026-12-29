import { Router } from 'express';
import { CitizensController } from '../controllers/citizens.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import { requirePanelRole } from '../middlewares/panel-role.middleware';
import { requirePermissions } from '../middlewares/permission.middleware';
import { paginate } from '../middlewares/pagination';
import type { AuditService } from '../services/audit.service';
import type { CitizensService } from '../services/citizens.service';
import type { PrismaService } from '../services/prisma.service';
import type { TicketService } from '../services/tickets/ticket.service';
import { createTenantContextMiddleware } from '../middlewares/tenant-context.middleware';

export function createCitizensRouter(
  citizensService: CitizensService,
  audit: AuditService,
  prisma: PrismaService,
  ticketService: TicketService,
): Router {
  const router = Router();
  const ctrl = new CitizensController(citizensService, audit, ticketService);

  router.use(authMiddleware, requirePanelRole());
  router.use(createTenantContextMiddleware(prisma));

  /* eslint-disable @typescript-eslint/no-misused-promises */

  router.get('/', requirePermissions(prisma, ['contactos.view'], 'all'), paginate(), ctrl.list);

  router.post('/', requirePermissions(prisma, ['contactos.create'], 'all'), ctrl.create);
  router.get('/:id', requirePermissions(prisma, ['contactos.view'], 'all'), ctrl.get);
  router.patch('/:id', requirePermissions(prisma, ['contactos.update'], 'all'), ctrl.update);
  router.delete('/:id', requirePermissions(prisma, ['contactos.delete'], 'all'), ctrl.remove);

  router.post(
    '/:id/tags/:tagId',
    requirePermissions(prisma, ['contactos.update'], 'all'),
    ctrl.assignTag,
  );
  router.delete(
    '/:id/tags/:tagId',
    requirePermissions(prisma, ['contactos.update'], 'all'),
    ctrl.removeTag,
  );
  router.post(
    '/tags/bulk',
    requirePermissions(prisma, ['contactos.update'], 'all'),
    ctrl.bulkTagAssignment,
  );

  router.get('/:id/profile', requirePermissions(prisma, ['contactos.view'], 'all'), ctrl.profile);
  router.get(
    '/:id/tickets',
    requirePermissions(prisma, ['contactos.view'], 'all'),
    ctrl.recentTickets,
  );

  /* eslint-enable @typescript-eslint/no-misused-promises */

  return router;
}
