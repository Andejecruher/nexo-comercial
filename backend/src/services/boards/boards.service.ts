import {
  Prisma,
  type PrismaClient,
  type Board,
  type BoardColumn,
  type BoardItem,
} from '@prisma/client';
import { z } from 'zod';
import { requireTenantId } from '../../database/tenant-context';
import { AppError, ValidationError } from '../../utils/app-error';
import { parse } from '../commerce/commerce.schemas';
import {
  checkedCell,
  emptyRelations,
  expandRelations,
  itemPredicate,
  lockRelations,
  recordRelation,
  validateValues,
  type ExpandedBoardItem,
} from './board-values';
import {
  boardIdSchema,
  boardListSchema,
  boardPatchSchema,
  boardSchema,
  cellSchema,
  columnPatchSchema,
  columnSchema,
  emptyConfig,
  itemPatchSchema,
  itemSchema,
  itemSearchSchema,
  relationConfig,
  reorderSchema,
  statusConfig,
} from './boards.schemas';

type Tx = Prisma.TransactionClient;
const orderBy = [
  { position: 'asc' },
  { id: 'asc' },
] satisfies Prisma.BoardItemOrderByWithRelationInput[];
const active = () => ({ tenantId: requireTenantId(), deletedAt: null });
const uuid = (input: string) => parse(boardIdSchema, input).toLowerCase();

function columnConfig(type: z.infer<typeof columnSchema>['type'], input: unknown) {
  if (type === 'status') return parse(statusConfig, input);
  if (type === 'relation') return parse(relationConfig, input);
  return parse(emptyConfig, input ?? {});
}

function listColumns(tx: Tx, boardId: string) {
  return tx.boardColumn.findMany({ where: { ...active(), boardId }, orderBy });
}

const itemSelect = Prisma.sql`
  id, tenant_id AS "tenantId", board_id AS "boardId", created_at AS "createdAt",
  updated_at AS "updatedAt", deleted_at AS "deletedAt", title, "values", position,
  search_text AS "searchText"
`;

export class BoardsService {
  constructor(private readonly db: PrismaClient) {}

  // Compartir el mismo lock serializa cambios del esquema, celdas y archivado.
  // La lectura comparte el lock y ve una sola versión del esquema durante los filtros.
  private withBoard<T>(
    input: string,
    mode: 'read' | 'write',
    callback: (tx: Tx, boardId: string) => Promise<T>,
  ) {
    const boardId = uuid(input);
    const tenantId = requireTenantId();
    const lock = mode === 'write' ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`;
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT id FROM boards
        WHERE tenant_id = ${tenantId}::uuid AND id = ${boardId}::uuid
          AND deleted_at IS NULL ${lock}
      `);
      if (rows.length === 0) throw AppError.notFound('Tablero no encontrado.');
      return callback(tx, boardId);
    });
  }

  listBoards(query: unknown = {}): Promise<Board[]> {
    const { q, limit, offset } = parse(boardListSchema, query);
    return this.db.board.findMany({
      where: { ...active(), name: q ? { contains: q, mode: 'insensitive' } : undefined },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: limit,
      skip: offset,
    });
  }

  createBoard(input: unknown): Promise<Board> {
    return this.db.board.create({
      data: { ...parse(boardSchema, input), tenantId: requireTenantId() },
    });
  }

  getBoardSchema(id: string): Promise<{ board: Board; columns: BoardColumn[] }> {
    return this.withBoard(id, 'read', async (tx, boardId) => ({
      board: await tx.board.findFirstOrThrow({ where: { ...active(), id: boardId } }),
      columns: await listColumns(tx, boardId),
    }));
  }

  updateBoard(id: string, input: unknown): Promise<Board> {
    const data = parse(boardPatchSchema, input);
    return this.withBoard(id, 'write', (tx, boardId) =>
      tx.board.update({ where: { ...active(), id: boardId }, data }),
    );
  }

  deleteBoard(id: string): Promise<Board> {
    return this.withBoard(id, 'write', async (tx, boardId) => {
      const where = { ...active(), boardId };
      const deletedAt = new Date();
      await tx.boardColumn.updateMany({ where, data: { deletedAt } });
      await tx.boardItem.updateMany({ where, data: { deletedAt } });
      return tx.board.update({ where: { ...active(), id: boardId }, data: { deletedAt } });
    });
  }

  createColumn(id: string, input: unknown): Promise<BoardColumn> {
    const data = parse(columnSchema, input);
    const config = columnConfig(data.type, data.config);
    return this.withBoard(id, 'write', async (tx, boardId) => {
      const where = { ...active(), boardId };
      const columns = await listColumns(tx, boardId);
      if (columns.length >= 250) throw AppError.conflict('El tablero admite hasta 250 columnas.');
      if (data.isRequired && (await tx.boardItem.findFirst({ where, select: { id: true } })))
        throw AppError.conflict(
          'Crea la columna como opcional, completa todas las filas y luego márcala como obligatoria.',
        );
      const nextPosition = Math.max(-1, ...columns.map((column) => column.position)) + 1;
      return tx.boardColumn.create({
        data: {
          ...data,
          boardId,
          tenantId: where.tenantId,
          config,
          position: data.position ?? Math.min(nextPosition, 2147483647),
        },
      });
    });
  }

  updateColumn(id: string, columnInput: string, input: unknown): Promise<BoardColumn> {
    const columnId = uuid(columnInput);
    const data = parse(columnPatchSchema, input);
    return this.withBoard(id, 'write', async (tx, boardId) => {
      const where = { ...active(), boardId };
      const column = await tx.boardColumn.findFirstOrThrow({ where: { ...where, id: columnId } });
      const type = data.type ?? column.type;
      const config = columnConfig(
        type,
        data.config ?? (type === column.type ? column.config : undefined),
      );
      const next = {
        ...column,
        ...data,
        type,
        config,
        isRequired: data.isRequired ?? column.isRequired,
      };
      if (
        type !== column.type ||
        data.config !== undefined ||
        (next.isRequired && !column.isRequired)
      ) {
        const rows = await tx.$queryRaw<{ value: unknown }[]>(Prisma.sql`
          SELECT DISTINCT "values" -> ${columnId}::text AS value FROM board_items
          WHERE tenant_id = ${where.tenantId}::uuid AND board_id = ${boardId}::uuid
            AND deleted_at IS NULL
        `);
        const relations = emptyRelations();
        try {
          for (const row of rows) {
            const value = checkedCell(next, row.value ?? undefined);
            recordRelation(relations, next, value);
          }
          await lockRelations(tx, where.tenantId, relations);
        } catch (error) {
          if (
            error instanceof ValidationError ||
            (error instanceof AppError && error.statusCode === 400)
          )
            throw AppError.conflict(
              'El cambio no es compatible con las filas existentes. Ajusta sus valores primero.',
            );
          throw error;
        }
      }
      return tx.boardColumn.update({
        where: { ...where, id: columnId },
        data: { ...data, config },
      });
    });
  }

  reorderColumns(id: string, input: unknown): Promise<BoardColumn[]> {
    const { columnIds } = parse(reorderSchema, input);
    const ids = columnIds.map(uuid);
    return this.withBoard(id, 'write', async (tx, boardId) => {
      const columns = await listColumns(tx, boardId);
      const available = new Set(columns.map((column) => column.id));
      if (ids.length !== available.size || ids.some((columnId) => !available.has(columnId)))
        throw AppError.badRequest('Envía todas las columnas activas del tablero una sola vez.');
      const where = { ...active(), boardId };
      await tx.$executeRaw(Prisma.sql`
        UPDATE board_columns AS c
        SET position = (ordering.ordinality - 1)::integer, updated_at = CURRENT_TIMESTAMP
        FROM unnest(${ids}::uuid[]) WITH ORDINALITY AS ordering(id, ordinality)
        WHERE c.tenant_id = ${where.tenantId}::uuid AND c.board_id = ${boardId}::uuid
          AND c.deleted_at IS NULL AND c.id = ordering.id
      `);
      return listColumns(tx, boardId);
    });
  }

  deleteColumn(id: string, columnInput: string): Promise<BoardColumn> {
    const columnId = uuid(columnInput);
    return this.withBoard(id, 'write', async (tx, boardId) => {
      const where = { ...active(), boardId };
      const deletedAt = new Date();
      const column = await tx.boardColumn.update({
        where: { ...where, id: columnId },
        data: { deletedAt },
      });
      await tx.$executeRaw(Prisma.sql`
        UPDATE board_items
        SET "values" = "values" - ${columnId}::text, updated_at = ${deletedAt}
        WHERE tenant_id = ${where.tenantId}::uuid AND board_id = ${boardId}::uuid
          AND deleted_at IS NULL AND "values" ? ${columnId}::text
      `);
      return column;
    });
  }

  createItem(id: string, input: unknown): Promise<BoardItem> {
    const data = parse(itemSchema, input);
    return this.withBoard(id, 'write', async (tx, boardId) => {
      const where = { ...active(), boardId };
      const columns = await listColumns(tx, boardId);
      const values = await validateValues(tx, where.tenantId, columns, data.values ?? {});
      const last =
        data.position === undefined
          ? await tx.boardItem.findFirst({
              where,
              select: { position: true },
              orderBy: { position: 'desc' },
            })
          : undefined;
      return tx.boardItem.create({
        data: {
          ...data,
          values,
          tenantId: where.tenantId,
          boardId,
          position: data.position ?? Math.min((last?.position ?? -1) + 1, 2147483647),
        },
      });
    });
  }

  updateItem(id: string, itemInput: string, input: unknown): Promise<BoardItem> {
    const itemId = uuid(itemInput);
    const data = parse(itemPatchSchema, input);
    return this.withBoard(id, 'write', async (tx, boardId) => {
      const where = { ...active(), boardId, id: itemId };
      const item = await tx.boardItem.findFirstOrThrow({ where });
      const columns = await listColumns(tx, boardId);
      const available = new Set(columns.map((column) => column.id));
      const merged = parse(z.record(boardIdSchema, cellSchema), item.values);
      for (const [columnId, cell] of Object.entries(data.values ?? {})) {
        if (!available.has(columnId))
          throw AppError.badRequest('Una columna enviada no pertenece al tablero.');
        if (cell === null) delete merged[columnId];
        else merged[columnId] = cell;
      }
      const values = await validateValues(tx, where.tenantId, columns, merged);
      return tx.boardItem.update({ where, data: { ...data, values } });
    });
  }

  deleteItem(id: string, itemInput: string): Promise<BoardItem> {
    const itemId = uuid(itemInput);
    return this.withBoard(id, 'write', (tx, boardId) =>
      tx.boardItem.update({
        where: { ...active(), boardId, id: itemId },
        data: { deletedAt: new Date() },
      }),
    );
  }

  listItems(
    id: string,
    input: unknown = {},
  ): Promise<{ items: (BoardItem | ExpandedBoardItem)[]; total: number }> {
    const {
      q,
      filters = [],
      expand_relations,
      limit = 100,
      offset = 0,
    } = parse(itemSearchSchema, input);
    return this.withBoard(id, 'read', async (tx, boardId) => {
      const { tenantId } = active();
      const columns = await listColumns(tx, boardId);
      const byId = new Map(columns.map((column) => [column.id, column]));
      const predicates = filters.map((filter) => {
        const column = byId.get(uuid(filter.column_id));
        if (!column) throw AppError.badRequest('La columna del filtro no pertenece al tablero.');
        return itemPredicate(column, filter);
      });
      if (q)
        predicates.push(Prisma.sql`
        (to_tsvector('simple', search_text) @@ plainto_tsquery('simple', ${q})
        OR strpos(lower(search_text), lower(${q})) > 0)
      `);
      const where = Prisma.sql`
        FROM board_items WHERE tenant_id = ${tenantId}::uuid
          AND board_id = ${boardId}::uuid AND deleted_at IS NULL
          ${predicates.length ? Prisma.sql`AND ${Prisma.join(predicates, ' AND ')}` : Prisma.empty}
      `;
      const [{ count }] = await tx.$queryRaw<{ count: bigint }[]>(
        Prisma.sql`SELECT count(*) ${where}`,
      );
      const items = await tx.$queryRaw<BoardItem[]>(Prisma.sql`
        SELECT ${itemSelect} ${where} ORDER BY position, id LIMIT ${limit} OFFSET ${offset}
      `);
      return {
        items: expand_relations ? await expandRelations(tx, tenantId, columns, items) : items,
        total: Number(count),
      };
    });
  }
}
