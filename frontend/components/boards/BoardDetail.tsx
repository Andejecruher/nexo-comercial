'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { BoardNavigationGuard } from '@/components/boards/BoardNavigationGuard';
import { RecordDialog } from '@/components/boards/RecordDialog';
import { UnifiedField } from '@/components/boards/UnifiedField';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { useOptionalTenant } from '@/hooks/shared/useTenant';
import { useBoardAdmin } from '@/hooks/boards/useBoardAdmin';
import { usePermissions } from '@/hooks/shared/usePermissions';
import {
  boardsApi,
  BoardApiError,
  supportsColumnSort,
  type Board,
  type BoardView,
  type Column,
  type Filter,
  type Included,
  type Item,
  type Sort,
} from '@/lib/boards/api';

const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm';
type ViewState = { filters: Filter[]; sort: Sort[]; visibleProperties: string[] };
const stateOf = (view: BoardView): ViewState => ({
  filters: view.filters ?? [],
  sort: view.sort ?? [],
  visibleProperties: view.visibleProperties ?? [],
});
const initialState: ViewState = { filters: [], sort: [], visibleProperties: [] };

export function BoardDetail({ boardId }: { boardId: string }) {
  const tenantId = useOptionalTenant()?.activeTenant?.tenant.id;
  return (
    <BoardDetailScope key={`${tenantId ?? ''}:${boardId}`} boardId={boardId} tenantId={tenantId} />
  );
}

function BoardDetailScope({ boardId, tenantId }: { boardId: string; tenantId?: string }) {
  const isAdmin = useBoardAdmin();
  const { can } = usePermissions();
  const canEdit = can('tableros.update');
  const [board, setBoard] = useState<Board>();
  const [columns, setColumns] = useState<Column[]>([]);
  const [views, setViews] = useState<BoardView[]>([]);
  const [viewId, setViewId] = useState('');
  const [settings, setSettings] = useState<ViewState>(initialState);
  const [items, setItems] = useState<Item[]>([]);
  const [included, setIncluded] = useState<Included>({});
  const [total, setTotal] = useState(0);
  const [pagination, setPagination] = useState<{
    previousPage?: number | null;
    nextPage?: number | null;
  }>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<5 | 10 | 20 | 50 | 100>(20);
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [activeCell, setActiveCell] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [recordOpen, setRecordOpen] = useState(false);
  const [record, setRecord] = useState<Item>();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [includeConfidential, setIncludeConfidential] = useState(false);
  const [viewDialog, setViewDialog] = useState<'new' | 'edit' | 'duplicate' | 'delete'>();
  const [viewName, setViewName] = useState('');
  const [pending, setPending] = useState<(() => void) | undefined>();
  const [busy, setBusy] = useState(false);
  const dragColumn = useRef<string>('');
  const activeView = views.find((v) => v.id === viewId);
  const dirty = Boolean(
    activeView && JSON.stringify(settings) !== JSON.stringify(stateOf(activeView)),
  );
  const visible = useMemo(
    () =>
      settings.visibleProperties.length
        ? columns.filter((c) => settings.visibleProperties.includes(c.id))
        : columns,
    [columns, settings.visibleProperties],
  );
  const reload = useCallback(() => setRefresh((n) => n + 1), []);

  useEffect(() => {
    setBoard(undefined);
    setItems([]);
    setIncluded({});
    setTotal(0);
    setColumns([]);
    setViews([]);
    setViewId('');
    setSettings(initialState);
    setQuery('');
    setAppliedQuery('');
    setSelected([]);
    setPage(1);
    setError('');
    setConflict(false);
    const controller = new AbortController();
    setLoading(true);
    Promise.all([
      boardsApi.schema(boardId, controller.signal),
      boardsApi.views(boardId, controller.signal),
    ])
      .then(([schema, nextViews]) => {
        if (controller.signal.aborted) return;
        setBoard(schema.board);
        setColumns(schema.columns);
        setViews(nextViews);
        const view = nextViews.find((v) => v.isDefault) ?? nextViews[0];
        if (view) {
          setViewId(view.id);
          setSettings(stateOf(view));
        }
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : 'No se pudo cargar el tablero.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [boardId, tenantId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedQuery(query.trim());
      setPage(1);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (!viewId) return;
    const controller = new AbortController();
    setLoading(true);
    setSelected([]);
    setActiveCell('');
    boardsApi
      .search(
        boardId,
        {
          q: appliedQuery,
          filters: settings.filters,
          sort: settings.sort.length || activeView?.sort.length ? settings.sort : undefined,
          page,
          pageSize,
          viewId,
        },
        controller.signal,
      )
      .then((result) => {
        if (!controller.signal.aborted) {
          setItems(result.items);
          setIncluded(result.included ?? {});
          setTotal(result.total);
          setPagination(result.pagination);
          setError('');
        }
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : 'No se pudieron cargar los registros.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    boardId,
    tenantId,
    viewId,
    appliedQuery,
    settings.filters,
    settings.sort,
    activeView?.sort.length,
    page,
    pageSize,
    refresh,
  ]);
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const navigate = (event: Event) => {
      const navigation = event as CustomEvent<{ href: string; continueNavigation: () => void }>;
      event.preventDefault();
      setPending(() => navigation.detail.continueNavigation);
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('boards:navigation', navigate);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('boards:navigation', navigate);
    };
  }, [dirty]);

  const changeView = (id: string) => {
    const next = views.find((v) => v.id === id);
    if (!next) return;
    setViewId(id);
    setSettings(stateOf(next));
    setQuery('');
    setAppliedQuery('');
    setSelected([]);
    setPage(1);
    setActiveCell('');
  };
  const guarded = (callback: () => void) => {
    if (dirty) setPending(() => callback);
    else callback();
  };
  async function saveView() {
    if (!activeView) return false;
    setBusy(true);
    try {
      const updated = await boardsApi.updateView(boardId, activeView.id, {
        ...settings,
        expectedRevision: activeView.revision,
      });
      setViews((previous) => previous.map((v) => (v.id === updated.id ? updated : v)));
      setConflict(false);
      setError('');
      return true;
    } catch (e) {
      if (e instanceof BoardApiError && e.status === 409) {
        setConflict(true);
        setPending(undefined);
        setViewDialog(undefined);
      } else setError(e instanceof Error ? e.message : 'No se pudo guardar la vista.');
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function reloadViews() {
    try {
      const next = await boardsApi.views(boardId);
      setViews(next);
      const view = next.find((v) => v.id === viewId) ?? next[0];
      if (view) {
        setViewId(view.id);
        setSettings(stateOf(view));
      } else setViewId('');
      setConflict(false);
      setPending(undefined);
      setPage(1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron recargar las vistas.');
    }
  }
  async function mutateView() {
    if (!activeView) return;
    setBusy(true);
    try {
      if (viewDialog === 'delete') {
        await boardsApi.deleteView(boardId, activeView.id, activeView.revision);
        const next = await boardsApi.views(boardId);
        setViews(next);
        const view = next.find((v) => v.isDefault) ?? next[0];
        if (view) {
          setViewId(view.id);
          setSettings(stateOf(view));
        }
      } else if (viewDialog === 'edit') {
        const updated = await boardsApi.updateView(boardId, activeView.id, {
          name: viewName.trim(),
          expectedRevision: activeView.revision,
        });
        setViews((previous) => previous.map((v) => (v.id === updated.id ? updated : v)));
      } else {
        const created = await boardsApi.createView(boardId, {
          name: viewName.trim(),
          ...(viewDialog === 'duplicate' ? settings : initialState),
        });
        setViews((previous) => [...previous, created]);
        setViewId(created.id);
        setSettings(stateOf(created));
      }
      setViewDialog(undefined);
      setError('');
      setPage(1);
    } catch (e) {
      if (e instanceof BoardApiError && e.status === 409) {
        setConflict(true);
        setPending(undefined);
        setViewDialog(undefined);
      } else setError(e instanceof Error ? e.message : 'No se pudo modificar la vista.');
    } finally {
      setBusy(false);
    }
  }
  async function deleteSelected() {
    setBusy(true);
    const results = await Promise.allSettled(
      selected.map((id) => boardsApi.deleteItem(boardId, id)),
    );
    const failed = selected.filter((_, i) => results[i].status === 'rejected');
    setSelected(failed);
    setDeleteOpen(false);
    setBusy(false);
    reload();
    if (failed.length)
      setError(
        `No se pudieron eliminar ${failed.length} registros. Los registros restantes siguen seleccionados.`,
      );
  }
  const updateFilters = (filters: Filter[]) => {
    setSettings((s) => ({ ...s, filters }));
    setPage(1);
  };
  async function reorder(from: string, to: string) {
    if (!isAdmin || !canEdit || visible.length !== columns.length || from === to) return;
    const next = [...columns];
    const index = next.findIndex((c) => c.id === from);
    const target = next.findIndex((c) => c.id === to);
    if (index < 0 || target < 0) return;
    const [column] = next.splice(index, 1);
    next.splice(target, 0, column);
    try {
      await boardsApi.reorderColumns(
        boardId,
        next.map((c) => c.id),
        board?.schemaRevision ?? 0,
      );
      setColumns(next);
      const schema = await boardsApi.schema(boardId);
      setBoard(schema.board);
      setColumns(schema.columns);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron ordenar los campos.');
    }
  }
  return (
    <div className="h-full space-y-5 overflow-y-auto p-4 md:p-6">
      <BoardNavigationGuard />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <Link href="/boards" className="text-sm text-primary underline">
            Volver a tableros
          </Link>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">{board?.name ?? 'Tablero'}</h1>
          {board?.description && (
            <p className="text-sm text-muted-foreground">{board.description}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link href={`/boards/${boardId}/settings`}>Configurar tablero</Link>
          </Button>
          <Button
            onClick={() => {
              setRecord(undefined);
              setRecordOpen(true);
            }}
            disabled={!columns.length || !canEdit}
          >
            Nuevo registro
          </Button>
        </div>
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 p-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {conflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/30 p-3 text-sm"
        >
          <span>La vista cambió en otra sesión</span>
          <Button size="sm" variant="outline" onClick={() => void reloadViews()}>
            Recargar vista
          </Button>
        </div>
      )}
      <section
        aria-label="Controles del tablero"
        className="space-y-3 rounded-xl border bg-card p-4"
      >
        <div className="flex flex-wrap items-center gap-2">
          <label className="min-w-48 flex-1">
            <span className="sr-only">Buscar registros</span>
            <Input
              value={query}
              maxLength={128}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar registros..."
            />
          </label>
          <label>
            <span className="sr-only">Vista activa</span>
            <select
              className={selectClass}
              value={viewId}
              onChange={(e) => guarded(() => changeView(e.target.value))}
            >
              {views.map((view) => (
                <option key={view.id} value={view.id}>
                  {view.name}
                </option>
              ))}
            </select>
          </label>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" disabled={!canEdit}>
                Gestionar vistas
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {(['new', 'edit', 'duplicate', 'delete'] as const).map((action) => (
                <DropdownMenuItem
                  key={action}
                  onSelect={() => {
                    setViewName(
                      action === 'new'
                        ? ''
                        : action === 'duplicate'
                          ? `${activeView?.name ?? ''} copia`
                          : (activeView?.name ?? ''),
                    );
                    setViewDialog(action);
                  }}
                >
                  {
                    {
                      new: 'Nueva vista',
                      edit: 'Editar vista',
                      duplicate: 'Duplicar vista',
                      delete: 'Eliminar vista',
                    }[action]
                  }
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline">Campos visibles</Button>
            </PopoverTrigger>
            <PopoverContent className="w-64 space-y-2" align="end">
              {columns.map((column) => (
                <label key={column.id} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={visible.some((c) => c.id === column.id)}
                    onCheckedChange={(checked) => {
                      const ids = visible.map((c) => c.id);
                      const next = checked
                        ? [...ids, column.id]
                        : ids.filter((id) => id !== column.id);
                      if (!next.length) return;
                      setSettings((s) => ({
                        ...s,
                        visibleProperties: next.length === columns.length ? [] : next,
                      }));
                    }}
                  />
                  {column.name}
                </label>
              ))}
            </PopoverContent>
          </Popover>
          <Button variant="outline" onClick={() => setExportOpen(true)}>
            Exportar a CSV
          </Button>
          {canEdit && selected.length > 0 && (
            <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
              Eliminar seleccionados ({selected.length})
            </Button>
          )}
        </div>
        {dirty && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium text-primary">Hay cambios sin guardar</span>
            <Button size="sm" variant="outline" onClick={() => void saveView()} disabled={busy}>
              Guardar vista
            </Button>
          </div>
        )}
      </section>
      {loading && !board ? (
        <div role="status" aria-label="Cargando tablero" className="space-y-3">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : !columns.length && !loading ? (
        <div className="rounded-xl border bg-card p-8 text-center">
          <h2 className="text-lg font-semibold">Vamos a preparar tu tablero</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Agrega campos para organizar tus registros.
          </p>
          {isAdmin && (
            <Button className="mt-4" asChild>
              <Link href={`/boards/${boardId}/settings`}>Crear mi primer campo</Link>
            </Button>
          )}
        </div>
      ) : (
        <>
          <div className="max-h-[65vh] overflow-auto rounded-xl border bg-card">
            <table className="w-full border-collapse text-sm">
              <thead className="sticky top-0 z-20 bg-muted">
                <tr>
                  <th className="sticky left-0 z-30 bg-muted p-3 text-left">
                    <label className="flex items-center gap-2">
                      <Checkbox
                        aria-label="Seleccionar registros visibles"
                        checked={items.length > 0 && selected.length === items.length}
                        onCheckedChange={(checked) =>
                          setSelected(checked ? items.map((item) => item.id) : [])
                        }
                      />
                      Título
                    </label>
                  </th>
                  {visible.map((column, index) => (
                    <th
                      key={column.id}
                      scope="col"
                      className="min-w-48 p-2 text-left font-medium"
                      draggable={isAdmin && canEdit && visible.length === columns.length}
                      onDragStart={() => {
                        dragColumn.current = column.id;
                      }}
                      onDragOver={(e) => {
                        if (isAdmin && visible.length === columns.length) e.preventDefault();
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        void reorder(dragColumn.current, column.id);
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span>{column.name}</span>
                        <ColumnActions
                          column={column}
                          canQuery={isAdmin || !column.isConfidential}
                          filters={settings.filters}
                          sort={settings.sort}
                          onFilters={updateFilters}
                          onSort={(sort) => {
                            setSettings((s) => ({ ...s, sort }));
                            setPage(1);
                          }}
                          onMove={
                            isAdmin && canEdit && visible.length === columns.length
                              ? (direction) => {
                                  const target = visible[index + direction];
                                  if (target) void reorder(column.id, target.id);
                                }
                              : undefined
                          }
                          onCopy={async () => {
                            if (column.isConfidential && !isAdmin) return;
                            try {
                              await navigator.clipboard.writeText(
                                items
                                  .map((item) => JSON.stringify(item.values[column.key] ?? null))
                                  .join('\n'),
                              );
                            } catch {
                              setError('No se pudo copiar la columna.');
                            }
                          }}
                          onPaste={async () => {
                            if (
                              !canEdit ||
                              column.type === 'lookup' ||
                              column.type === 'files' ||
                              (column.isConfidential && !isAdmin)
                            )
                              return;
                            try {
                              const values = (await navigator.clipboard.readText()).split(/\r?\n/);
                              const parseValue = (raw: string | undefined) => {
                                if (raw === undefined || raw === '') return null;
                                try {
                                  return JSON.parse(raw) as
                                    | string
                                    | number
                                    | boolean
                                    | string[]
                                    | null;
                                } catch {
                                  return raw;
                                }
                              };
                              const outcomes = await Promise.allSettled(
                                items.map((item, i) =>
                                  boardsApi.updateItem(boardId, item.id, {
                                    values: { [column.key]: parseValue(values[i]) },
                                    expectedRevision: item.revision,
                                  }),
                                ),
                              );
                              if (outcomes.some((r) => r.status === 'rejected'))
                                setError('Algunos registros no se pudieron actualizar.');
                              reload();
                            } catch {
                              setError('No se pudo pegar la columna.');
                            }
                          }}
                        />
                      </div>
                    </th>
                  ))}
                  <th className="p-3 text-left">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={visible.length + 2} className="p-4">
                      <div role="status" aria-label="Cargando registros" className="space-y-2">
                        <Skeleton className="h-10" />
                        <Skeleton className="h-10" />
                        <Skeleton className="h-10" />
                      </div>
                    </td>
                  </tr>
                ) : (
                  items.map((item) => (
                    <tr key={item.id} className="border-t">
                      <td className="sticky left-0 z-10 bg-card p-3">
                        <div className="flex min-w-40 items-center gap-2">
                          <Checkbox
                            aria-label={`Seleccionar ${item.title}`}
                            checked={selected.includes(item.id)}
                            onCheckedChange={(checked) =>
                              setSelected((current) =>
                                checked
                                  ? [...current, item.id]
                                  : current.filter((id) => id !== item.id),
                              )
                            }
                          />
                          <button
                            className="text-left font-medium hover:underline"
                            onClick={() => {
                              setRecord(item);
                              setRecordOpen(true);
                            }}
                          >
                            {item.title}
                          </button>
                        </div>
                      </td>
                      {visible.map((column) => (
                        <td key={column.id} className="p-2">
                          <UnifiedField
                            readOnly={!canEdit}
                            column={column}
                            value={item.values[column.key]}
                            included={included}
                            boardId={boardId}
                            itemId={item.id}
                            revision={item.revision}
                            isAdmin={isAdmin}
                            active={canEdit && activeCell === `${item.id}:${column.id}`}
                            onActivate={() => {
                              if (canEdit) setActiveCell(`${item.id}:${column.id}`);
                            }}
                            onChange={async (value) => {
                              const updated = await boardsApi.updateItem(boardId, item.id, {
                                values: { [column.key]: value },
                                expectedRevision: item.revision,
                              });
                              setItems((current) =>
                                current.map((row) => (row.id === updated.id ? updated : row)),
                              );
                              setActiveCell('');
                              reload();
                            }}
                            redacted={item.redactedFields?.includes(column.key)}
                            onRevisionChange={(revision) =>
                              setItems((current) =>
                                current.map((row) =>
                                  row.id === item.id ? { ...row, revision } : row,
                                ),
                              )
                            }
                          />
                        </td>
                      ))}
                      <td className="p-2">
                        <div className="hidden gap-1 md:flex">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Editar ${item.title}`}
                            onClick={() => {
                              setRecord(item);
                              setRecordOpen(true);
                            }}
                          >
                            <Pencil />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={!canEdit}
                            aria-label={`Eliminar ${item.title}`}
                            onClick={() => {
                              setSelected([item.id]);
                              setDeleteOpen(true);
                            }}
                          >
                            <Trash2 />
                          </Button>
                        </div>
                        <div className="md:hidden">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`Acciones de ${item.title}`}
                              >
                                <MoreHorizontal />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent>
                              <DropdownMenuItem
                                onSelect={() => {
                                  setRecord(item);
                                  setRecordOpen(true);
                                }}
                              >
                                Editar registro
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                disabled={!canEdit}
                                onSelect={() => {
                                  setSelected([item.id]);
                                  setDeleteOpen(true);
                                }}
                              >
                                Eliminar registro
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            {!loading && !items.length && (
              <div className="p-10 text-center">
                <h2 className="font-semibold">
                  {appliedQuery || settings.filters.length
                    ? 'No se encontraron registros'
                    : 'Agrega tu primer registro para comenzar.'}
                </h2>
                {Boolean(settings.filters.length) && (
                  <Button variant="link" onClick={() => updateFilters([])}>
                    Limpiar filtros
                  </Button>
                )}
                {Boolean(query) && (
                  <Button
                    variant="link"
                    onClick={() => {
                      setQuery('');
                      setAppliedQuery('');
                      setPage(1);
                    }}
                  >
                    Limpiar búsqueda
                  </Button>
                )}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <span>
              {total ? `${(page - 1) * pageSize + 1}–${(page - 1) * pageSize + items.length}` : '0'}{' '}
              de {total} registros
            </span>
            <div className="flex items-center gap-2">
              <label>
                Filas por página{' '}
                <select
                  className={selectClass}
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value) as 5 | 10 | 20 | 50 | 100);
                    setPage(1);
                  }}
                >
                  {[5, 10, 20, 50, 100].map((size) => (
                    <option key={size}>{size}</option>
                  ))}
                </select>
              </label>
              <Button
                variant="outline"
                disabled={!pagination.previousPage}
                onClick={() => {
                  if (pagination.previousPage) setPage(pagination.previousPage);
                }}
              >
                Anterior
              </Button>
              <Button
                variant="outline"
                disabled={!pagination.nextPage}
                onClick={() => {
                  if (pagination.nextPage) setPage(pagination.nextPage);
                }}
              >
                Siguiente
              </Button>
            </div>
          </div>
        </>
      )}
      <RecordDialog
        key={`${boardId}:${record?.id ?? 'nuevo'}:${recordOpen}`}
        readOnly={!canEdit}
        boardId={boardId}
        columns={columns}
        item={record}
        included={included}
        isAdmin={isAdmin}
        open={recordOpen}
        onOpenChange={setRecordOpen}
        onSaved={reload}
      />
      <Dialog
        open={Boolean(pending)}
        onOpenChange={(open) => {
          if (!open) setPending(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Hay cambios sin guardar</DialogTitle>
            <DialogDescription>
              Guarda los cambios de esta vista o descártalos antes de continuar.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                const next = pending;
                setPending(undefined);
                next?.();
              }}
            >
              Descartar y continuar
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                if (await saveView()) {
                  const next = pending;
                  setPending(undefined);
                  next?.();
                }
              }}
            >
              Guardar y continuar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(viewDialog)}
        onOpenChange={(open) => {
          if (!open) setViewDialog(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {viewDialog === 'new'
                ? 'Nueva vista'
                : viewDialog === 'edit'
                  ? 'Editar vista'
                  : viewDialog === 'duplicate'
                    ? 'Duplicar vista'
                    : 'Eliminar vista'}
            </DialogTitle>
            <DialogDescription>
              {viewDialog === 'delete'
                ? `Se eliminará la vista ${activeView?.name ?? ''}.`
                : 'Asigna un nombre para identificar esta vista.'}
            </DialogDescription>
          </DialogHeader>
          {viewDialog !== 'delete' && (
            <label className="space-y-2 text-sm">
              Nombre de la vista
              <Input
                value={viewName}
                maxLength={250}
                onChange={(e) => setViewName(e.target.value)}
              />
            </label>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setViewDialog(undefined)}>
              Cancelar
            </Button>
            <Button
              variant={viewDialog === 'delete' ? 'destructive' : 'default'}
              disabled={busy || (viewDialog !== 'delete' && !viewName.trim())}
              onClick={() => void mutateView()}
            >
              {viewDialog === 'delete' ? 'Eliminar vista' : 'Guardar vista'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Eliminar registros</DialogTitle>
            <DialogDescription>
              Se eliminarán {selected.length} registros seleccionados de esta página.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>
              Cancelar
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void deleteSelected()}>
              Eliminar registros
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={exportOpen} onOpenChange={setExportOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Exportar a CSV</DialogTitle>
            <DialogDescription>
              La descarga incluirá los registros que coinciden con la búsqueda y los filtros
              actuales.
            </DialogDescription>
          </DialogHeader>
          {isAdmin && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={includeConfidential}
                onCheckedChange={(checked) => setIncludeConfidential(checked === true)}
              />
              Incluir campos confidenciales
            </label>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setExportOpen(false)}>
              Cancelar
            </Button>
            <Button
              onClick={async () => {
                try {
                  const blob = await boardsApi.exportCsv(boardId, {
                    q: appliedQuery,
                    filters: settings.filters,
                    sort:
                      settings.sort.length || activeView?.sort.length ? settings.sort : undefined,
                    viewId,
                    ...(isAdmin && includeConfidential ? { includeConfidential: true } : {}),
                  });
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement('a');
                  link.href = url;
                  link.download = 'tablero.csv';
                  link.click();
                  URL.revokeObjectURL(url);
                  setExportOpen(false);
                } catch (e) {
                  setError(e instanceof Error ? e.message : 'No se pudo exportar el tablero.');
                }
              }}
            >
              Descargar CSV
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ColumnActions({
  column,
  canQuery,
  filters,
  sort,
  onFilters,
  onSort,
  onMove,
  onCopy,
  onPaste,
}: {
  column: Column;
  canQuery: boolean;
  filters: Filter[];
  sort: Sort[];
  onFilters: (filters: Filter[]) => void;
  onSort: (sort: Sort[]) => void;
  onMove?: (direction: -1 | 1) => void;
  onCopy: () => void;
  onPaste: () => void;
}) {
  const [value, setValue] = useState('');
  const canFilter =
    canQuery &&
    !['files', 'lookup'].includes(column.type) &&
    !/^(contact|product)_/.test(column.type);
  const canSort = canQuery && supportsColumnSort(column.type);
  const options =
    column.type === 'boolean'
      ? [
          { id: 'true', label: 'Sí' },
          { id: 'false', label: 'No' },
        ]
      : column.config.options;
  const apply = (filter: Filter) =>
    onFilters([...filters.filter((f) => f.column_id !== column.id), filter]);
  const applyValue = () => {
    const operator =
      column.type === 'string' ? 'contains' : column.type.endsWith('_multi') ? 'in' : 'eq';
    const input =
      operator === 'in'
        ? [value]
        : column.type === 'number'
          ? Number(value)
          : column.type === 'boolean'
            ? value === 'true'
            : value;
    apply({ column_id: column.id, operator, value: input });
  };
  const preset = (kind: 'today' | 'week' | 'month' | 'lastMonth') => {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const end = new Date(start);
    if (kind === 'week') start.setDate(start.getDate() - 6);
    if (kind === 'month') start.setDate(1);
    if (kind === 'lastMonth') {
      start.setDate(1);
      start.setMonth(start.getMonth() - 1);
      end.setDate(0);
    }
    const format = (date: Date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    apply({ column_id: column.id, operator: 'between', value: [format(start), format(end)] });
  };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="icon" variant="ghost" aria-label={`Acciones para ${column.name}`}>
          <MoreHorizontal />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 space-y-3">
        {canFilter && (
          <div className="space-y-2">
            <label className="text-sm">
              Filtrar {column.name}
              {options ? (
                <select
                  className={selectClass}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                >
                  <option value="">Selecciona un valor</option>
                  {options.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  type={column.type === 'number' || column.type === 'date' ? column.type : 'text'}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              )}
            </label>
            <div className="flex flex-wrap gap-1">
              <Button size="sm" onClick={applyValue} disabled={!value.trim()}>
                Aplicar Filtro
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onFilters(filters.filter((f) => f.column_id !== column.id))}
              >
                Limpiar
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => apply({ column_id: column.id, operator: 'isEmpty', value: true })}
              >
                Solo vacíos
              </Button>
            </div>
            {column.type === 'date' && (
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    ['today', 'Hoy'],
                    ['week', 'Últimos 7 días'],
                    ['month', 'Mes actual'],
                    ['lastMonth', 'Mes anterior'],
                  ] as const
                ).map(([key, label]) => (
                  <Button key={key} size="sm" variant="ghost" onClick={() => preset(key)}>
                    {label}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
        {canSort && (
          <div className="border-t pt-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onSort([{ fieldId: column.id, direction: 'asc' }])}
            >
              Orden ascendente
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onSort([{ fieldId: column.id, direction: 'desc' }])}
            >
              Orden descendente
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onSort(sort.filter((s) => s.fieldId !== column.id))}
            >
              Quitar orden
            </Button>
          </div>
        )}
        <div className="border-t pt-2">
          <Button size="sm" variant="ghost" onClick={onCopy}>
            Copiar columna
          </Button>
          <Button size="sm" variant="ghost" onClick={onPaste}>
            Pegar en visibles
          </Button>
          {onMove && (
            <>
              <Button size="sm" variant="ghost" onClick={() => onMove(-1)}>
                Mover a la izquierda
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onMove(1)}>
                Mover a la derecha
              </Button>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
