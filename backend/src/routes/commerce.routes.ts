import { raw, Router, type ErrorRequestHandler } from 'express';
import { boardsController, commerceController } from '../controllers/commerce.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import { requirePanelRole } from '../middlewares/panel-role.middleware';
import { requirePermissions } from '../middlewares/permission.middleware';
import { createTenantContextMiddleware } from '../middlewares/tenant-context.middleware';
import { resolveBoardActor, runWithBoardActor } from '../services/boards/board-access';
import { AppError } from '../utils/app-error';
import { MAX_BOARD_FILE_BYTES } from '../services/boards/board-files';
import { BoardsService } from '../services/boards/boards.service';
import { CommerceService } from '../services/commerce/commerce.service';
import type { PrismaService } from '../services/prisma.service';

const fileUploadError: ErrorRequestHandler = (error: unknown, _req, _res, next) => {
  const type = (error as { type?: string } | undefined)?.type;
  if (type === 'entity.too.large')
    return next(
      new AppError('El archivo supera el tamaño permitido.', 413, 'BOARD_FILE_TOO_LARGE'),
    );
  if (type === 'encoding.unsupported')
    return next(
      new AppError('El archivo debe enviarse sin compresión.', 415, 'UNSUPPORTED_ENCODING'),
    );
  return next(error);
};

export function createCommerceRouter(prisma: PrismaService): Router {
  const router = Router();
  const ctrl = commerceController(new CommerceService(prisma));
  const permit = (permission: string) => requirePermissions(prisma, permission);
  router.use(
    authMiddleware,
    requirePanelRole(),
    createTenantContextMiddleware(prisma, { allowDefaultTenantFallback: false }),
  );
  router
    .route('/contacts')
    .get(permit('contactos_comerciales.view'), ctrl.listContacts)
    .post(permit('contactos_comerciales.create'), ctrl.createContact);
  router
    .route('/contacts/:id')
    .get(permit('contactos_comerciales.view'), ctrl.getContact)
    .patch(permit('contactos_comerciales.update'), ctrl.updateContact)
    .delete(permit('contactos_comerciales.delete'), ctrl.deleteContact);
  router
    .route('/products')
    .get(permit('inventario.view'), ctrl.listProducts)
    .post(permit('inventario.create'), ctrl.createProduct);
  router
    .route('/products/:id')
    .get(permit('inventario.view'), ctrl.getProduct)
    .patch(permit('inventario.update'), ctrl.updateProduct)
    .delete(permit('inventario.delete'), ctrl.deleteProduct);
  router.get('/products/:id/movements', permit('inventario.view'), ctrl.listMovements);
  router.post('/products/:id/adjust-stock', permit('inventario.adjust'), ctrl.adjustStock);
  router
    .route('/orders')
    .get(permit('pedidos.view'), ctrl.listOrders)
    .post(permit('pedidos.create'), ctrl.createOrder);
  router.get('/orders/:id', permit('pedidos.view'), ctrl.getOrder);
  router.post('/orders/:id/cancel', permit('pedidos.cancel'), ctrl.cancelOrder);
  router.use('/boards', (req, _res, next) => {
    if (!req.user) return next(AppError.unauthorized());
    void resolveBoardActor(prisma, req.user.id)
      .then((actor) => runWithBoardActor(actor, next))
      .catch(next);
  });
  const boardsService = new BoardsService(prisma);
  const boards = boardsController(boardsService);
  router.param('boardId', (req, _res, next, boardId: string) => {
    // La restauración tiene una comprobación propia para tableros archivados.
    if (req.route.path === '/boards/:boardId/restore') return next();
    void boardsService
      .assertBoardVisible(boardId)
      .then(() => next())
      .catch(next);
  });
  router
    .route('/boards')
    .get(permit('tableros.view'), boards.listBoards)
    .post(permit('tableros.create'), boards.createBoard);
  router
    .route('/boards/:boardId')
    .get(permit('tableros.view'), boards.getBoardSchema)
    .patch(permit('tableros.update'), boards.updateBoard)
    .delete(permit('tableros.delete'), boards.deleteBoard);
  const updateBoard = permit('tableros.update');
  const viewBoard = permit('tableros.view');
  router
    .route('/boards/:boardId/views')
    .get(viewBoard, boards.listViews)
    .post(updateBoard, boards.createView);
  router
    .route('/boards/:boardId/views/:viewId')
    .patch(updateBoard, boards.updateView)
    .delete(updateBoard, boards.deleteView);
  router.post('/boards/:boardId/export/csv', viewBoard, boards.exportCsv);
  const files = '/boards/:boardId/items/:itemId/files/:columnId';
  router
    .route(files)
    .get(viewBoard, boards.listFiles)
    .post(
      updateBoard,
      raw({ type: '*/*', limit: MAX_BOARD_FILE_BYTES, inflate: false }),
      fileUploadError,
      boards.uploadFile,
    );
  router
    .route(files + '/:fileId')
    .get(viewBoard, boards.downloadFile)
    .delete(updateBoard, boards.removeFile);
  router.post('/boards/:boardId/columns', updateBoard, boards.createColumn);
  router.patch('/boards/:boardId/columns/reorder', updateBoard, boards.reorderColumns);
  router
    .route('/boards/:boardId/columns/:columnId')
    .patch(updateBoard, boards.updateColumn)
    .delete(updateBoard, boards.deleteColumn);
  router.post('/boards/:boardId/restore', updateBoard, boards.restoreBoard);
  router.post('/boards/:boardId/items/bulk', updateBoard, boards.bulkCreate);
  router.get('/boards/:boardId/items/:itemId/history', permit('tableros.view'), boards.history);
  router.post(
    '/boards/:boardId/items/:itemId/relations/:columnId',
    updateBoard,
    boards.changeRelation,
  );
  router.post('/boards/:boardId/items/search', permit('tableros.view'), boards.listItems);
  router.post('/boards/:boardId/items', updateBoard, boards.createItem);
  router
    .route('/boards/:boardId/items/:itemId')
    .get(permit('tableros.view'), boards.getRecord)
    .patch(updateBoard, boards.updateItem)
    .delete(updateBoard, boards.deleteItem);
  return router;
}
