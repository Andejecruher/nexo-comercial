import type { Board, BoardColumn, BoardView } from '@prisma/client';
import { AppError } from '../../utils/app-error';
import { parse } from '../commerce/commerce.schemas';
import type { BoardActor } from './board-access';
import { orderBy, validateFilter } from './board-query';
import type { Tx } from './board-relations';
import {
  filtersSchema,
  sortSchema,
  viewSchema,
  type ItemFilter,
  type ItemSearch,
  type Sort,
} from './boards.schemas';
import type { z } from 'zod';

export type PresentedView = Omit<BoardView, 'filters' | 'sort' | 'visibleProperties'> & {
  filters: ItemFilter[];
  sort: Sort;
  visibleProperties: string[];
};
type ViewInput = Partial<z.infer<typeof viewSchema>>;

const scope = (board: Board) => ({ tenantId: board.tenantId, boardId: board.id });
const usable = (columns: BoardColumn[], actor: BoardActor) =>
  new Set(
    columns.filter((column) => actor.admin || !column.isConfidential).map((column) => column.id),
  );

export function presentView(
  view: BoardView,
  columns: BoardColumn[],
  actor: BoardActor,
): PresentedView {
  const allowed = usable(columns, actor);
  const filters = filtersSchema.safeParse(view.filters);
  const sort = sortSchema.safeParse(view.sort);
  return {
    ...view,
    filters: (filters.data ?? []).filter((filter) => allowed.has(filter.column_id)),
    sort: (sort.data ?? []).filter(
      ({ fieldId }) => ['created_at', 'updated_at'].includes(fieldId) || allowed.has(fieldId),
    ),
    visibleProperties: Array.isArray(view.visibleProperties)
      ? view.visibleProperties.filter(
          (id): id is string => typeof id === 'string' && allowed.has(id),
        )
      : [],
  };
}

export async function listViews(tx: Tx, board: Board): Promise<BoardView[]> {
  const views = await tx.boardView.findMany({
    where: scope(board),
    orderBy: [{ isDefault: 'desc' }, { name: 'asc' }, { id: 'asc' }],
  });
  if (views.length) return views;
  return [
    await tx.boardView.create({
      data: { ...scope(board), name: 'Vista general', isDefault: true },
    }),
  ];
}

export async function findView(tx: Tx, board: Board, id: string): Promise<BoardView> {
  const view = await tx.boardView.findFirst({ where: { ...scope(board), id } });
  if (!view) throw AppError.notFound('Vista no encontrada.');
  return view;
}

export function viewData(input: ViewInput, columns: BoardColumn[], actor: BoardActor): ViewInput {
  // Los campos archivados pueden seguir presentes en clientes que editaron la vista antes del cambio.
  const active = new Set(columns.map((column) => column.id));
  const allowed = usable(columns, actor);
  const filters = input.filters?.filter((filter) => active.has(filter.column_id));
  for (const filter of filters ?? []) validateFilter(columns, filter, actor);
  const sort = input.sort?.filter(
    ({ fieldId }) => ['created_at', 'updated_at'].includes(fieldId) || active.has(fieldId),
  );
  orderBy(columns, sort ?? [], actor);
  return {
    ...input,
    filters,
    sort,
    visibleProperties: input.visibleProperties?.filter((id) => allowed.has(id)),
  };
}

export async function setDefault(tx: Tx, board: Board, except?: string): Promise<void> {
  await tx.boardView.updateMany({
    where: { ...scope(board), isDefault: true, id: except ? { not: except } : undefined },
    data: { isDefault: false, revision: { increment: 1 } },
  });
}

export async function ensureDefault(tx: Tx, board: Board): Promise<void> {
  const [first] = await listViews(tx, board);
  if (!first.isDefault)
    await tx.boardView.update({
      where: { ...scope(board), id: first.id },
      data: { isDefault: true, revision: { increment: 1 } },
    });
}

export async function applyView(
  tx: Tx,
  board: Board,
  columns: BoardColumn[],
  actor: BoardActor,
  search: ItemSearch,
): Promise<ItemSearch & { sort: Sort }> {
  const view = search.viewId ? await findView(tx, board, search.viewId) : undefined;
  const presented = view && presentView(view, columns, actor);
  const defaultSort = (sortSchema.safeParse(board.defaultSort).data ?? []).filter(
    ({ fieldId }) =>
      ['created_at', 'updated_at'].includes(fieldId) || usable(columns, actor).has(fieldId),
  );
  return {
    ...search,
    filters: search.filters ?? presented?.filters,
    sort: search.sort ?? (presented?.sort.length ? presented.sort : defaultSort),
  };
}

export async function removeFieldFromViews(tx: Tx, board: Board, columnId: string): Promise<void> {
  for (const view of await tx.boardView.findMany({ where: scope(board) })) {
    const filters = parse(filtersSchema, view.filters);
    const sort = parse(sortSchema, view.sort);
    const visibleProperties = Array.isArray(view.visibleProperties) ? view.visibleProperties : [];
    const nextFilters = filters.filter((filter) => filter.column_id !== columnId);
    const nextSort = sort.filter((field) => field.fieldId !== columnId);
    const nextProperties = visibleProperties.filter((id) => id !== columnId);
    if (
      nextFilters.length === filters.length &&
      nextSort.length === sort.length &&
      nextProperties.length === visibleProperties.length
    )
      continue;
    await tx.boardView.update({
      where: { ...scope(board), id: view.id },
      data: {
        filters: nextFilters,
        sort: nextSort,
        visibleProperties: nextProperties as string[],
        revision: { increment: 1 },
      },
    });
  }
}
