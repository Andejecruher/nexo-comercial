import { Prisma, type BoardColumn, type BoardItem } from '@prisma/client';
import { z } from 'zod';
import { AppError, ValidationError } from '../../utils/app-error';
import { parse } from '../commerce/commerce.schemas';
import {
  boardIdSchema,
  cellSchema,
  cellTextSchema,
  relationConfig,
  statusConfig,
  type Cell,
  type ItemFilter,
} from './boards.schemas';

type RelationTarget = z.infer<typeof relationConfig>['target_entity'];
type ValueColumn = Pick<BoardColumn, 'id' | 'type' | 'isRequired' | 'name' | 'config'>;
type Relations = Record<RelationTarget, Set<string>>;

const relationTarget = (column: Pick<ValueColumn, 'config'>): RelationTarget =>
  parse(relationConfig, column.config).target_entity;

const date = z.iso.date().refine((value) => !value.startsWith('0000-'));
const valueSchemas = {
  text: cellTextSchema,
  date,
  number: z.number().finite(),
  boolean: z.boolean(),
  relation: boardIdSchema,
};

function invalidCell(column: ValueColumn, message: string): never {
  throw new ValidationError('Revisa los valores del tablero.', [
    { path: `values.${column.id}`, message: `${column.name}: ${message}` },
  ]);
}

export function checkedCell(column: ValueColumn, value: unknown): Cell | undefined {
  if (value === undefined) {
    if (column.isRequired) invalidCell(column, 'el valor es obligatorio.');
    return undefined;
  }
  if (column.type === 'status') {
    if (!parse(statusConfig, column.config).options.some((option) => option.label === value))
      invalidCell(column, 'elige una opción de estado válida.');
    return value as string;
  }
  const result = valueSchemas[column.type].safeParse(value);
  if (!result.success) invalidCell(column, `se esperaba un valor de tipo ${column.type}.`);
  if (column.type === 'relation') return String(result.data).toLowerCase();
  if (column.type === 'text' && column.isRequired && !String(result.data).trim())
    invalidCell(column, 'el valor es obligatorio.');
  return result.data;
}

export const emptyRelations = (): Relations => ({ products: new Set(), contacts: new Set() });

export function recordRelation(
  relations: Relations,
  column: ValueColumn,
  value: Cell | undefined,
): void {
  if (column.type === 'relation' && typeof value === 'string')
    relations[relationTarget(column)].add(value);
}

export async function lockRelations(
  tx: Prisma.TransactionClient,
  tenantId: string,
  relations: Relations,
): Promise<void> {
  for (const target of ['contacts', 'products'] as const) {
    if (relations[target].size === 0) continue;
    const table = target === 'contacts' ? Prisma.sql`contacts` : Prisma.sql`products`;
    const ids = [...relations[target]];
    // FOR SHARE entra en conflicto con el UPDATE que archiva un contacto o producto.
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM ${table}
      WHERE tenant_id = ${tenantId}::uuid AND deleted_at IS NULL
        AND id = ANY(${ids}::uuid[])
      ORDER BY id FOR SHARE
    `);
    if (rows.length !== ids.length)
      throw AppError.badRequest('La relación debe apuntar a un registro activo del tenant.');
  }
}

export async function validateValues(
  tx: Prisma.TransactionClient,
  tenantId: string,
  columns: BoardColumn[],
  input: Record<string, Cell>,
): Promise<Record<string, Cell>> {
  const byId = new Map(columns.map((column) => [column.id, column]));
  for (const key of Object.keys(input)) {
    if (!byId.has(key)) throw AppError.badRequest('Una columna enviada no pertenece al tablero.');
  }
  const relations = emptyRelations();
  const values: Record<string, Cell> = {};
  for (const column of columns) {
    const value = checkedCell(column, input[column.id]);
    if (value !== undefined) values[column.id] = value;
    recordRelation(relations, column, value);
  }
  await lockRelations(tx, tenantId, relations);
  return values;
}

const comparableType = new Set(['number', 'date']);
const orderedOperators = {
  gt: Prisma.sql`>`,
  gte: Prisma.sql`>=`,
  lt: Prisma.sql`<`,
  lte: Prisma.sql`<=`,
};
export function itemPredicate(column: BoardColumn, filter: ItemFilter): Prisma.Sql {
  const { operator } = filter;
  if (operator === 'contains' && column.type !== 'text')
    throw AppError.badRequest('El operador contains solo está disponible en columnas de texto.');
  if (operator in orderedOperators && !comparableType.has(column.type))
    throw AppError.badRequest('El operador de rango requiere una columna numérica o de fecha.');
  const value = checkedCell({ ...column, isRequired: false }, filter.value);
  const cell = Prisma.sql`("values" ->> ${column.id}::text)`;
  if (operator === 'contains') return Prisma.sql`strpos(lower(${cell}), lower(${value}::text)) > 0`;

  const cast = {
    number: Prisma.sql`numeric`,
    date: Prisma.sql`date`,
    boolean: Prisma.sql`boolean`,
    text: Prisma.sql`text`,
    status: Prisma.sql`text`,
    relation: Prisma.sql`uuid`,
  }[column.type];
  const op =
    operator === 'eq'
      ? Prisma.sql`=`
      : operator === 'neq'
        ? Prisma.sql`<>`
        : orderedOperators[operator];
  const parameter = typeof value === 'number' ? String(value) : value;
  return Prisma.sql`${cell}::${cast} ${op} ${parameter}::${cast}`;
}

type RelationSummary =
  | { id: string; name: string; price: Prisma.Decimal }
  | { id: string; name: string; email: string | null };

export type ExpandedBoardItem = BoardItem & { relations: Record<string, RelationSummary> };

export async function expandRelations(
  tx: Prisma.TransactionClient,
  tenantId: string,
  columns: BoardColumn[],
  items: BoardItem[],
): Promise<ExpandedBoardItem[]> {
  const relationColumns = columns
    .filter((c) => c.type === 'relation')
    .map((column) => ({ id: column.id, target: relationTarget(column) }));
  const ids = emptyRelations();
  const values = items.map((item) => parse(z.record(boardIdSchema, cellSchema), item.values));
  for (const cells of values) {
    for (const column of relationColumns) {
      const value = cells[column.id];
      if (typeof value === 'string') ids[column.target].add(value.toLowerCase());
    }
  }
  const contacts =
    ids.contacts.size > 0
      ? await tx.contact.findMany({
          where: { tenantId, deletedAt: null, id: { in: [...ids.contacts] } },
          select: { id: true, name: true, email: true },
        })
      : [];
  const products =
    ids.products.size > 0
      ? await tx.product.findMany({
          where: { tenantId, deletedAt: null, id: { in: [...ids.products] } },
          select: { id: true, name: true, price: true },
        })
      : [];
  const byTarget = {
    contacts: new Map(contacts.map((contact) => [contact.id, contact])),
    products: new Map(products.map((product) => [product.id, product])),
  };
  return items.map((item, index) => {
    const relations: Record<string, RelationSummary> = {};
    for (const column of relationColumns) {
      const value = values[index][column.id];
      if (typeof value !== 'string') continue;
      const summary = byTarget[column.target].get(value.toLowerCase());
      if (summary) relations[column.id] = summary;
    }
    return { ...item, relations };
  });
}
