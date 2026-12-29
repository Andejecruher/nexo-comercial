'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  boardsApi,
  operators,
  requiredMissing,
  typeLabels,
  type Board,
  type Cell,
  type Column,
  type ColumnType,
  type Entity,
  type Filter,
  type Item,
  type Operator,
} from '@/lib/boards/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Command,
  CommandInput,
  CommandList,
  CommandItem,
  CommandEmpty,
} from '@/components/ui/command';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

const selectClass =
  'h-9 min-w-32 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50';
const opLabels: Record<string, string> = {
  eq: 'Es igual a',
  neq: 'Es distinto de',
  contains: 'Contiene',
  gt: 'Mayor que',
  gte: 'Mayor o igual que',
  lt: 'Menor que',
  lte: 'Menor o igual que',
};
type DraftFilter = { columnId: string; operator: Operator; value: Cell | undefined };

function RelationField({
  column,
  value,
  name,
  onChange,
}: {
  column: Column;
  value: Cell | undefined;
  name?: string;
  onChange: (value: Cell | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Entity[]>([]);
  const [selected, setSelected] = useState<Entity>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const entity = column.config.target_entity;
  useEffect(() => {
    if (!open || !entity) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      void boardsApi
        .entities(entity, q)
        .then((found) => {
          if (active) {
            setResults(found);
            setError('');
          }
        })
        .catch((e) => {
          if (active) setError(e instanceof Error ? e.message : 'No se pudo buscar.');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [entity, open, q]);
  return (
    <div className="min-w-52 space-y-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={`Seleccionar ${column.name}`}
            className="w-full justify-between"
          >
            {value
              ? name || (selected?.id === value ? selected.name : 'Relación seleccionada')
              : 'Seleccionar relación'}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-72 p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput
              aria-label={`Buscar ${column.name}`}
              placeholder="Buscar por nombre"
              value={q}
              onValueChange={setQ}
            />
            <CommandList>
              {loading ? (
                <p role="status" className="p-3 text-sm">
                  Buscando…
                </p>
              ) : error ? (
                <p role="alert" className="p-3 text-sm text-destructive">
                  {error}
                </p>
              ) : (
                <CommandEmpty>No hay resultados.</CommandEmpty>
              )}
              {results.map((result) => (
                <CommandItem
                  key={result.id}
                  value={result.id}
                  onSelect={() => {
                    setSelected(result);
                    onChange(result.id);
                    setOpen(false);
                  }}
                >
                  {result.name}
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value !== undefined && !column.isRequired && (
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange(undefined)}>
          Limpiar
        </Button>
      )}
    </div>
  );
}
function CellField({
  column,
  value,
  name,
  onChange,
}: {
  column: Column;
  value: Cell | undefined;
  name?: string;
  onChange: (value: Cell | undefined) => void;
}) {
  if (column.type === 'relation')
    return <RelationField column={column} value={value} name={name} onChange={onChange} />;
  if (column.type === 'boolean')
    return (
      <div className="flex items-center gap-2">
        <Checkbox
          aria-label={column.name}
          checked={value === undefined ? 'indeterminate' : value === true}
          onCheckedChange={(checked) => onChange(checked === true)}
        />
        <span className="text-sm">{value === undefined ? 'Sin valor' : value ? 'Sí' : 'No'}</span>
        {value !== undefined && !column.isRequired && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(undefined)}>
            Limpiar
          </Button>
        )}
      </div>
    );
  if (column.type === 'status')
    return (
      <div className="space-y-1">
        {value !== undefined && (
          <Badge variant="outline" className="border-primary/20 bg-primary/10 text-primary">
            {column.config.options?.find((o) => o.label === value)?.color && (
              <span
                aria-hidden="true"
                className="mr-1 size-3 rounded-full border border-border"
                style={{
                  backgroundColor: column.config.options.find((o) => o.label === value)?.color,
                }}
              />
            )}{' '}
            {String(value)}
          </Badge>
        )}
        <select
          aria-label={column.name}
          className={selectClass}
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value || undefined)}
        >
          <option value="">Sin valor</option>
          {column.config.options?.map((o) => (
            <option key={o.label} value={o.label}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
    );
  return (
    <Input
      aria-label={column.name}
      className="min-w-36"
      type={column.type === 'number' ? 'number' : column.type === 'date' ? 'date' : 'text'}
      step={column.type === 'number' ? 'any' : undefined}
      value={value === undefined ? '' : String(value)}
      onChange={(e) =>
        onChange(
          e.target.value === ''
            ? undefined
            : column.type === 'number'
              ? Number(e.target.value)
              : e.target.value,
        )
      }
    />
  );
}
function EditableCell({
  column,
  item,
  save,
}: {
  column: Column;
  item: Item;
  save: (value: Cell | undefined) => Promise<void>;
}) {
  const [value, setValue] = useState<Cell | undefined>(item.values[column.id]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setValue(item.values[column.id]);
  }, [item.values, column.id]);
  const changed = value !== item.values[column.id];
  return (
    <div className="space-y-1">
      <CellField
        column={column}
        value={value}
        name={item.relations?.[column.id]?.name}
        onChange={setValue}
      />
      {changed && (
        <div className="flex gap-1">
          <Button
            size="sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await save(value);
              } finally {
                setBusy(false);
              }
            }}
          >
            Guardar
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setValue(item.values[column.id])}>
            Cancelar
          </Button>
        </div>
      )}
    </div>
  );
}
export function BoardDetail({ boardId }: { boardId: string }) {
  const [board, setBoard] = useState<Board>();
  const [columns, setColumns] = useState<Column[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [draftFilters, setDraftFilters] = useState<DraftFilter[]>([]);
  const [filters, setFilters] = useState<Filter[]>([]);
  const [offset, setOffset] = useState(0);
  const [columnOpen, setColumnOpen] = useState(false);
  const [columnName, setColumnName] = useState('');
  const [columnType, setColumnType] = useState<ColumnType>('text');
  const [required, setRequired] = useState(false);
  const [options, setOptions] = useState('');
  const [optionColors, setOptionColors] = useState<Record<string, string>>({});
  const [target, setTarget] = useState<'products' | 'contacts'>('products');
  const [rowOpen, setRowOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [values, setValues] = useState<Record<string, Cell>>({});
  const [deleting, setDeleting] = useState<Item>();
  const [busy, setBusy] = useState(false);
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const current = ++requestId.current;
    setLoading(true);
    try {
      const [schema, result] = await Promise.all([
        boardsApi.schema(boardId),
        boardsApi.search(boardId, appliedQ, filters, offset),
      ]);
      if (current !== requestId.current) return;
      setBoard(schema.board);
      setColumns(schema.columns);
      setItems(result.items);
      setTotal(result.total);
      setError('');
    } catch (e) {
      if (current === requestId.current)
        setError(e instanceof Error ? e.message : 'No se pudo cargar el tablero.');
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, [boardId, appliedQ, filters, offset]);
  useEffect(() => {
    const pending = requestId;
    void load();
    return () => {
      pending.current++;
    };
  }, [load]);
  async function action(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      setError('');
      await load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar la operación.');
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function createColumn(e: React.FormEvent) {
    e.preventDefault();
    const labels = options
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean);
    if (
      !columnName.trim() ||
      (columnType === 'status' && (!labels.length || new Set(labels).size !== labels.length))
    ) {
      setError('Ingresa un nombre y opciones de estado distintas.');
      return;
    }
    const config =
      columnType === 'status'
        ? {
            options: labels.map((label) => ({
              label,
              ...(optionColors[label] ? { color: optionColors[label] } : {}),
            })),
          }
        : columnType === 'relation'
          ? { target_entity: target }
          : {};
    if (
      await action(() =>
        boardsApi.column(boardId, {
          name: columnName.trim(),
          type: columnType,
          config,
          isRequired: required,
        }),
      )
    ) {
      setColumnOpen(false);
      setColumnName('');
      setOptions('');
      setOptionColors({});
      setRequired(false);
    }
  }
  async function createRow(e: React.FormEvent) {
    e.preventDefault();
    const missing = requiredMissing(columns, values);
    if (!title.trim() || missing.length) {
      setError(`Completa ${[...(!title.trim() ? ['el título'] : []), ...missing].join(', ')}.`);
      return;
    }
    if (await action(() => boardsApi.createItem(boardId, title.trim(), values))) {
      setRowOpen(false);
      setTitle('');
      setValues({});
    }
  }
  function applyFilters() {
    if (draftFilters.some((f) => !f.columnId || f.value === undefined || f.value === '')) {
      setError('Completa cada filtro antes de aplicarlo.');
      return;
    }
    setError('');
    setOffset(0);
    setAppliedQ(q.trim());
    setFilters(
      draftFilters.map((f) => ({
        column_id: f.columnId,
        operator: f.operator,
        value: f.value as Cell,
      })),
    );
  }
  return (
    <div className="h-full space-y-6 overflow-y-auto p-4 md:p-6">
      <Link href="/boards" className="text-sm text-primary underline">
        Volver a tableros
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold">{board?.name ?? 'Tablero'}</h2>
          {board?.description && <p className="text-muted-foreground">{board.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => {
              setError('');
              setColumnOpen(true);
            }}
          >
            + Columna
          </Button>
          <Button
            onClick={() => {
              setError('');
              setRowOpen(true);
            }}
          >
            Agregar fila
          </Button>
        </div>
      </div>
      {error && (
        <div role="alert" className="text-destructive">
          {error}{' '}
          <Button variant="link" onClick={() => void load()}>
            Reintentar
          </Button>
        </div>
      )}
      <section aria-label="Buscar y filtrar" className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-52 flex-1 space-y-1">
            <Label htmlFor="board-search">Buscar en el tablero</Label>
            <Input
              id="board-search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') applyFilters();
              }}
              placeholder="Buscar registros"
            />
          </div>
          <Button
            variant="outline"
            onClick={() =>
              setDraftFilters([
                ...draftFilters,
                { columnId: columns[0]?.id ?? '', operator: 'eq', value: undefined },
              ])
            }
            disabled={!columns.length || draftFilters.length >= 30}
          >
            Agregar filtro
          </Button>
          <Button onClick={applyFilters}>Aplicar</Button>
        </div>
        {draftFilters.map((filter, index) => {
          const column = columns.find((c) => c.id === filter.columnId);
          const change = (patch: Partial<DraftFilter>) =>
            setDraftFilters(draftFilters.map((f, i) => (i === index ? { ...f, ...patch } : f)));
          return (
            <div key={index} className="flex flex-wrap items-end gap-2">
              <div className="space-y-1">
                <Label htmlFor={`filter-column-${index}`}>Columna</Label>
                <select
                  id={`filter-column-${index}`}
                  className={selectClass}
                  value={filter.columnId}
                  onChange={(e) =>
                    change({ columnId: e.target.value, operator: 'eq', value: undefined })
                  }
                >
                  {columns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`filter-operator-${index}`}>Operador</Label>
                <select
                  id={`filter-operator-${index}`}
                  className={selectClass}
                  value={filter.operator}
                  onChange={(e) => change({ operator: e.target.value as Operator })}
                >
                  {column &&
                    operators(column.type).map((op) => (
                      <option key={op} value={op}>
                        {opLabels[op]}
                      </option>
                    ))}
                </select>
              </div>
              {column && (
                <div className="space-y-1">
                  <span className="block text-sm font-medium">Valor</span>
                  <CellField
                    column={column}
                    value={filter.value}
                    onChange={(value) => change({ value })}
                  />
                </div>
              )}
              <Button
                variant="ghost"
                aria-label={`Quitar filtro ${index + 1}`}
                onClick={() => setDraftFilters(draftFilters.filter((_, i) => i !== index))}
              >
                Quitar filtro
              </Button>
            </div>
          );
        })}
      </section>
      {loading ? (
        <div role="status" aria-label="Cargando registros" className="space-y-3">
          <Skeleton className="h-12 bg-muted" />
          <Skeleton className="h-12 bg-muted" />
        </div>
      ) : items.length ? (
        <>
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-card shadow-sm">
            <Table>
              <TableHeader className="bg-slate-50">
                <TableRow>
                  <TableHead>Título</TableHead>
                  {columns.map((c) => (
                    <TableHead key={c.id}>
                      {c.name}
                      {c.isRequired ? ' *' : ''}
                    </TableHead>
                  ))}
                  <TableHead>Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>
                      <TitleField
                        item={item}
                        save={(title) =>
                          action(() => boardsApi.updateItem(boardId, item.id, { title }))
                        }
                      />
                    </TableCell>
                    {columns.map((c) => (
                      <TableCell key={c.id}>
                        <EditableCell
                          column={c}
                          item={item}
                          save={async (value) => {
                            await action(() =>
                              boardsApi.updateItem(boardId, item.id, {
                                values: { [c.id]: value ?? null },
                              }),
                            );
                          }}
                        />
                      </TableCell>
                    ))}
                    <TableCell>
                      <Button variant="ghost" onClick={() => setDeleting(item)}>
                        Eliminar fila
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              {offset + 1}–{offset + items.length} de {total} registros
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - 50))}
              >
                Anterior
              </Button>
              <Button
                variant="outline"
                disabled={offset + items.length >= total}
                onClick={() => setOffset(offset + 50)}
              >
                Siguiente
              </Button>
            </div>
          </div>
        </>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No hay registros</EmptyTitle>
            <EmptyDescription>Agrega una fila o cambia los filtros de búsqueda.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <Dialog open={columnOpen} onOpenChange={setColumnOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Agregar columna</DialogTitle>
            <DialogDescription>
              Define el tipo de información que guardará la columna.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={createColumn} className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="column-name">Nombre</Label>
              <Input
                id="column-name"
                value={columnName}
                onChange={(e) => setColumnName(e.target.value)}
                required
                maxLength={250}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="column-type">Tipo</Label>
              <select
                id="column-type"
                className={`${selectClass} w-full`}
                value={columnType}
                onChange={(e) => setColumnType(e.target.value as ColumnType)}
              >
                {Object.entries(typeLabels).map(([type, label]) => (
                  <option key={type} value={type}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            {columnType === 'status' && (
              <div className="space-y-1">
                <Label htmlFor="status-options">Opciones, una por línea</Label>
                <textarea
                  id="status-options"
                  className="min-h-24 w-full rounded-md border border-input bg-background p-2"
                  value={options}
                  onChange={(e) => setOptions(e.target.value)}
                />
                {options
                  .split('\n')
                  .map((label) => label.trim())
                  .filter((label, index, all) => label && all.indexOf(label) === index)
                  .map((label) => (
                    <div key={label} className="flex items-center gap-2">
                      <Label htmlFor={`color-${label}`}>Color de {label}</Label>
                      <input
                        id={`color-${label}`}
                        type="color"
                        value={optionColors[label] ?? '#711b2c'}
                        onChange={(e) =>
                          setOptionColors((previous) => ({ ...previous, [label]: e.target.value }))
                        }
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setOptionColors((previous) => {
                            const next = { ...previous };
                            delete next[label];
                            return next;
                          })
                        }
                      >
                        Usar color predeterminado
                      </Button>
                    </div>
                  ))}
              </div>
            )}
            {columnType === 'relation' && (
              <div className="space-y-1">
                <Label htmlFor="relation-target">Relacionar con</Label>
                <select
                  id="relation-target"
                  className={selectClass}
                  value={target}
                  onChange={(e) => setTarget(e.target.value as 'products' | 'contacts')}
                >
                  <option value="products">Productos</option>
                  <option value="contacts">Contactos</option>
                </select>
              </div>
            )}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={required}
                onChange={(e) => setRequired(e.target.checked)}
              />{' '}
              Obligatoria
            </label>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button disabled={busy}>Crear columna</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={rowOpen} onOpenChange={setRowOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Agregar fila</DialogTitle>
            <DialogDescription>Completa el título y las columnas obligatorias.</DialogDescription>
          </DialogHeader>
          <form onSubmit={createRow} className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="item-title">Título *</Label>
              <Input
                id="item-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                maxLength={250}
              />
            </div>
            {columns.map((c) => (
              <div key={c.id} className="space-y-1">
                <span className="block text-sm font-medium">
                  {c.name}
                  {c.isRequired ? ' *' : ''}
                </span>
                <CellField
                  column={c}
                  value={values[c.id]}
                  onChange={(value) =>
                    setValues((previous) => {
                      const next = { ...previous };
                      if (value === undefined) delete next[c.id];
                      else next[c.id] = value;
                      return next;
                    })
                  }
                />
              </div>
            ))}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button disabled={busy}>Agregar fila</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(undefined);
        }}
        title="Eliminar fila"
        description={`Se eliminará la fila «${deleting?.title ?? ''}».`}
        confirmText="Eliminar fila"
        variant="destructive"
        confirming={busy}
        onConfirm={async () => {
          if (deleting && (await action(() => boardsApi.deleteItem(boardId, deleting.id))))
            setDeleting(undefined);
        }}
      />
    </div>
  );
}
function TitleField({ item, save }: { item: Item; save: (title: string) => Promise<boolean> }) {
  const [value, setValue] = useState(item.title);
  useEffect(() => setValue(item.title), [item.title]);
  return (
    <div className="space-y-1">
      <Input
        aria-label={`Título de ${item.title}`}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        maxLength={250}
      />
      {value !== item.title && (
        <div className="flex gap-1">
          <Button size="sm" disabled={!value.trim()} onClick={() => void save(value.trim())}>
            Guardar
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setValue(item.title)}>
            Cancelar
          </Button>
        </div>
      )}
    </div>
  );
}
