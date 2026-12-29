import { z } from 'zod';
import { requireTenantId, TenantSecurityError } from '../../database/tenant-context';
import {
  boardIdSchema,
  itemPatchSchema,
  itemSchema,
  itemSearchSchema,
} from '../../services/boards/boards.schemas';
import type { BoardsService } from '../../services/boards/boards.service';
import {
  adjustStockSchema,
  createOrderSchema,
  idSchema,
  parse,
} from '../../services/commerce/commerce.schemas';
import type { CommerceService } from '../../services/commerce/commerce.service';

type Tool<S extends z.ZodType, Output> = {
  description: string;
  schema: S;
  inputSchema: z.core.JSONSchema.JSONSchema;
  execute: (input: unknown) => Output;
};

function tool<S extends z.ZodType, Output>(
  description: string,
  schema: S,
  tenantId: string,
  handler: (input: z.output<S>) => Output,
): Tool<S, Output> {
  return {
    description,
    schema,
    inputSchema: z.toJSONSchema(schema, { io: 'input' }),
    execute: (input: unknown): Output => {
      if (requireTenantId() !== tenantId)
        throw new TenantSecurityError(
          'El registro de herramientas pertenece a otro tenant.',
          'TENANT_ISOLATION_VIOLATION',
        );
      return handler(parse(schema, input));
    },
  };
}

const boardKey = z.strictObject({ boardId: boardIdSchema });
const itemKey = boardKey.extend({ itemId: boardIdSchema });

const schemas = {
  get_board_schema: boardKey,
  list_board_items: boardKey.extend(itemSearchSchema.shape),
  create_board_item: boardKey.extend(itemSchema.shape),
  update_board_item: itemKey.extend(itemPatchSchema.shape),
  delete_board_item: itemKey,
  create_order: createOrderSchema.strict(),
  adjust_stock: adjustStockSchema,
};
type ToolOutputs = {
  get_board_schema: ReturnType<BoardsService['getBoardSchema']>;
  list_board_items: ReturnType<BoardsService['listItems']>;
  create_board_item: ReturnType<BoardsService['createItem']>;
  update_board_item: ReturnType<BoardsService['updateItem']>;
  delete_board_item: ReturnType<BoardsService['deleteItem']>;
  create_order: ReturnType<CommerceService['createOrder']>;
  adjust_stock: ReturnType<CommerceService['adjustStock']>;
};
export type CommerceTools = {
  [Name in keyof typeof schemas]: Tool<(typeof schemas)[Name], ToolOutputs[Name]>;
};

/** El consumidor debe autorizar al actor y establecer el contexto del tenant antes de ejecutar. */
export function createCommerceToolRegistry(
  boards: BoardsService,
  commerce: CommerceService,
  authorizedActorId: string,
): CommerceTools {
  const actorId = parse(idSchema, authorizedActorId);
  const tenantId = requireTenantId();
  return {
    get_board_schema: tool(
      'Consulta el tablero y sus columnas activas.',
      schemas.get_board_schema,
      tenantId,
      ({ boardId }) => boards.getBoardSchema(boardId),
    ),
    list_board_items: tool(
      'Busca y filtra filas activas del tablero.',
      schemas.list_board_items,
      tenantId,
      ({ boardId, ...search }) => boards.listItems(boardId, search),
    ),
    create_board_item: tool(
      'Agrega una fila al tablero.',
      schemas.create_board_item,
      tenantId,
      ({ boardId, ...data }) => boards.createItem(boardId, data),
    ),
    update_board_item: tool(
      'Edita una fila del tablero.',
      schemas.update_board_item,
      tenantId,
      ({ boardId, itemId, ...data }) => boards.updateItem(boardId, itemId, data),
    ),
    delete_board_item: tool(
      'Archiva una fila del tablero.',
      schemas.delete_board_item,
      tenantId,
      ({ boardId, itemId }) => boards.deleteItem(boardId, itemId),
    ),
    create_order: tool(
      'Crea un pedido con los precios e inventario del catálogo.',
      schemas.create_order,
      tenantId,
      (data) => commerce.createOrder(data, actorId),
    ),
    adjust_stock: tool(
      'Ajusta las existencias de un producto del catálogo.',
      schemas.adjust_stock,
      tenantId,
      (data) => commerce.adjustStock(data, actorId),
    ),
  };
}
