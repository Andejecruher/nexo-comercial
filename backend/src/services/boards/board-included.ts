import type { Board, BoardColumn } from '@prisma/client';
import { parse } from '../commerce/commerce.schemas';
import { boardVisible, rowVisible, type BoardActor } from './board-access';
import { cells, type PresentedItem, type Tx } from './board-relations';
import { idsOf } from './board-values';
import { enumConfig, relationConfig } from './boards.schemas';

type Label = { id: string; label: string };
export type Included = Record<string, Label[]>;

export function labelValue(
  column: BoardColumn,
  value: PresentedItem['values'][string] | undefined,
): string {
  const options =
    column.type === 'enum' || column.type === 'enum_multi'
      ? new Map(parse(enumConfig, column.config).options.map((option) => [option.id, option.label]))
      : undefined;
  const render = (part: string | number | boolean) => options?.get(String(part)) ?? String(part);
  return Array.isArray(value) ? value.map(render).join(', ') : value == null ? '' : render(value);
}

export async function includeLabels(
  tx: Tx,
  board: Board,
  columns: BoardColumn[],
  items: PresentedItem[],
  actor: BoardActor,
  includeConfidential = actor.admin,
): Promise<Included> {
  const relations = columns.filter((column) => column.type.startsWith('relation_'));
  const contacts = columns.filter((column) => column.type.startsWith('contact_'));
  const products = columns.filter((column) => column.type.startsWith('product_'));
  if (!items.length || (!relations.length && !contacts.length && !products.length)) return {};
  const permitted = (column: BoardColumn) => includeConfidential || !column.isConfidential;
  const ids = (column: BoardColumn) =>
    permitted(column) ? [...new Set(items.flatMap((item) => idsOf(item.values[column.key])))] : [];
  const unionIds = (fields: BoardColumn[]) => [...new Set(fields.flatMap(ids))];
  const mappings = relations.filter(permitted).map((column) => ({
    column,
    ...parse(relationConfig, column.config),
  }));
  const tenantId = board.tenantId;
  const where = { tenantId, deletedAt: null };
  const targetIds = [...new Set(mappings.map((mapping) => mapping.toBoardId))];
  const [people, goods, targets, fields] = await Promise.all([
    tx.contact.findMany({
      where: { ...where, id: { in: unionIds(contacts) } },
      select: { id: true, name: true, email: true },
    }),
    tx.product.findMany({
      where: { ...where, id: { in: unionIds(products) } },
      select: { id: true, name: true, sku: true },
    }),
    tx.board.findMany({ where: { ...where, id: { in: targetIds } } }),
    tx.boardColumn.findMany({
      where: {
        ...where,
        boardId: { in: targetIds },
        id: { in: mappings.map((mapping) => mapping.displayFieldId) },
      },
    }),
  ]);
  const visibleBoards = new Map(
    targets.filter((target) => boardVisible(target, actor)).map((target) => [target.id, target]),
  );
  const targetItems = await tx.boardItem.findMany({
    where: {
      ...where,
      boardId: { in: [...visibleBoards.keys()] },
      id: { in: unionIds(relations) },
    },
  });
  const related = new Map(
    targetItems
      .filter((item) => {
        const target = visibleBoards.get(item.boardId);
        return target && rowVisible(target, item, actor);
      })
      .map((item) => [item.id, item]),
  );
  const fieldById = new Map(fields.map((field) => [field.id, field]));
  const peopleById = new Map(people.map((person) => [person.id, person]));
  const goodsById = new Map(goods.map((product) => [product.id, product]));
  const included: Included = {};
  function add(column: BoardColumn, label: (id: string) => string | undefined) {
    const labels = ids(column).flatMap((id) => {
      const text = label(id);
      return text === undefined ? [] : [{ id, label: text }];
    });
    included[column.key] = labels;
    if (!column.type.startsWith('relation_')) return;
    const visible = new Set(labels.map(({ id }) => id));
    for (const item of items) {
      const value = item.values[column.key];
      if (typeof value === 'string' && !visible.has(value)) item.values[column.key] = null;
      if (Array.isArray(value))
        item.values[column.key] = idsOf(value).filter((id) => visible.has(id));
    }
  }
  for (const { column, toBoardId, displayFieldId } of mappings) {
    const display = fieldById.get(displayFieldId);
    add(column, (id) => {
      const item = related.get(id);
      if (!item || item.boardId !== toBoardId) return undefined;
      if (
        display &&
        permitted(display) &&
        ['string', 'number', 'boolean', 'date', 'enum', 'enum_multi'].includes(display.type)
      )
        return labelValue(display, cells(item)[display.key]) || item.title;
      return item.title;
    });
  }
  for (const column of contacts.filter(permitted)) {
    add(column, (id) => {
      const person = peopleById.get(id);
      return (column.config as { displayFieldId?: string }).displayFieldId === 'email'
        ? (person?.email ?? person?.name ?? undefined)
        : (person?.name ?? person?.email ?? (person ? '' : undefined));
    });
  }
  for (const column of products.filter(permitted)) {
    add(column, (id) => {
      const product = goodsById.get(id);
      return (column.config as { displayFieldId?: string }).displayFieldId === 'sku'
        ? product?.sku
        : product?.name;
    });
  }
  return included;
}
