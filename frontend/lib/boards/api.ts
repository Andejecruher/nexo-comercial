import { apiClient, type ApiResponse } from '@/lib/shared/api-client';

export type Cell = string | number | boolean | string[] | null;
export type ReadCell = Cell | number[] | boolean[];
export type ColumnType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'date'
  | 'enum'
  | 'enum_multi'
  | 'relation_single'
  | 'relation_multi'
  | 'contact_single'
  | 'contact_multi'
  | 'product_single'
  | 'product_multi'
  | 'lookup'
  | 'files';
export interface Board {
  id: string;
  name: string;
  description?: string | null;
  icon?: string | null;
  visibility?: 'public' | 'private' | 'shared';
  sharedUserIds?: string[];
  sharedRoles?: string[];
  rowLevelSecurityEnabled?: boolean;
  defaultSort?: Sort[];
  schemaRevision: number;
}
export interface Column {
  id: string;
  key: string;
  name: string;
  type: ColumnType;
  isRequired: boolean;
  isConfidential: boolean;
  position: number;
  config: {
    options?: { id: string; label: string; color?: string; order?: number }[];
    toBoardId?: string;
    displayFieldId?: string;
    maxSizeBytes?: number;
    maxFiles?: number;
    accept?: string[];
    format?: string;
    decimals?: number;
    thousandsSeparator?: boolean;
    [key: string]: unknown;
  };
}
export interface Item {
  id: string;
  title: string;
  values: Record<string, ReadCell>;
  revision: number;
  redactedFields?: string[];
}
export type Operator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'in'
  | 'between'
  | 'isEmpty';
export interface Filter {
  column_id: string;
  operator: Operator;
  value?: Cell | Cell[];
  includeEmpty?: boolean;
}
export interface Sort {
  fieldId: string;
  direction: 'asc' | 'desc';
}
export interface BoardView {
  id: string;
  name: string;
  description?: string | null;
  icon?: string | null;
  filters: Filter[];
  sort: Sort[];
  visibleProperties: string[];
  isDefault: boolean;
  revision: number;
}
export interface Entity {
  id: string;
  name: string;
  price?: string;
  email?: string | null;
}
export type Included = Record<string, { id: string; label: string }[]>;
export interface SearchQuery {
  q?: string;
  filters?: Filter[];
  sort?: Sort[];
  viewId?: string;
  recordIds?: string[];
  page?: number;
  pageSize?: 5 | 10 | 20 | 50 | 100;
  offset?: number;
  limit?: 5 | 10 | 20 | 50 | 100;
}
export interface SearchResult {
  items: Item[];
  total: number;
  pagination: {
    page: number;
    pageSize: number;
    previousPage?: number | null;
    nextPage?: number | null;
    previousOffset?: number | null;
    nextOffset?: number | null;
  };
  included: Included;
}
export interface BoardFile {
  id: string;
  name: string;
  mime: string;
  size: number;
}
export interface HistoryEntry {
  id: string;
  actorUserId?: string | null;
  actorName?: string;
  actorEmail?: string;
  createdAt: string;
  changes: { fieldKey: string; previousValue: Cell; newValue: Cell }[];
}
type Envelope<T> = { success: boolean; data: T };
export class BoardApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'BoardApiError';
  }
}
async function unwrap<T>(promise: Promise<ApiResponse<Envelope<T>>>): Promise<T> {
  const result = await promise;
  if (!result.ok) throw new BoardApiError(result.status, result.message);
  if (!result.data.success) throw new BoardApiError(0, 'No se pudo completar la operación.');
  return result.data.data;
}
async function blob(promise: Promise<ApiResponse<Blob>>): Promise<Blob> {
  const result = await promise;
  if (!result.ok) throw new BoardApiError(result.status, result.message);
  return result.data;
}
const base = '/commerce';
const path = (id: string) => `${base}/boards/${id}`;
const filePath = (id: string, itemId: string, columnId: string) =>
  `${path(id)}/items/${itemId}/files/${columnId}`;
export const boardsApi = {
  list: (offset = 0, q = '') =>
    unwrap(
      apiClient.get<Envelope<Board[]>>(
        `${base}/boards?limit=51&offset=${offset}${q ? `&q=${encodeURIComponent(q)}` : ''}`,
      ),
    ),
  create: (name: string, description: string, icon?: string) =>
    unwrap(
      apiClient.post<Envelope<Board>>(`${base}/boards`, {
        name,
        description,
        ...(icon ? { icon } : {}),
      }),
    ),
  update: (id: string, data: Partial<Board>) =>
    unwrap(apiClient.patch<Envelope<Board>>(path(id), data)),
  delete: (id: string) => unwrap(apiClient.delete<Envelope<Board>>(path(id))),
  schema: (id: string, signal?: AbortSignal) =>
    unwrap(apiClient.get<Envelope<{ board: Board; columns: Column[] }>>(path(id), { signal })),
  column: (
    id: string,
    data: {
      name: string;
      type: ColumnType;
      config: Column['config'];
      isRequired: boolean;
      isConfidential?: boolean;
    },
  ) => unwrap(apiClient.post<Envelope<Column>>(`${path(id)}/columns`, data)),
  updateColumn: (
    id: string,
    columnId: string,
    data: Partial<Omit<Column, 'id' | 'key' | 'type'>>,
  ) => unwrap(apiClient.patch<Envelope<Column>>(`${path(id)}/columns/${columnId}`, data)),
  deleteColumn: (id: string, columnId: string) =>
    unwrap(apiClient.delete<Envelope<Column>>(`${path(id)}/columns/${columnId}`)),
  reorderColumns: (id: string, columnIds: string[], expectedRevision: number) =>
    unwrap(
      apiClient.patch<Envelope<Column[]>>(`${path(id)}/columns/reorder`, {
        columnIds,
        expectedRevision,
      }),
    ),
  search: (id: string, query: SearchQuery, signal?: AbortSignal) =>
    unwrap(apiClient.post<Envelope<SearchResult>>(`${path(id)}/items/search`, query, { signal })),
  createItem: (id: string, title: string, values: Record<string, Cell>) =>
    unwrap(apiClient.post<Envelope<Item>>(`${path(id)}/items`, { title, values })),
  updateItem: (
    id: string,
    itemId: string,
    data: { title?: string; values?: Record<string, Cell>; expectedRevision: number },
  ) => unwrap(apiClient.patch<Envelope<Item>>(`${path(id)}/items/${itemId}`, data)),
  deleteItem: (id: string, itemId: string) =>
    unwrap(apiClient.delete<Envelope<{ id: string }>>(`${path(id)}/items/${itemId}`)),
  record: (id: string, itemId: string, signal?: AbortSignal) =>
    unwrap(apiClient.get<Envelope<Item>>(`${path(id)}/items/${itemId}`, { signal })),
  history: (id: string, itemId: string, signal?: AbortSignal) =>
    unwrap(
      apiClient.get<Envelope<HistoryEntry[]>>(`${path(id)}/items/${itemId}/history`, { signal }),
    ),
  views: (id: string, signal?: AbortSignal) =>
    unwrap(apiClient.get<Envelope<BoardView[]>>(`${path(id)}/views`, { signal })),
  createView: (id: string, data: Partial<BoardView> & { name: string }) =>
    unwrap(apiClient.post<Envelope<BoardView>>(`${path(id)}/views`, data)),
  updateView: (
    id: string,
    viewId: string,
    data: Partial<BoardView> & { expectedRevision: number },
  ) => unwrap(apiClient.patch<Envelope<BoardView>>(`${path(id)}/views/${viewId}`, data)),
  deleteView: (id: string, viewId: string, expectedRevision: number) =>
    unwrap(
      apiClient.delete<Envelope<{ id: string }>>(`${path(id)}/views/${viewId}`, {
        body: { expectedRevision },
      }),
    ),
  exportCsv: (
    id: string,
    query: Omit<SearchQuery, 'page' | 'pageSize' | 'offset' | 'limit'> & {
      includeConfidential?: boolean;
    },
  ) => blob(apiClient.postBlob(`${path(id)}/export/csv`, query)),
  entities: (entity: 'products' | 'contacts', q: string, signal?: AbortSignal) =>
    unwrap(
      apiClient.get<Envelope<Entity[]>>(`${base}/${entity}?q=${encodeURIComponent(q)}&limit=50`, {
        signal,
      }),
    ),
  createContact: (name: string) =>
    unwrap(apiClient.post<Envelope<Entity>>(`${base}/contacts`, { name })),
  files: (id: string, itemId: string, columnId: string, signal?: AbortSignal) =>
    unwrap(apiClient.get<Envelope<BoardFile[]>>(filePath(id, itemId, columnId), { signal })),
  uploadFile: (
    id: string,
    itemId: string,
    columnId: string,
    file: File,
    expectedRevision: number,
  ) =>
    unwrap(
      apiClient.post<Envelope<{ file: BoardFile; revision: number }>>(
        `${filePath(id, itemId, columnId)}?name=${encodeURIComponent(file.name)}&expectedRevision=${expectedRevision}`,
        file,
        { headers: { 'Content-Type': file.type || 'application/octet-stream' } },
      ),
    ),
  downloadFile: (id: string, itemId: string, columnId: string, fileId: string) =>
    blob(apiClient.getBlob(`${filePath(id, itemId, columnId)}/${fileId}`)),
  removeFile: (
    id: string,
    itemId: string,
    columnId: string,
    fileId: string,
    expectedRevision: number,
    operation: 'unlink' | 'delete',
  ) =>
    unwrap(
      apiClient.delete<Envelope<{ revision: number }>>(
        `${filePath(id, itemId, columnId)}/${fileId}`,
        { body: { expectedRevision, operation } },
      ),
    ),
};
export const typeLabels: Record<ColumnType, string> = {
  string: 'Texto',
  number: 'Número',
  date: 'Fecha',
  boolean: 'Casilla',
  enum: 'Opción',
  enum_multi: 'Opciones',
  relation_single: 'Relación',
  relation_multi: 'Relaciones',
  contact_single: 'Contacto',
  contact_multi: 'Contactos',
  product_single: 'Producto',
  product_multi: 'Productos',
  lookup: 'Consulta',
  files: 'Archivos',
};
export function operators(type: ColumnType): Operator[] {
  return type === 'string'
    ? ['eq', 'neq', 'contains']
    : type === 'number' || type === 'date'
      ? ['eq', 'neq', 'gt', 'gte', 'lt', 'lte']
      : ['eq', 'neq'];
}
export function supportsColumnSort(type: ColumnType): boolean {
  return ['string', 'number', 'date', 'boolean', 'enum'].includes(type);
}
export function requiredMissing(columns: Column[], values: Record<string, Cell>): string[] {
  return columns
    .filter((c) => {
      const value = values[c.key];
      return (
        c.isRequired &&
        (value == null || value === '' || (Array.isArray(value) && value.length === 0))
      );
    })
    .map((c) => c.name);
}
