import { Prisma, type Board, type BoardColumn, type BoardItem } from '@prisma/client';
import { AppError } from '../../utils/app-error';
import { parse } from '../commerce/commerce.schemas';
import { boardVisible, type BoardActor } from './board-access';
import type { Tx } from './board-relations';
import { checkedCell } from './board-values';
import {
  relationConfig,
  type Cell,
  type ItemFilter,
  type ItemSearch,
  type Sort,
} from './boards.schemas';

function rowScope(board: Board, actor: BoardActor, target = false): Prisma.Sql {
  if (!board.rowLevelSecurityEnabled || actor.admin) return Prisma.sql`TRUE`;
  const owner = target ? Prisma.sql`related.owner_user_id` : Prisma.sql`owner_user_id`;
  const groups = target ? Prisma.sql`related.scope_group_ids` : Prisma.sql`scope_group_ids`;
  return actor.userId
    ? Prisma.sql`(${owner}=${actor.userId}::uuid OR ${groups} && ${actor.groupIds}::uuid[])`
    : Prisma.sql`FALSE`;
}

function compareValue(column: BoardColumn, raw: Cell | undefined) {
  const value = checkedCell({ ...column, isRequired: false }, raw);
  if (
    value == null ||
    (typeof value === 'string' && !value.trim()) ||
    (Array.isArray(value) && !value.length)
  )
    throw AppError.badRequest('Para filtrar valores vacíos, usa isEmpty.');
  return value;
}

function sortCast(column: BoardColumn) {
  switch (column.type) {
    case 'number':
      return Prisma.sql`numeric`;
    case 'date':
      return Prisma.sql`timestamptz`;
    case 'boolean':
      return Prisma.sql`boolean`;
    default:
      return Prisma.sql`text`;
  }
}

const operators = {
  eq: Prisma.sql`=`,
  neq: Prisma.sql`<>`,
  gt: Prisma.sql`>`,
  gte: Prisma.sql`>=`,
  lt: Prisma.sql`<`,
  lte: Prisma.sql`<=`,
};

function filterField(columns: BoardColumn[], fieldId: string, actor: BoardActor) {
  const column = columns.find((field) => field.id === fieldId);
  if (
    !column ||
    (!actor.admin && column.isConfidential) ||
    ['lookup', 'files'].includes(column.type) ||
    /^(contact|product)_/.test(column.type)
  )
    throw AppError.badRequest('Campo no disponible para filtros.');
  return column;
}

function filterPredicate(column: BoardColumn, filter: ItemFilter, json: Prisma.Sql): Prisma.Sql {
  const empty = Prisma.sql`(${json} IS NULL OR ${json} = 'null'::jsonb OR ${json} = '[]'::jsonb OR (${json} #>> '{}') !~ '[^[:space:]]')`;
  if (filter.operator === 'isEmpty')
    return filter.value === false ? Prisma.sql`NOT ${empty}` : empty;

  const cell = Prisma.sql`(${json} #>> '{}')`;
  const cast = sortCast(column);
  const typed = Prisma.sql`${cell}::${cast}`;
  const comparable = (value: Cell) => Prisma.sql`${String(compareValue(column, value))}::${cast}`;
  const numericOrDate = column.type === 'number' || column.type === 'date';
  const multi = column.type.endsWith('_multi');
  let condition: Prisma.Sql;
  switch (filter.operator) {
    case 'contains':
      if (column.type !== 'string') throw AppError.badRequest('contains requiere texto.');
      condition = Prisma.sql`strpos(lower(${cell}), lower(${comparable(filter.value)})) > 0`;
      break;
    case 'between':
      if (!numericOrDate) throw AppError.badRequest('between requiere números o fechas.');
      condition = Prisma.sql`${typed} BETWEEN ${comparable(filter.value[0])} AND ${comparable(filter.value[1])}`;
      break;
    case 'in':
      if (multi) {
        const single = {
          ...column,
          type: column.type === 'enum_multi' ? ('enum' as const) : ('relation_single' as const),
        };
        const values = filter.value.map((value) => compareValue(single, value));
        condition = Prisma.sql`${json} ?| ${values}::text[]`;
      } else {
        condition = Prisma.sql`${typed} IN (${Prisma.join(filter.value.map(comparable))})`;
      }
      break;
    case 'eq':
    case 'neq':
      condition = multi
        ? Prisma.sql`${json} ${operators[filter.operator]} ${JSON.stringify(compareValue(column, filter.value))}::jsonb`
        : Prisma.sql`${typed} ${operators[filter.operator]} ${comparable(filter.value)}`;
      break;
    default:
      if (!numericOrDate) throw AppError.badRequest('El operador requiere números o fechas.');
      condition = Prisma.sql`${typed} ${operators[filter.operator]} ${comparable(filter.value)}`;
  }
  // CASE evita conversiones sobre texto en blanco y permite incluir vacíos explícitamente.
  return Prisma.sql`CASE WHEN ${empty} THEN ${filter.includeEmpty === true} ELSE ${condition} END`;
}

const rawCell = (column: BoardColumn) => Prisma.sql`(board_items."values" -> ${column.key}::text)`;
export function validateFilter(
  columns: BoardColumn[],
  filter: ItemFilter,
  actor: BoardActor,
): void {
  const column = filterField(columns, filter.column_id, actor);
  filterPredicate(column, filter, rawCell(column));
}
async function visibleCell(tx: Tx, board: Board, column: BoardColumn, actor: BoardActor) {
  const cell = rawCell(column);
  if (!column.type.startsWith('relation_')) return cell;
  const { toBoardId } = parse(relationConfig, column.config);
  const target = await tx.board.findFirst({
    where: { tenantId: board.tenantId, id: toBoardId, deletedAt: null },
  });
  if (!target || !boardVisible(target, actor)) return Prisma.sql`NULL::jsonb`;
  if (!target.rowLevelSecurityEnabled || actor.admin) return cell;
  const related = Prisma.sql`related.tenant_id=${board.tenantId}::uuid AND related.board_id=${toBoardId}::uuid AND related.deleted_at IS NULL AND ${rowScope(target, actor, true)}`;
  if (column.type === 'relation_single')
    return Prisma.sql`(SELECT ${cell} FROM board_items related WHERE ${related} AND related.id=(${cell} #>> '{}')::uuid)`;
  return Prisma.sql`(SELECT jsonb_agg(ref.id ORDER BY ref.ord)
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(${cell})='array' THEN ${cell} ELSE '[]'::jsonb END)
      WITH ORDINALITY ref(id, ord)
    JOIN board_items related ON related.id=ref.id::uuid AND ${related})`;
}

export function orderBy(columns: BoardColumn[], sort: Sort, actor: BoardActor): Prisma.Sql {
  const fields = sort.map(({ fieldId, direction }) => {
    const dir = direction === 'desc' ? Prisma.sql`DESC` : Prisma.sql`ASC`;
    if (fieldId === 'created_at') return Prisma.sql`created_at ${dir}`;
    if (fieldId === 'updated_at') return Prisma.sql`updated_at ${dir}`;
    const column = columns.find((field) => field.id === fieldId);
    if (
      !column ||
      (!actor.admin && column.isConfidential) ||
      !['number', 'date', 'enum', 'boolean', 'string'].includes(column.type)
    )
      throw AppError.badRequest('Campo no disponible para ordenar.');
    const text = Prisma.sql`("values" ->> ${column.key}::text)`;
    return Prisma.sql`(CASE WHEN ${text} ~ '[^[:space:]]' THEN ${text}::${sortCast(column)} END) ${dir} NULLS LAST`;
  });
  return fields.length
    ? Prisma.join([...fields, Prisma.sql`id ASC`])
    : Prisma.sql`position ASC, id ASC`;
}

export async function queryRecords(
  tx: Tx,
  board: Board,
  cols: BoardColumn[],
  actor: BoardActor,
  search: ItemSearch,
  sort: Sort,
  offset?: number,
  limit?: number,
): Promise<{ rows: BoardItem[]; total: number }> {
  const expressions = new Map<string, Prisma.Sql>();
  const predicates = [rowScope(board, actor)];
  for (const filter of search.filters ?? []) {
    const column = filterField(cols, filter.column_id, actor);
    let expression = expressions.get(column.id);
    if (!expression) {
      expression = await visibleCell(tx, board, column, actor);
      expressions.set(column.id, expression);
    }
    predicates.push(filterPredicate(column, filter, expression));
  }
  if (search.recordIds) predicates.push(Prisma.sql`id=ANY(${search.recordIds}::uuid[])`);
  if (search.q) {
    const query = search.q;
    const keys = cols
      .filter((c) => c.type === 'string' && (actor.admin || !c.isConfidential))
      .map((c) => c.key);
    const prefix = Prisma.sql`(SELECT to_tsquery('simple', string_agg(quote_literal(token) || ':*', ' & '))
      FROM unnest(tsvector_to_array(to_tsvector('simple', ${query}))) AS token)`;
    const visible = Prisma.sql`(SELECT concat_ws(' ', title, string_agg(cell.value, ' ' ORDER BY cell.key))
      FROM jsonb_each_text("values") cell WHERE cell.key=ANY(${keys}::text[]))`;
    const literal = '%' + query.replace(/[\\%_]/g, '\\$&') + '%';
    await tx.$queryRaw`SELECT set_config('pg_trgm.word_similarity_threshold', '0.45', true)`;
    const candidate = Prisma.sql`(to_tsvector('simple', search_text) @@ ${prefix}
      OR search_text %> ${query} OR search_text ILIKE ${literal})`;
    const matches = Prisma.sql`(to_tsvector('simple', ${visible}) @@ ${prefix}
      OR ${visible} %> ${query} OR ${visible} ILIKE ${literal})`;
    predicates.push(Prisma.sql`${candidate} AND ${matches}`);
  }
  const where = Prisma.sql`FROM board_items WHERE tenant_id=${board.tenantId}::uuid
    AND board_id=${board.id}::uuid AND deleted_at IS NULL AND ${Prisma.join(predicates, ' AND ')}`;
  const total =
    offset === undefined
      ? undefined
      : Number((await tx.$queryRaw<{ count: bigint }[]>`SELECT count(*) ${where}`)[0].count);
  const ids = await tx.$queryRaw<{ id: string }[]>`SELECT id ${where}
    ORDER BY ${orderBy(cols, sort, actor)}
    ${limit === undefined ? Prisma.empty : Prisma.sql`LIMIT ${limit} OFFSET ${offset}`}`;
  const rows = await tx.boardItem.findMany({
    where: {
      tenantId: board.tenantId,
      boardId: board.id,
      deletedAt: null,
      id: { in: ids.map((r) => r.id) },
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return { total: total ?? rows.length, rows: ids.flatMap(({ id }) => byId.get(id) ?? []) };
}
