import { type Board, type BoardColumn, type BoardItem, type Prisma } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import { AppError } from '../../utils/app-error';
import { parse } from '../commerce/commerce.schemas';
import { boardVisible, rowVisible, type BoardActor } from './board-access';
import { checkedCell, idsOf } from './board-values';
import { cellSchema, lookupConfig, relationConfig, type Cell } from './boards.schemas';
import { z } from 'zod';

export type PresentedItem = Omit<BoardItem, 'values'> & {
  values: Record<string, Cell | (string | number | boolean)[]>;
  redactedFields: string[];
  relations?: Record<
    string,
    { id: string; name: string; email?: string | null; price?: Prisma.Decimal }
  >;
};
export type Tx = Prisma.TransactionClient;
export const cells = (item: BoardItem): Record<string, Cell> =>
  parse(z.record(z.string(), cellSchema), item.values);
export async function targetBoard(
  tx: Tx,
  tenantId: string,
  id: string,
  actor: BoardActor,
): Promise<Board> {
  const board = await tx.board.findFirst({ where: { tenantId, id, deletedAt: null } });
  if (!board || !boardVisible(board, actor)) throw AppError.notFound('Tablero no encontrado.');
  return board;
}
export async function schemaRefs(
  tx: Tx,
  board: Board,
  field: BoardColumn,
  actor: BoardActor,
): Promise<void> {
  const { tenantId } = board;
  if (field.type.startsWith('relation_')) {
    const cfg = parse(relationConfig, field.config);
    await targetBoard(tx, tenantId, cfg.toBoardId, actor);
    const target = { tenantId, boardId: cfg.toBoardId, deletedAt: null };
    await tx.boardColumn.findFirstOrThrow({ where: { ...target, id: cfg.displayFieldId } });
    if (cfg.pairedFieldId) {
      const pair = await tx.boardColumn.findFirstOrThrow({
        where: { ...target, id: cfg.pairedFieldId },
      });
      if (
        field.id === pair.id ||
        !pair.type.startsWith('relation_') ||
        (field.type === 'relation_multi' && pair.type === 'relation_multi')
      )
        throw AppError.badRequest('El par de relaciones es incompatible.');
      const other = parse(relationConfig, pair.config);
      if (other.toBoardId !== board.id || (other.pairedFieldId && other.pairedFieldId !== field.id))
        throw AppError.conflict('El campo inverso pertenece a otra relación.');
      if (!other.pairedFieldId) {
        const populated = await tx.boardItem.findMany({
          where: { tenantId, boardId: { in: [board.id, cfg.toBoardId] }, deletedAt: null },
          select: { boardId: true, values: true },
        });
        if (
          populated.some((item) =>
            [field, pair].some(
              (f) =>
                f.boardId === item.boardId &&
                idsOf((item.values as Record<string, unknown>)[f.key]).length,
            ),
          )
        )
          throw AppError.conflict('Vacía las relaciones antes de emparejarlas.');
        await tx.boardColumn.update({
          where: { id: pair.id, tenantId },
          data: { config: { ...other, pairedFieldId: field.id } },
        });
        await tx.board.update({
          where: { id: pair.boardId, tenantId },
          data: { schemaRevision: { increment: 1 } },
        });
      }
    }
  }
  if (field.type === 'lookup') {
    const cfg = parse(lookupConfig, field.config);
    const source = await tx.boardColumn.findFirstOrThrow({
      where: { tenantId, boardId: board.id, id: cfg.relationFieldId, deletedAt: null },
    });
    if (!source.type.startsWith('relation_'))
      throw AppError.badRequest('El origen debe ser una relación a tablero.');
    const target = parse(relationConfig, source.config).toBoardId;
    await targetBoard(tx, tenantId, target, actor);
    const dest = await tx.boardColumn.findFirstOrThrow({
      where: { tenantId, boardId: target, id: cfg.targetFieldId, deletedAt: null },
    });
    if (['files', 'lookup', 'enum_multi'].includes(dest.type))
      throw AppError.badRequest('El destino del lookup no es compatible.');
  }
}
type Change = { fieldKey: string; previousValue: Cell; newValue: Cell };
export async function persistItem(
  tx: Tx,
  item: BoardItem,
  next: Record<string, Cell>,
  actor: BoardActor,
  title = item.title,
  position = item.position,
): Promise<BoardItem> {
  const before = cells(item);
  const changes: Change[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
    if (!isDeepStrictEqual(before[key], next[key]))
      changes.push({
        fieldKey: key,
        previousValue: before[key] ?? null,
        newValue: next[key] ?? null,
      });
  }
  if (title !== item.title)
    changes.push({ fieldKey: '$title', previousValue: item.title, newValue: title });
  if (position !== item.position)
    changes.push({ fieldKey: '$position', previousValue: item.position, newValue: position });
  if (!changes.length) return item;
  const { tenantId, boardId, id: itemId } = item;
  const updated = await tx.boardItem.update({
    where: { id: itemId, tenantId, boardId, revision: item.revision },
    data: { title, position, values: next, revision: { increment: 1 } },
  });
  await tx.boardItemHistory.create({
    data: { tenantId, boardId, itemId, changes, actorUserId: actor.userId },
  });
  return updated;
}

// Propagación por diferencias. Un reemplazo single puede desplazar un tercer registro.
export async function syncPairs(
  tx: Tx,
  board: Board,
  item: BoardItem,
  columns: BoardColumn[],
  before: Record<string, Cell>,
  after: Record<string, Cell>,
  actor: BoardActor,
): Promise<void> {
  type Edge = { source: string; id: string; boardId: string; fieldId: string; add: boolean };
  const queue: Edge[] = [];
  function enqueue(source: string, col: BoardColumn, old: unknown, value: unknown) {
    const cfg = parse(relationConfig, col.config);
    if (!cfg.pairedFieldId) return;
    const prev = idsOf(old),
      next = idsOf(value);
    for (const [arr, other, add] of [
      [prev, next, false],
      [next, prev, true],
    ] as const) {
      for (const id of arr)
        if (!other.includes(id))
          queue.push({ source, id, boardId: cfg.toBoardId, fieldId: cfg.pairedFieldId, add });
    }
  }
  for (const col of columns.filter((c) => c.type.startsWith('relation_')))
    enqueue(item.id, col, before[col.key], after[col.key]);
  for (let index = 0; index < queue.length; index++) {
    const edge = queue[index];
    const target = await targetBoard(tx, board.tenantId, edge.boardId, actor);
    const where = { tenantId: board.tenantId, boardId: target.id, deletedAt: null };
    const row = await tx.boardItem.findFirst({ where: { ...where, id: edge.id } });
    if (!row || !rowVisible(target, row, actor))
      throw AppError.badRequest('Registro relacionado no disponible.');
    const pair = await tx.boardColumn.findFirstOrThrow({ where: { ...where, id: edge.fieldId } });
    const values = cells(row),
      previous = idsOf(values[pair.key]);
    if (previous.includes(edge.source) === edge.add) continue;
    const next = edge.add
      ? pair.type === 'relation_multi'
        ? [...previous, edge.source]
        : [edge.source]
      : previous.filter((id) => id !== edge.source);
    const val = pair.type === 'relation_multi' ? next : (next[0] ?? null);
    checkedCell(pair, val);
    if (pair.isConfidential && !actor.admin)
      throw AppError.forbidden('La relación inversa es confidencial.');
    await persistItem(tx, row, { ...values, [pair.key]: val }, actor);
    enqueue(row.id, pair, previous, next);
  }
}

export async function presentItems(
  tx: Tx,
  board: Board,
  columns: BoardColumn[],
  items: BoardItem[],
  actor: BoardActor,
  includeConfidential = actor.admin,
): Promise<PresentedItem[]> {
  const output = items.map((item) => ({
    ...item,
    searchText: '',
    values: { ...cells(item) } as Record<string, Cell | (string | number | boolean)[]>,
    redactedFields: [] as string[],
  }));
  for (const field of columns) {
    if (field.isConfidential && !includeConfidential) {
      for (const row of output) {
        row.values[field.key] = null;
        row.redactedFields.push(field.key);
      }
      continue;
    }
    if (field.type !== 'lookup') continue;
    const cfg = parse(lookupConfig, field.config),
      source = columns.find((c) => c.id === cfg.relationFieldId);
    for (const row of output) row.values[field.key] = null;
    if (!source) continue;
    const targetId = parse(relationConfig, source.config).toBoardId;
    const destBoard = await tx.board.findFirst({
      where: { tenantId: board.tenantId, id: targetId, deletedAt: null },
    });
    if (!destBoard || !boardVisible(destBoard, actor)) continue;
    const where = { tenantId: board.tenantId, boardId: targetId, deletedAt: null };
    const dest = await tx.boardColumn.findFirst({ where: { ...where, id: cfg.targetFieldId } });
    if (!dest) continue;
    if ((source.isConfidential || dest.isConfidential) && !includeConfidential) {
      for (const row of output) row.redactedFields.push(field.key);
      continue;
    }
    const ids = [...new Set(output.flatMap((row) => idsOf(row.values[source.key])))];
    const targets = await tx.boardItem.findMany({ where: { ...where, id: { in: ids } } });
    const byId = new Map(
      targets.filter((r) => rowVisible(destBoard, r, actor)).map((r) => [r.id, cells(r)[dest.key]]),
    );
    if (dest.type.startsWith('relation_')) {
      const { toBoardId } = parse(relationConfig, dest.config);
      const relatedBoard = await tx.board.findFirst({
        where: { tenantId: board.tenantId, id: toBoardId, deletedAt: null },
      });
      if (!relatedBoard || !boardVisible(relatedBoard, actor)) continue;
      const relatedRows = await tx.boardItem.findMany({
        where: {
          tenantId: board.tenantId,
          boardId: toBoardId,
          deletedAt: null,
          id: { in: [...new Set([...byId.values()].flatMap(idsOf))] },
        },
      });
      const allowed = new Set(
        relatedRows.filter((row) => rowVisible(relatedBoard, row, actor)).map((row) => row.id),
      );
      for (const [id, value] of byId) {
        if (Array.isArray(value))
          byId.set(
            id,
            idsOf(value).filter((target) => allowed.has(target)),
          );
        else if (typeof value === 'string' && !allowed.has(value)) byId.delete(id);
      }
    }
    for (const row of output) {
      const values: (string | number | boolean)[] = [];
      for (const id of idsOf(row.values[source.key])) {
        const value = byId.get(id);
        if (Array.isArray(value)) values.push(...value);
        else if (value != null) values.push(value);
      }
      if (values.length) {
        const result =
          cfg.aggregation === 'firstValue'
            ? values[0]
            : cfg.aggregation === 'lastValue'
              ? values[values.length - 1]
              : cfg.aggregation === 'uniqueValues'
                ? [...new Set(values)]
                : values;
        row.values[field.key] = result;
      }
    }
  }
  return output;
}

export async function legacyExpansion(
  tx: Tx,
  board: Board,
  columns: BoardColumn[],
  rows: PresentedItem[],
): Promise<PresentedItem[]> {
  const contacts = columns.filter((c) => c.type === 'contact_single'),
    products = columns.filter((c) => c.type === 'product_single');
  const ids = (fields: BoardColumn[]) => [
    ...new Set(rows.flatMap((r) => fields.flatMap((c) => idsOf(r.values[c.key])))),
  ];
  const people = await tx.contact.findMany({
    where: { tenantId: board.tenantId, deletedAt: null, id: { in: ids(contacts) } },
    select: { id: true, name: true, email: true },
  });
  const goods = await tx.product.findMany({
    where: { tenantId: board.tenantId, deletedAt: null, id: { in: ids(products) } },
    select: { id: true, name: true, price: true },
  });
  const entries = new Map<string, (typeof people)[number] | (typeof goods)[number]>(
    [...people, ...goods].map((r) => [r.id, r]),
  );
  return rows.map((row) => {
    const relations: Record<string, (typeof people)[number] | (typeof goods)[number]> = {};
    for (const c of [...contacts, ...products]) {
      const summary = entries.get(String(row.values[c.key]));
      if (summary) relations[c.key] = summary;
    }
    return { ...row, relations };
  });
}
