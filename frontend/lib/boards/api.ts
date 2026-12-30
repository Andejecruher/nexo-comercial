import { apiClient } from '@/lib/shared/api-client';

export type Cell = string | number | boolean;
export type ColumnType = 'text' | 'number' | 'date' | 'boolean' | 'status' | 'relation';
export interface Board {
  id: string;
  name: string;
  description?: string | null;
  icon?: string | null;
}
export interface Column {
  id: string;
  name: string;
  type: ColumnType;
  isRequired: boolean;
  position: number;
  config: {
    options?: { label: string; color?: string }[];
    target_entity?: 'products' | 'contacts';
  };
}
export interface Item {
  id: string;
  title: string;
  values: Record<string, Cell>;
  relations?: Record<string, { id: string; name: string; price?: string; email?: string | null }>;
}
export type Operator = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains';
export interface Filter {
  column_id: string;
  operator: Operator;
  value: Cell;
}
export interface Entity {
  id: string;
  name: string;
  price?: string;
  email?: string | null;
}
type Envelope<T> = { success: boolean; data: T };
const base = '/commerce';
async function unwrap<T>(
  promise: Promise<{ ok: true; data: Envelope<T> } | { ok: false; message: string }>,
): Promise<T> {
  const result = await promise;
  if (!result.ok) throw new Error(result.message);
  if (!result.data.success) throw new Error('No se pudo completar la operación.');
  return result.data.data;
}
export const boardsApi = {
  list: (offset = 0) =>
    unwrap(apiClient.get<Envelope<Board[]>>(`${base}/boards?limit=51&offset=${offset}`)),
  create: (name: string, description: string, icon?: string) =>
    unwrap(
      apiClient.post<Envelope<Board>>(`${base}/boards`, {
        name,
        description,
        ...(icon ? { icon } : {}),
      }),
    ),
  updateColumn: (
    id: string,
    columnId: string,
    data: Partial<Pick<Column, 'name' | 'type' | 'config' | 'isRequired' | 'position'>>,
  ) => unwrap(apiClient.patch<Envelope<Column>>(`${base}/boards/${id}/columns/${columnId}`, data)),
  reorderColumns: (id: string, columnIds: string[]) =>
    unwrap(
      apiClient.patch<Envelope<Column[]>>(`${base}/boards/${id}/columns/reorder`, { columnIds }),
    ),
  schema: (id: string) =>
    unwrap(apiClient.get<Envelope<{ board: Board; columns: Column[] }>>(`${base}/boards/${id}`)),
  column: (
    id: string,
    data: { name: string; type: ColumnType; config: Column['config']; isRequired: boolean },
  ) => unwrap(apiClient.post<Envelope<Column>>(`${base}/boards/${id}/columns`, data)),
  search: (id: string, q: string, filters: Filter[], offset: number) =>
    unwrap(
      apiClient.post<Envelope<{ items: Item[]; total: number }>>(
        `${base}/boards/${id}/items/search`,
        { q, filters, offset, limit: 50, expand_relations: true },
      ),
    ),
  createItem: (id: string, title: string, values: Record<string, Cell>) =>
    unwrap(apiClient.post<Envelope<Item>>(`${base}/boards/${id}/items`, { title, values })),
  updateItem: (
    id: string,
    itemId: string,
    data: { title?: string; values?: Record<string, Cell | null> },
  ) => unwrap(apiClient.patch<Envelope<Item>>(`${base}/boards/${id}/items/${itemId}`, data)),
  deleteItem: (id: string, itemId: string) =>
    unwrap(apiClient.delete<Envelope<Item>>(`${base}/boards/${id}/items/${itemId}`)),
  entities: (entity: 'products' | 'contacts', q: string) =>
    unwrap(
      apiClient.get<Envelope<Entity[]>>(`${base}/${entity}?q=${encodeURIComponent(q)}&limit=50`),
    ),
};
export const typeLabels: Record<ColumnType, string> = {
  text: 'Texto',
  number: 'Número',
  date: 'Fecha',
  boolean: 'Casilla',
  status: 'Estado',
  relation: 'Relación',
};
export function operators(type: ColumnType): Operator[] {
  return type === 'text'
    ? ['eq', 'neq', 'contains']
    : type === 'number' || type === 'date'
      ? ['eq', 'neq', 'gt', 'gte', 'lt', 'lte']
      : ['eq', 'neq'];
}
export function requiredMissing(columns: Column[], values: Record<string, Cell>): string[] {
  return columns
    .filter((c) => c.isRequired && (values[c.id] === undefined || values[c.id] === ''))
    .map((c) => c.name);
}
