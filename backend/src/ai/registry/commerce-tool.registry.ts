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
  searchProductsSchema,
  productDetailSchema,
  searchContactsSchema,
  createToolContactSchema,
  listToolOrdersSchema,
  orderDetailSchema,
} from '../../services/commerce/commerce.schemas';
import type { CommerceService } from '../../services/commerce/commerce.service';
import { AppError } from '../../utils/app-error';
import { normalizePhoneForStorage } from '../../utils/phone-normalizer';

export const CUSTOMER_SALES_TOOLS = [
  'search_products',
  'get_product_detail',
  'search_contacts',
  'create_contact',
  'create_order',
  'list_orders',
  'get_order_detail',
] as const;
export const INTERNAL_ADMIN_TOOLS = [
  ...CUSTOMER_SALES_TOOLS,
  'adjust_stock',
  'cancel_order',
  'get_board_schema',
  'list_board_items',
  'create_board_item',
  'update_board_item',
  'delete_board_item',
] as const;
export type CommerceToolName = (typeof INTERNAL_ADMIN_TOOLS)[number];
export type CommerceProfile = 'customer' | 'admin';
export function isCommerceToolName(name: string): name is CommerceToolName {
  return (INTERNAL_ADMIN_TOOLS as readonly string[]).includes(name);
}
/** Compatibilidad con llamadas antiguas: solo se admite formato nacional si la sesión es de México. */
function matchesSessionPhone(input: string, session: string): boolean {
  const supplied = normalizePhoneForStorage(input);
  const verified = normalizePhoneForStorage(session);
  return (
    supplied.length > 0 &&
    (supplied === verified || (/^52\d{10}$/.test(verified) && `52${supplied}` === verified))
  );
}

export function isCommerceToolAllowed(name: string, profile: CommerceProfile): boolean {
  const allowed: readonly string[] =
    profile === 'admin' ? INTERNAL_ADMIN_TOOLS : CUSTOMER_SALES_TOOLS;
  return allowed.includes(name);
}

type Tool<S extends z.ZodType, Output> = {
  description: string;
  schema: S;
  inputSchema: z.core.JSONSchema.JSONSchema;
  execute: (input: unknown) => Output;
};

export function commerceInputSchema(schema: z.ZodType): z.core.JSONSchema.JSONSchema {
  const json = z.toJSONSchema(schema, { io: 'input', target: 'draft-07' });
  // Las refinaciones de Zod se validan en ejecución, pero no se serializan automáticamente.
  if (schema === productDetailSchema)
    json.anyOf = [{ required: ['product_id'] }, { required: ['sku'] }];
  return json;
}

export const customerContactInputSchema = createToolContactSchema.omit({ phone: true });

function tool<S extends z.ZodType, Output>(
  description: string,
  schema: S,
  tenantId: string,
  handler: (input: z.output<S>) => Output,
): Tool<S, Output> {
  return {
    description,
    schema,
    inputSchema: commerceInputSchema(schema),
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

export const COMMERCE_TOOL_SCHEMAS = {
  search_products: searchProductsSchema,
  get_product_detail: productDetailSchema,
  search_contacts: searchContactsSchema,
  create_contact: createToolContactSchema,
  list_orders: listToolOrdersSchema,
  get_order_detail: orderDetailSchema,
  cancel_order: orderDetailSchema,
  get_board_schema: boardKey,
  list_board_items: boardKey.extend(itemSearchSchema.shape),
  create_board_item: boardKey.extend(itemSchema.shape),
  update_board_item: itemKey.extend(itemPatchSchema.shape),
  delete_board_item: itemKey,
  create_order: createOrderSchema.strict(),
  adjust_stock: adjustStockSchema,
};
const schemas = COMMERCE_TOOL_SCHEMAS;
type ToolOutputs = {
  search_products: ReturnType<CommerceService['searchProducts']>;
  get_product_detail: ReturnType<CommerceService['getProductDetail']>;
  search_contacts: ReturnType<CommerceService['searchContacts']>;
  create_contact: Promise<
    Awaited<ReturnType<CommerceService['findOrCreateContact']>> & {
      contact_id: string;
    }
  >;
  list_orders: ReturnType<CommerceService['listOrderSummaries']>;
  get_order_detail: ReturnType<CommerceService['getOrderDetail']>;
  cancel_order: ReturnType<CommerceService['cancelOrder']>;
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
  authorizedActorId: string | undefined,
  access: { profile: 'customer'; phone: string } | { profile: 'admin' } = { profile: 'admin' },
): CommerceTools {
  const actorId = authorizedActorId ? parse(idSchema, authorizedActorId) : undefined;
  const actor = () => (actorId ? Promise.resolve(actorId) : commerce.resolveSalesActor());
  const tenantId = requireTenantId();
  const boardAction = <T>(permission: string, action: () => Promise<T>) =>
    boards.runForTool(actorId, permission, action);
  const ownContact = async () => {
    if (access.profile !== 'customer') return undefined;
    const [contact] = await commerce.searchContacts({ phone: access.phone, limit: 1 });
    if (!contact) throw AppError.notFound('Registra primero el contacto de esta conversación.');
    return contact.id;
  };
  const tools: CommerceTools = {
    search_products: tool(
      'Busca productos y servicios; precios y existencias reales.',
      schemas.search_products,
      tenantId,
      (data) => commerce.searchProducts(data),
    ),
    get_product_detail: tool(
      'Consulta la ficha pública de un producto por id o SKU.',
      schemas.get_product_detail,
      tenantId,
      (data) => commerce.getProductDetail(data),
    ),
    search_contacts: tool(
      'Busca contactos; el perfil cliente solo consulta el contacto de su sesión.',
      schemas.search_contacts,
      tenantId,
      async (data) => {
        if (access.profile === 'admin') return commerce.searchContacts(data);
        const [contact] = await commerce.searchContacts({ phone: access.phone, limit: 1 });
        return contact ? commerce.searchContacts(data, contact.id) : [];
      },
    ),
    create_contact: tool(
      'Registra al cliente sin duplicar un teléfono o correo activo.',
      schemas.create_contact,
      tenantId,
      async (data) => {
        if (
          access.profile === 'customer' &&
          data.phone &&
          !matchesSessionPhone(data.phone, access.phone)
        )
          throw AppError.forbidden('El teléfono debe coincidir con la conversación.');
        const result = await commerce.findOrCreateContact(
          access.profile === 'customer' ? { ...data, phone: access.phone } : data,
        );
        if (
          access.profile === 'customer' &&
          (!result.phone ||
            normalizePhoneForStorage(result.phone) !== normalizePhoneForStorage(access.phone))
        )
          throw AppError.conflict(
            'El correo ya está asociado a otro contacto. Solicita asistencia.',
          );
        return { ...result, contact_id: result.id };
      },
    ),
    list_orders: tool(
      'Lista pedidos resumidos con paginación.',
      schemas.list_orders,
      tenantId,
      async (data) => {
        const contactId = await ownContact();
        if (contactId && data.contact_id && data.contact_id !== contactId)
          throw AppError.forbidden('Solo puedes consultar tus pedidos.');
        return commerce.listOrderSummaries({ ...data, contact_id: contactId ?? data.contact_id });
      },
    ),
    get_order_detail: tool(
      'Consulta un pedido y sus partidas.',
      schemas.get_order_detail,
      tenantId,
      async (data) => commerce.getOrderDetail(data, await ownContact()),
    ),
    cancel_order: tool(
      'Cancela un pedido y repone el inventario vendido.',
      schemas.cancel_order,
      tenantId,
      async ({ order_id }) => commerce.cancelOrder(order_id, await actor()),
    ),
    get_board_schema: tool(
      'Consulta las columnas activas y sus keys inmutables para leer y escribir celdas.',
      schemas.get_board_schema,
      tenantId,
      ({ boardId }) => boardAction('tableros.view', () => boards.getBoardSchema(boardId)),
    ),
    list_board_items: tool(
      'Busca filas visibles. Usa column_id en filtros y page/pageSize para paginar.',
      schemas.list_board_items,
      tenantId,
      ({ boardId, ...search }) =>
        boardAction('tableros.view', () =>
          boards.listItems(boardId, {
            ...search,
            ...(search.offset !== undefined || search.limit !== undefined
              ? { limit: search.limit ?? 10 }
              : { pageSize: search.pageSize ?? 10 }),
          }),
        ),
    ),
    create_board_item: tool(
      'Agrega una fila con values indexado por key de campo.',
      schemas.create_board_item,
      tenantId,
      ({ boardId, ...data }) =>
        boardAction('tableros.update', () => boards.createItem(boardId, data)),
    ),
    update_board_item: tool(
      'Edita una fila por key de campo e indica la revisión actual en expectedRevision.',
      schemas.update_board_item,
      tenantId,
      ({ boardId, itemId, ...data }) =>
        boardAction('tableros.update', () => boards.updateItem(boardId, itemId, data)),
    ),
    delete_board_item: tool(
      'Elimina definitivamente una fila del tablero.',
      schemas.delete_board_item,
      tenantId,
      ({ boardId, itemId }) =>
        boardAction('tableros.update', () => boards.deleteItem(boardId, itemId)),
    ),
    create_order: tool(
      'Crea un pedido con los precios e inventario del catálogo.',
      schemas.create_order,
      tenantId,
      async (data) => {
        const contactId = await ownContact();
        if (contactId && data.contactId !== contactId)
          throw AppError.forbidden('Solo puedes crear pedidos para tu contacto.');
        return commerce.createOrder(data, await actor());
      },
    ),
    adjust_stock: tool(
      'Ajusta las existencias de un producto del catálogo.',
      schemas.adjust_stock,
      tenantId,
      async (data) => commerce.adjustStock(data, await actor()),
    ),
  };
  if (access.profile === 'customer')
    tools.create_contact.inputSchema = commerceInputSchema(customerContactInputSchema);
  // No basta con ocultar herramientas al LLM: también se deniega la ejecución directa.
  for (const name of INTERNAL_ADMIN_TOOLS) {
    if (isCommerceToolAllowed(name, access.profile)) continue;
    tools[name].execute = () => {
      throw AppError.forbidden('Herramienta exclusiva del perfil interno.');
    };
  }
  return tools;
}
