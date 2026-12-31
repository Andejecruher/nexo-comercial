import type { Request, RequestHandler } from 'express';
import type { BoardsService } from '../services/boards/boards.service';
import type { CommerceService } from '../services/commerce/commerce.service';
import { AppError } from '../utils/app-error';
import { ok } from '../utils/api-response';
import { mapPrismaError } from '../utils/prisma-errors';

function handle(action: (request: Request) => PromiseLike<unknown>, status = 200): RequestHandler {
  return (req, res, next) => {
    void Promise.resolve()
      .then(() => action(req))
      .then((data) => {
        res.status(status).json(ok(data));
      })
      .catch((error: unknown) => next(mapPrismaError(error)));
  };
}
function actor(req: Request) {
  if (!req.user) throw AppError.unauthorized();
  return req.user.id;
}
export function commerceController(
  service: CommerceService,
): Record<
  | 'listContacts'
  | 'createContact'
  | 'getContact'
  | 'updateContact'
  | 'deleteContact'
  | 'listProducts'
  | 'createProduct'
  | 'getProduct'
  | 'updateProduct'
  | 'deleteProduct'
  | 'listMovements'
  | 'adjustStock'
  | 'listOrders'
  | 'createOrder'
  | 'getOrder'
  | 'cancelOrder',
  RequestHandler
> {
  return {
    listContacts: handle((req) => service.listContacts(req.query)),
    createContact: handle((req) => service.createContact(req.body), 201),
    getContact: handle((req) => service.getContact(req.params.id)),
    updateContact: handle((req) => service.updateContact(req.params.id, req.body)),
    deleteContact: handle((req) => service.deleteContact(req.params.id)),
    listProducts: handle((req) => service.listProducts(req.query)),
    createProduct: handle((req) => service.createProduct(req.body, actor(req)), 201),
    getProduct: handle((req) => service.getProduct(req.params.id)),
    updateProduct: handle((req) => service.updateProduct(req.params.id, req.body)),
    deleteProduct: handle((req) => service.deleteProduct(req.params.id)),
    listMovements: handle((req) => service.listMovements(req.params.id, req.query)),
    adjustStock: handle(
      (req) => service.adjustStock({ ...req.body, productId: req.params.id }, actor(req)),
      201,
    ),
    listOrders: handle((req) => service.listOrders(req.query)),
    createOrder: handle((req) => service.createOrder(req.body, actor(req)), 201),
    getOrder: handle((req) => service.getOrder(req.params.id)),
    cancelOrder: handle((req) => service.cancelOrder(req.params.id, actor(req))),
  };
}

export function boardsController(
  service: BoardsService,
): Record<Exclude<keyof BoardsService, 'runForTool' | 'assertBoardVisible'>, RequestHandler> {
  return {
    listViews: handle((req) => service.listViews(req.params.boardId)),
    createView: handle((req) => service.createView(req.params.boardId, req.body), 201),
    updateView: handle((req) =>
      service.updateView(req.params.boardId, req.params.viewId, req.body),
    ),
    deleteView: handle((req) =>
      service.deleteView(req.params.boardId, req.params.viewId, req.body),
    ),
    listFiles: handle((req) =>
      service.listFiles(req.params.boardId, req.params.itemId, req.params.columnId),
    ),
    uploadFile: handle(
      (req) =>
        service.uploadFile(
          req.params.boardId,
          req.params.itemId,
          req.params.columnId,
          req.query,
          req.body,
          req.get('Content-Type'),
        ),
      201,
    ),
    removeFile: handle((req) =>
      service.removeFile(
        req.params.boardId,
        req.params.itemId,
        req.params.columnId,
        req.params.fileId,
        req.body,
      ),
    ),
    downloadFile: (req, res, next) => {
      void service
        .downloadFile(req.params.boardId, req.params.itemId, req.params.columnId, req.params.fileId)
        .then((file) => {
          res
            .attachment(file.name)
            .type(file.mime)
            .set({
              'Cache-Control': 'private, no-store',
              'X-Content-Type-Options': 'nosniff',
            })
            .send(Buffer.from(file.bytes));
        })
        .catch((error: unknown) => next(mapPrismaError(error)));
    },
    exportCsv: (req, res, next) => {
      void service
        .exportCsv(req.params.boardId, req.body)
        .then((csv) => {
          res
            .attachment('tablero.csv')
            .type('text/csv')
            .set('Cache-Control', 'private, no-store')
            .send(csv);
        })
        .catch((error: unknown) => next(mapPrismaError(error)));
    },
    getRecord: handle((req) => service.getRecord(req.params.boardId, req.params.itemId)),
    restoreBoard: handle((req) => service.restoreBoard(req.params.boardId)),
    bulkCreate: handle((req) => service.bulkCreate(req.params.boardId, req.body), 201),
    history: handle((req) => service.history(req.params.boardId, req.params.itemId)),
    changeRelation: handle((req) =>
      service.changeRelation(req.params.boardId, req.params.itemId, req.params.columnId, req.body),
    ),
    listBoards: handle((req) => service.listBoards(req.query)),
    createBoard: handle((req) => service.createBoard(req.body), 201),
    getBoardSchema: handle((req) => service.getBoardSchema(req.params.boardId)),
    updateBoard: handle((req) => service.updateBoard(req.params.boardId, req.body)),
    deleteBoard: handle((req) => service.deleteBoard(req.params.boardId)),
    createColumn: handle((req) => service.createColumn(req.params.boardId, req.body), 201),
    updateColumn: handle((req) =>
      service.updateColumn(req.params.boardId, req.params.columnId, req.body),
    ),
    reorderColumns: handle((req) => service.reorderColumns(req.params.boardId, req.body)),
    deleteColumn: handle((req) => service.deleteColumn(req.params.boardId, req.params.columnId)),
    createItem: handle((req) => service.createItem(req.params.boardId, req.body), 201),
    updateItem: handle((req) =>
      service.updateItem(req.params.boardId, req.params.itemId, req.body),
    ),
    deleteItem: handle((req) => service.deleteItem(req.params.boardId, req.params.itemId)),
    listItems: handle((req) => service.listItems(req.params.boardId, req.body)),
  };
}
