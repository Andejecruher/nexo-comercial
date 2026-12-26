import { Router } from 'express';
import { TicketsController } from '../controllers/tickets.controller';
import { jwtMiddleware } from '../middlewares/jwt.middleware';
import { requirePanelRole } from '../middlewares/panel-role.middleware';
import { paginate } from '../middlewares/pagination';
import { requireAnyPermission } from '../middlewares/permission.middleware';
import { TICKET_READ_PERMISSIONS } from '../services/authorization.service';
import type { PrismaService } from '../services/prisma.service';
import { createTenantContextMiddleware } from '../middlewares/tenant-context.middleware';

export function createTicketsRouter(controller: TicketsController, prisma: PrismaService): Router {
  const router = Router();

  router.use(jwtMiddleware, requirePanelRole());
  router.use(createTenantContextMiddleware(prisma));

  /* eslint-disable @typescript-eslint/no-misused-promises */

  // Listado CRM de tickets (casos), paginado y con filtros.
  router.get('/', requireAnyPermission(prisma, [...TICKET_READ_PERMISSIONS]), controller.list);

  // Detalle de un ticket (incluye folio + conversación)
  router.get(
    '/:ticketId',
    requireAnyPermission(prisma, [...TICKET_READ_PERMISSIONS]),
    controller.getTicket,
  );

  // Mensajes aislados a un ticket (vista "Detalles del Ticket")
  router.get(
    '/:ticketId/messages',
    requireAnyPermission(prisma, [...TICKET_READ_PERMISSIONS]),
    paginate(),
    controller.getTicketMessages,
  );

  router.get(
    '/:ticketId/ai-traces',
    (_req, res, next) => {
      res.setHeader('Cache-Control', 'private, no-store');
      next();
    },
    requireAnyPermission(prisma, [...TICKET_READ_PERMISSIONS]),
    controller.getAiTraces,
  );

  /* eslint-enable @typescript-eslint/no-misused-promises */

  return router;
}
