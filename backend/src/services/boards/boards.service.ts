import {
  Prisma,
  type PrismaClient,
  type Board,
  type BoardColumn,
  type BoardItem,
  type BoardItemHistory,
} from '@prisma/client';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { env } from '../../config/env.config';
import { requireTenantId } from '../../database/tenant-context';
import { AppError } from '../../utils/app-error';
import { parse } from '../commerce/commerce.schemas';
import { boardVisible, currentBoardActor, rowVisible } from './board-access';
import {
  cells,
  legacyExpansion,
  persistItem,
  presentItems,
  schemaRefs,
  syncPairs,
  targetBoard,
  type Tx,
  type PresentedItem,
} from './board-relations';
import { checkedCell, columnConfig, fieldKey, idsOf, itemPredicate } from './board-values';
import {
  boardIdSchema,
  boardListSchema,
  boardPatchSchema,
  boardSchema,
  columnPatchSchema,
  columnSchema,
  enumConfig,
  itemPatchSchema,
  itemSchema,
  itemSearchSchema,
  relationConfig,
  reorderSchema,
  type Cell,
} from './boards.schemas';

const active = () => ({ tenantId: requireTenantId(), deletedAt: null });
const uuid = (input: string) => parse(boardIdSchema, input);
const listColumns = (tx: Tx, boardId: string) =>
  tx.boardColumn.findMany({
    where: { ...active(), boardId },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
  });
const bump = (tx: Tx, boardId: string) =>
  tx.board.update({
    where: { ...active(), id: boardId },
    data: { schemaRevision: { increment: 1 } },
  });
function requireAdmin() {
  if (!currentBoardActor().admin)
    throw AppError.forbidden('Se requiere un administrador del tenant.');
}
async function getItem(tx: Tx, board: Board, itemId: string) {
  const item = await tx.boardItem.findFirst({
    where: { ...active(), boardId: board.id, id: uuid(itemId) },
  });
  if (!item || !rowVisible(board, item, currentBoardActor()))
    throw AppError.notFound('Registro no encontrado.');
  return item;
}
const primitive = (type: string) =>
  ['string', 'number', 'date', 'boolean', 'enum', 'enum_multi'].includes(type);
function defaultFor(field: BoardColumn, value: unknown) {
  if (value !== undefined && !primitive(field.type))
    throw AppError.badRequest('El tipo no admite valores por defecto.');
  return checkedCell({ ...field, isRequired: false }, value) ?? Prisma.DbNull;
}
async function verifyValues(
  tx: Tx,
  board: Board,
  columns: BoardColumn[],
  input: Record<string, Cell>,
  previous?: Record<string, Cell>,
  upsert = false,
) {
  const actor = currentBoardActor(),
    values = { ...previous },
    known = new Map(columns.map((c) => [c.key, c]));
  if (upsert) requireAdmin();
  for (const key of Object.keys(input)) {
    const field = known.get(key);
    if (!field) throw AppError.badRequest('Campo desconocido: ' + key);
    if (field.isConfidential && !actor.admin) throw AppError.forbidden('Campo confidencial.');
    if (field.type === 'lookup' || field.type === 'files')
      throw AppError.badRequest('Usa la operación dedicada o consulta el valor calculado.');
  }
  for (const field of columns) {
    if (field.type === 'lookup') continue;
    const provided = Object.prototype.hasOwnProperty.call(input, field.key);
    let raw = provided
      ? input[field.key]
      : previous
        ? Object.prototype.hasOwnProperty.call(previous, field.key)
          ? previous[field.key]
          : undefined
        : (field.defaultValue ?? undefined);
    if (upsert && provided && (field.type === 'enum' || field.type === 'enum_multi')) {
      const config = parse(enumConfig, field.config);
      const ensureOption = (label: string) => {
        const existing = config.options.find((o) => o.id === label || o.label === label);
        if (existing) return existing.id;
        const base =
          label
            .normalize('NFD')
            .replace(/\p{M}/gu, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'opcion';
        let id = base;
        for (let i = 1; config.options.some((o) => o.id === id); i++) id = base + '-' + i;
        config.options.push({ id, label, color: '#64748b', order: config.options.length });
        return id;
      };
      if (typeof raw === 'string') raw = ensureOption(raw);
      if (Array.isArray(raw)) raw = parse(z.array(z.string()), raw).map(ensureOption);
      const valid = parse(enumConfig, config);
      if (!isDeepStrictEqual(valid, field.config)) {
        await tx.boardColumn.update({
          where: { ...active(), boardId: board.id, id: field.id },
          data: { config: valid },
        });
        field.config = valid;
        await bump(tx, board.id);
      }
    }
    const value = checkedCell(field, raw);
    if (previous && !provided) continue;
    if (value !== undefined) values[field.key] = value;
    const ids = idsOf(value);
    if (!ids.length) continue;
    if (field.type.startsWith('relation_')) {
      const target = await targetBoard(
        tx,
        board.tenantId,
        parse(relationConfig, field.config).toBoardId,
        actor,
      );
      const rows = await tx.boardItem.findMany({
        where: { ...active(), boardId: target.id, id: { in: ids } },
      });
      if (rows.filter((r) => rowVisible(target, r, actor)).length !== ids.length)
        throw AppError.badRequest('Registro relacionado no disponible.');
    }
    if (field.type.startsWith('contact_') || field.type.startsWith('product_')) {
      const table = field.type.startsWith('contact_') ? Prisma.sql`contacts` : Prisma.sql`products`;
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM ${table} WHERE tenant_id=${board.tenantId}::uuid AND deleted_at IS NULL AND id=ANY(${ids}::uuid[]) ORDER BY id FOR SHARE`;
      if (rows.length !== ids.length)
        throw AppError.badRequest('La relación debe apuntar a un registro activo del tenant.');
    }
  }
  return values;
}

async function validateBoardSettings(
  tx: Tx,
  data: z.infer<typeof boardPatchSchema>,
  boardId?: string,
) {
  const tenantId = requireTenantId();
  if (data.sharedUserIds?.length) {
    const members = await tx.tenantMembership.count({
      where: { tenantId, status: 'active', userId: { in: data.sharedUserIds } },
    });
    if (members !== new Set(data.sharedUserIds).size)
      throw AppError.badRequest('Selecciona miembros activos del tenant.');
  }
  if (data.sharedRoles?.length) {
    const roles = await tx.role.findMany({
      where: { OR: [{ tenantId }, { tenantId: null }], slug: { in: data.sharedRoles } },
      select: { slug: true },
    });
    if (new Set(roles.map((r) => r.slug)).size !== new Set(data.sharedRoles).size)
      throw AppError.badRequest('Selecciona roles del tenant.');
  }
  const ids =
    data.defaultSort
      ?.map((s) => s.fieldId)
      .filter((id) => !['created_at', 'updated_at'].includes(id)) ?? [];
  if (ids.length) {
    const count = boardId
      ? await tx.boardColumn.count({
          where: {
            ...active(),
            boardId,
            id: { in: ids },
            type: { in: ['string', 'number', 'boolean', 'date', 'enum'] },
          },
        })
      : 0;
    if (count !== new Set(ids).size)
      throw AppError.badRequest('El orden requiere campos activos del tablero.');
  }
}

export class BoardsService {
  constructor(private readonly db: PrismaClient) {}
  private locked<T>(callback: (tx: Tx) => Promise<T>, write = true) {
    const tenantId = requireTenantId();
    return this.db.$transaction(
      async (tx) => {
        // Un solo orden de bloqueo cubre pares inversos, cambios de esquema y archivado.
        if (write)
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}::text, 77))`;
        else
          await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${tenantId}::text, 77))`;
        return callback(tx);
      },
      { timeout: 30000 },
    );
  }
  private withBoard<T>(id: string, callback: (tx: Tx, b: Board) => Promise<T>, write = true) {
    return this.locked(
      async (tx) =>
        callback(tx, await targetBoard(tx, requireTenantId(), uuid(id), currentBoardActor())),
      write,
    );
  }
  async listBoards(query: unknown = {}): Promise<Board[]> {
    const { q, limit, offset } = parse(boardListSchema, query);
    return (
      await this.db.board.findMany({
        where: { ...active(), name: q ? { contains: q, mode: 'insensitive' } : undefined },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      })
    )
      .filter((b) => boardVisible(b, currentBoardActor()))
      .slice(offset, (offset ?? 0) + (limit ?? 100));
  }
  createBoard(input: unknown): Promise<Board> {
    const data = parse(boardSchema, input);
    return this.locked(async (tx) => {
      await validateBoardSettings(tx, data);
      return tx.board.create({
        data: { ...data, tenantId: requireTenantId(), ownerUserId: currentBoardActor().userId },
      });
    });
  }
  getBoardSchema(id: string): Promise<{ board: Board; columns: BoardColumn[] }> {
    return this.withBoard(
      id,
      async (tx, board) => ({
        board,
        columns: (await listColumns(tx, board.id)).map((c) =>
          c.isConfidential && !currentBoardActor().admin ? { ...c, defaultValue: null } : c,
        ),
      }),
      false,
    );
  }
  updateBoard(id: string, input: unknown): Promise<Board> {
    const data = parse(boardPatchSchema, input);
    return this.withBoard(id, async (tx, b) => {
      const actor = currentBoardActor();
      if (
        (data.visibility !== undefined ||
          data.sharedRoles !== undefined ||
          data.sharedUserIds !== undefined ||
          data.rowLevelSecurityEnabled !== undefined) &&
        !actor.admin &&
        actor.userId !== b.ownerUserId
      )
        throw AppError.forbidden(
          'Solo el propietario o un administrador puede modificar el acceso.',
        );
      await validateBoardSettings(tx, data, b.id);
      return tx.board.update({ where: { ...active(), id: b.id }, data });
    });
  }
  deleteBoard(id: string): Promise<Board> {
    return this.withBoard(id, async (tx, b) => {
      const linked = await tx.boardColumn.findFirst({
        where: {
          ...active(),
          boardId: { not: b.id },
          board: { deletedAt: null },
          type: { in: ['relation_multi', 'relation_single'] },
          config: { path: ['toBoardId'], equals: b.id },
        },
      });
      if (linked)
        throw AppError.conflict('Otro tablero activo tiene una relación hacia este tablero.');
      const deletedAt = new Date();
      return tx.board.update({
        where: { ...active(), id: b.id },
        data: { deletedAt, purgeAt: new Date(deletedAt.getTime() + 30 * 86400000) },
      });
    });
  }
  restoreBoard(id: string): Promise<Board> {
    return this.locked(async (tx) => {
      const b = await tx.board.findFirst({
        where: {
          id: uuid(id),
          tenantId: requireTenantId(),
          deletedAt: { not: null },
          purgeAt: { gt: new Date() },
        },
      });
      const actor = currentBoardActor();
      if (!b || (!actor.admin && b.ownerUserId !== actor.userId))
        throw AppError.notFound('Tablero no encontrado.');
      // En tableros archivados por la migración 76 los descendientes compartían deleted_at.
      const where = { tenantId: b.tenantId, boardId: b.id, deletedAt: b.deletedAt };
      await tx.boardColumn.updateMany({ where, data: { deletedAt: null } });
      await tx.boardItem.updateMany({ where, data: { deletedAt: null } });
      return tx.board.update({
        where: { id: b.id, tenantId: b.tenantId },
        data: { deletedAt: null, purgeAt: null },
      });
    });
  }
  createColumn(id: string, input: unknown): Promise<BoardColumn> {
    const data = parse(columnSchema, input);
    return this.withBoard(id, async (tx, b) => {
      requireAdmin();
      const columns = await tx.boardColumn.findMany({
        where: { tenantId: b.tenantId, boardId: b.id },
      });
      const live = columns.filter((c) => !c.deletedAt);
      if (live.length >= 250) throw AppError.conflict('El tablero admite hasta 250 campos.');
      if (
        data.isRequired &&
        (data.type === 'lookup' ||
          (await tx.boardItem.count({ where: { ...active(), boardId: b.id } })))
      )
        throw AppError.conflict('Agrega el campo como opcional.');
      const base = fieldKey(data.name),
        used = new Set(columns.map((c) => c.key));
      let key = base;
      for (let i = 1; used.has(key); i++) key = base + '_' + i;
      const field = await tx.boardColumn.create({
        data: {
          ...data,
          defaultValue: undefined,
          config: columnConfig(data.type, data.config),
          key,
          tenantId: b.tenantId,
          boardId: b.id,
          position: data.position ?? Math.max(-1, ...live.map((c) => c.position)) + 1,
        },
      });
      const value = defaultFor(field, data.defaultValue);
      await schemaRefs(tx, b, field, currentBoardActor());
      await bump(tx, b.id);
      return value === Prisma.DbNull
        ? field
        : tx.boardColumn.update({
            where: { ...active(), id: field.id },
            data: { defaultValue: value },
          });
    });
  }
  async updateColumn(id: string, colId: string, input: unknown): Promise<BoardColumn> {
    const data = parse(columnPatchSchema, input);
    return this.withBoard(id, async (tx, b) => {
      requireAdmin();
      const where = { ...active(), boardId: b.id, id: uuid(colId) };
      const old = await tx.boardColumn.findFirstOrThrow({ where });
      const config = columnConfig(old.type, data.config ?? old.config);
      if (old.type.startsWith('relation_')) {
        const prev = parse(relationConfig, old.config),
          next = parse(relationConfig, config);
        if (prev.toBoardId !== next.toBoardId)
          throw AppError.conflict('El destino de una relación no puede cambiar.');
        if (prev.pairedFieldId && prev.pairedFieldId !== next.pairedFieldId) {
          if (next.pairedFieldId)
            throw AppError.conflict('Desempareja los campos antes de crear un par diferente.');
          const pair = await tx.boardColumn.findFirstOrThrow({
            where: { ...active(), boardId: prev.toBoardId, id: prev.pairedFieldId },
          });
          const inverse = parse(relationConfig, pair.config);
          await tx.boardColumn.update({
            where: { ...active(), boardId: pair.boardId, id: pair.id },
            data: {
              config: { toBoardId: inverse.toBoardId, displayFieldId: inverse.displayFieldId },
            },
          });
          await bump(tx, pair.boardId);
        }
      }
      const field = { ...old, ...data, config } as BoardColumn;
      if (field.type === 'lookup' && field.isRequired)
        throw AppError.badRequest('Un lookup no puede ser obligatorio.');
      await schemaRefs(tx, b, field, currentBoardActor());
      if (data.config !== undefined || data.isRequired) {
        for (const row of await tx.boardItem.findMany({ where: { ...active(), boardId: b.id } })) {
          try {
            checkedCell(field, cells(row)[field.key]);
          } catch {
            throw AppError.conflict('El cambio es incompatible con los valores existentes.');
          }
        }
      }
      const value = defaultFor(
        field,
        data.defaultValue === undefined ? (old.defaultValue ?? undefined) : data.defaultValue,
      );
      await bump(tx, b.id);
      return tx.boardColumn.update({ where, data: { ...data, config, defaultValue: value } });
    });
  }
  reorderColumns(id: string, input: unknown): Promise<BoardColumn[]> {
    const { columnIds, expectedRevision } = parse(reorderSchema, input);
    return this.withBoard(id, async (tx, b) => {
      requireAdmin();
      const cols = await listColumns(tx, b.id);
      if (
        b.schemaRevision !== expectedRevision ||
        cols.length !== columnIds.length ||
        cols.some((c) => !columnIds.includes(c.id))
      )
        throw AppError.conflict('El esquema cambió en otra sesión.');
      await tx.$executeRaw`UPDATE board_columns c SET position=u.ord-1,updated_at=now() FROM unnest(${columnIds}::uuid[]) WITH ORDINALITY u(id,ord) WHERE c.tenant_id=${b.tenantId}::uuid AND c.board_id=${b.id}::uuid AND c.id=u.id`;
      await bump(tx, b.id);
      return listColumns(tx, b.id);
    });
  }
  deleteColumn(id: string, colId: string): Promise<BoardColumn> {
    return this.withBoard(id, async (tx, b) => {
      requireAdmin();
      const where = { ...active(), boardId: b.id, id: uuid(colId) };
      const field = await tx.boardColumn.findFirstOrThrow({ where });
      const references = [
        'displayFieldId',
        'pairedFieldId',
        'relationFieldId',
        'targetFieldId',
      ].map((k) => ({ config: { path: [k], equals: field.id } }));
      if (
        await tx.boardColumn.findFirst({
          where: { ...active(), board: { deletedAt: null }, OR: references },
        })
      )
        throw AppError.conflict('Otro campo depende de este campo.');
      await tx.$executeRaw`UPDATE board_items SET "values"="values"-${field.key}::text, revision=revision+1,updated_at=now() WHERE tenant_id=${b.tenantId}::uuid AND board_id=${b.id}::uuid AND "values" ? ${field.key}::text`;
      await bump(tx, b.id);
      return tx.boardColumn.update({ where, data: { deletedAt: new Date() } });
    });
  }
  private async create(tx: Tx, b: Board, input: unknown) {
    const data = parse(itemSchema, input),
      cols = await listColumns(tx, b.id),
      actor = currentBoardActor();
    const values = await verifyValues(
      tx,
      b,
      cols,
      data.values ?? {},
      undefined,
      data.upsertEnumOptions,
    );
    const last = await tx.boardItem.aggregate({
      where: { ...active(), boardId: b.id },
      _max: { position: true },
    });
    const item = await tx.boardItem.create({
      data: {
        tenantId: b.tenantId,
        boardId: b.id,
        title: data.title ?? '',
        position: data.position ?? (last._max.position ?? -1) + 1,
        values,
        ownerUserId: actor.userId,
        scopeGroupIds:
          b.visibility === 'shared'
            ? (actor.groups ?? [])
                .filter((group) => b.sharedRoles.includes(group.slug))
                .map((group) => group.id)
            : [],
      },
    });
    await syncPairs(tx, b, item, cols, {}, values, actor);
    return (await presentItems(tx, b, cols, [await getItem(tx, b, item.id)], actor))[0];
  }
  createItem(id: string, input: unknown): Promise<PresentedItem> {
    return this.withBoard(id, (tx, b) => this.create(tx, b, input));
  }
  async bulkCreate(
    id: string,
    input: unknown,
  ): Promise<{
    created: PresentedItem[];
    failed: { index: number; message: string }[];
    summary: { created: number; failed: number; total: number };
  }> {
    const { rows } = parse(
      z.strictObject({
        rows: z.array(z.unknown()).min(1).max(env.BOARD_BULK_LIMIT),
      }),
      input,
    );
    await this.getBoardSchema(id);
    const created = [],
      failed = [];
    for (const [index, row] of rows.entries())
      try {
        created.push(await this.createItem(id, row));
      } catch (error) {
        if (!(error instanceof AppError) || error.statusCode >= 500) throw error;
        failed.push({ index, message: error.message });
      }
    return {
      created,
      failed,
      summary: { created: created.length, failed: failed.length, total: rows.length },
    };
  }
  private async update(tx: Tx, b: Board, item: BoardItem, input: unknown) {
    const data = parse(itemPatchSchema, input);
    if (data.expectedRevision !== item.revision)
      throw AppError.conflict('El registro cambió en otra sesión.');
    const cols = await listColumns(tx, b.id),
      before = cells(item),
      actor = currentBoardActor();
    const after = await verifyValues(
      tx,
      b,
      cols,
      data.values ?? {},
      before,
      data.upsertEnumOptions,
    );
    await persistItem(tx, item, after, actor, data.title, data.position);
    await syncPairs(tx, b, item, cols, before, after, actor);
    return (await presentItems(tx, b, cols, [await getItem(tx, b, item.id)], actor))[0];
  }
  updateItem(id: string, itemId: string, input: unknown): Promise<PresentedItem> {
    return this.withBoard(id, async (tx, b) =>
      this.update(tx, b, await getItem(tx, b, itemId), input),
    );
  }
  changeRelation(
    id: string,
    itemId: string,
    colId: string,
    input: unknown,
  ): Promise<PresentedItem> {
    const { targetId, operation, expectedRevision } = parse(
      z.strictObject({
        targetId: boardIdSchema,
        operation: z.enum(['link', 'unlink']),
        expectedRevision: z.int().positive(),
      }),
      input,
    );
    return this.withBoard(id, async (tx, b) => {
      const item = await getItem(tx, b, itemId),
        field = await tx.boardColumn.findFirstOrThrow({
          where: { ...active(), id: uuid(colId), boardId: b.id },
        });
      if (!field.type.startsWith('relation_'))
        throw AppError.badRequest('Selecciona una relación a tablero.');
      const prev = idsOf(cells(item)[field.key]);
      const next =
        operation === 'unlink'
          ? prev.filter((v) => v !== targetId)
          : field.type === 'relation_single'
            ? [targetId]
            : [...new Set([...prev, targetId])];
      return this.update(tx, b, item, {
        expectedRevision,
        values: { [field.key]: field.type === 'relation_single' ? (next[0] ?? null) : next },
      });
    });
  }
  deleteItem(id: string, itemId: string): Promise<{ id: string }> {
    return this.withBoard(id, async (tx, b) => {
      const item = await getItem(tx, b, itemId);
      const refs = await tx.boardColumn.findMany({
        where: {
          ...active(),
          type: { in: ['relation_single', 'relation_multi'] },
          config: { path: ['toBoardId'], equals: b.id },
        },
      });
      for (const ref of refs) {
        // La limpieza también cubre tableros archivados para una restauración posterior.
        const rows = await tx.boardItem.findMany({
          where: {
            tenantId: b.tenantId,
            boardId: ref.boardId,
            values:
              ref.type === 'relation_single'
                ? { path: [ref.key], equals: item.id }
                : { path: [ref.key], array_contains: [item.id] },
          },
        });
        for (const row of rows) {
          if (row.id === item.id) continue;
          const values = cells(row);
          values[ref.key] =
            ref.type === 'relation_single'
              ? null
              : idsOf(values[ref.key]).filter((v) => v !== item.id);
          await persistItem(tx, row, values, currentBoardActor());
        }
      }
      // Excepción al archivado: el historial se elimina mediante la FK con CASCADE.
      await tx.boardItem.delete({ where: { ...active(), id: item.id, boardId: b.id } });
      return { id: item.id };
    });
  }
  getRecord(id: string, itemId: string): Promise<PresentedItem> {
    return this.withBoard(
      id,
      async (tx, board) => {
        const item = await getItem(tx, board, itemId);
        return (
          await presentItems(
            tx,
            board,
            await listColumns(tx, board.id),
            [item],
            currentBoardActor(),
          )
        )[0];
      },
      false,
    );
  }
  history(id: string, itemId: string): Promise<BoardItemHistory[]> {
    return this.withBoard(
      id,
      async (tx, b) => {
        const item = await getItem(tx, b, itemId),
          actor = currentBoardActor();
        const permitted = new Set(
          (await listColumns(tx, b.id)).filter((c) => !c.isConfidential).map((c) => c.key),
        );
        const rows = await tx.boardItemHistory.findMany({
          where: { tenantId: b.tenantId, boardId: b.id, itemId: item.id },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });
        return rows.map((row) => ({
          ...row,
          changes: actor.admin
            ? row.changes
            : Array.isArray(row.changes)
              ? row.changes.filter(
                  (c) =>
                    c &&
                    typeof c === 'object' &&
                    !Array.isArray(c) &&
                    typeof c.fieldKey === 'string' &&
                    (permitted.has(c.fieldKey) || ['$title', '$position'].includes(c.fieldKey)),
                )
              : [],
        }));
      },
      false,
    );
  }
  listItems(id: string, input: unknown = {}): Promise<{ items: PresentedItem[]; total: number }> {
    const {
      q,
      expand_relations,
      filters = [],
      limit = 100,
      offset = 0,
    } = parse(itemSearchSchema, input);
    return this.withBoard(
      id,
      async (tx, b) => {
        const cols = await listColumns(tx, b.id),
          actor = currentBoardActor(),
          predicates = filters.map((f) => {
            const col = cols.find((c) => c.id === f.column_id);
            if (
              !col ||
              (!actor.admin && col.isConfidential) ||
              ['lookup', 'files'].includes(col.type)
            )
              throw AppError.badRequest('Campo no disponible para filtros.');
            return itemPredicate(col, f);
          });
        if (q) {
          const keys = cols
            .filter((c) => c.type === 'string' && (actor.admin || !c.isConfidential))
            .map((c) => c.key);
          predicates.push(
            Prisma.sql`(strpos(lower(title),lower(${q}))>0 OR EXISTS (SELECT 1 FROM jsonb_each_text("values") cell WHERE cell.key=ANY(${keys}::text[]) AND strpos(lower(cell.value),lower(${q}))>0))`,
          );
        }
        if (b.rowLevelSecurityEnabled && !actor.admin)
          predicates.push(
            Prisma.sql`(owner_user_id=${actor.userId ?? null}::uuid OR scope_group_ids && ${actor.groupIds}::uuid[])`,
          );
        const where = Prisma.sql`FROM board_items WHERE tenant_id=${b.tenantId}::uuid AND board_id=${b.id}::uuid AND deleted_at IS NULL ${predicates.length ? Prisma.sql`AND ${Prisma.join(predicates, ' AND ')}` : Prisma.empty}`;
        const [{ count }] = await tx.$queryRaw<{ count: bigint }[]>`SELECT count(*) ${where}`;
        const ids = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id ${where} ORDER BY position,id LIMIT ${limit} OFFSET ${offset}`;
        const rows = await tx.boardItem.findMany({
          where: { ...active(), boardId: b.id, id: { in: ids.map((r) => r.id) } },
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
        });
        const visible = await presentItems(tx, b, cols, rows, actor);
        return {
          items: expand_relations ? await legacyExpansion(tx, b, cols, visible) : visible,
          total: Number(count),
        };
      },
      false,
    );
  }
}
