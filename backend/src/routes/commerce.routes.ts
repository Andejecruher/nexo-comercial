import { Router } from 'express';
import { boardsController, commerceController } from '../controllers/commerce.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import { requirePanelRole } from '../middlewares/panel-role.middleware';
import { createTenantContextMiddleware } from '../middlewares/tenant-context.middleware';
import { BoardsService } from '../services/boards/boards.service';
import { CommerceService } from '../services/commerce/commerce.service';
import type { PrismaService } from '../services/prisma.service';

export function createCommerceRouter(prisma: PrismaService): Router {
  const router = Router();
  const ctrl = commerceController(new CommerceService(prisma));
  router.use(
    authMiddleware,
    requirePanelRole(),
    createTenantContextMiddleware(prisma, { allowDefaultTenantFallback: false }),
  );
  router.route('/contacts').get(ctrl.listContacts).post(ctrl.createContact);
  router
    .route('/contacts/:id')
    .get(ctrl.getContact)
    .patch(ctrl.updateContact)
    .delete(ctrl.deleteContact);
  router.route('/products').get(ctrl.listProducts).post(ctrl.createProduct);
  router
    .route('/products/:id')
    .get(ctrl.getProduct)
    .patch(ctrl.updateProduct)
    .delete(ctrl.deleteProduct);
  router.get('/products/:id/movements', ctrl.listMovements);
  router.post('/products/:id/adjust-stock', ctrl.adjustStock);
  router.route('/orders').get(ctrl.listOrders).post(ctrl.createOrder);
  router.get('/orders/:id', ctrl.getOrder);
  router.post('/orders/:id/cancel', ctrl.cancelOrder);
  const boards = boardsController(new BoardsService(prisma));
  router.route('/boards').get(boards.listBoards).post(boards.createBoard);
  router
    .route('/boards/:boardId')
    .get(boards.getBoardSchema)
    .patch(boards.updateBoard)
    .delete(boards.deleteBoard);
  router.post('/boards/:boardId/columns', boards.createColumn);
  router.patch('/boards/:boardId/columns/reorder', boards.reorderColumns);
  router
    .route('/boards/:boardId/columns/:columnId')
    .patch(boards.updateColumn)
    .delete(boards.deleteColumn);
  router.post('/boards/:boardId/items/search', boards.listItems);
  router.post('/boards/:boardId/items', boards.createItem);
  router.route('/boards/:boardId/items/:itemId').patch(boards.updateItem).delete(boards.deleteItem);
  return router;
}
