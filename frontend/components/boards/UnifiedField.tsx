'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  boardsApi,
  type BoardFile,
  type Cell,
  type Column,
  type Included,
  type Item,
  type ReadCell,
} from '@/lib/boards/api';
import { RecordDialog } from './RecordDialog';

export interface UnifiedFieldProps {
  column: Column;
  value: ReadCell | undefined;
  included?: Included;
  boardId: string;
  itemId?: string;
  revision?: number;
  isAdmin: boolean;
  onChange: (value: Cell) => void | Promise<void>;
  onRevisionChange?: (revision: number) => void;
  depth?: number;
  redacted?: boolean;
  active?: boolean;
  onActivate?: () => void;
  readOnly?: boolean;
}
const ids = (value: ReadCell | undefined): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : typeof value === 'string' && value
      ? [value]
      : [];
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}
export function UnifiedField({
  column,
  value,
  included = {},
  boardId,
  itemId,
  revision,
  isAdmin,
  onChange,
  onRevisionChange,
  depth = 0,
  redacted = false,
  active,
  onActivate,
  readOnly = false,
}: UnifiedFieldProps) {
  const [editing, setEditing] = useState(false);
  const [optimistic, setOptimistic] = useState<boolean>();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<{ id: string; label: string }[]>([]);
  const [files, setFiles] = useState<BoardFile[]>([]);
  const [related, setRelated] = useState<{ columns: Column[]; item?: Item }>();
  const targetSchema = useRef<{ id: string; columns: Column[] }>(undefined);
  useEffect(() => {
    setOptimistic(undefined);
  }, [value]);
  const multiple = column.type.endsWith('_multi');
  const relation = /^(relation|contact|product)_/.test(column.type);
  useEffect(() => {
    if (!editing || !relation) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const request =
        column.type.startsWith('relation_') && column.config.toBoardId
          ? (async () => {
              const targetId = column.config.toBoardId!;
              const schema =
                targetSchema.current?.id === targetId
                  ? targetSchema.current
                  : {
                      id: targetId,
                      columns: (await boardsApi.schema(targetId, controller.signal)).columns,
                    };
              targetSchema.current = schema;
              const result = await boardsApi.search(
                targetId,
                { q: query, page: 1, pageSize: 50 },
                controller.signal,
              );
              const display = schema.columns.find(
                (field) => field.id === column.config.displayFieldId,
              );
              return result.items.map((item) => {
                const fieldValue =
                  display && !item.redactedFields?.includes(display.key)
                    ? item.values[display.key]
                    : undefined;
                const label =
                  fieldValue == null
                    ? ''
                    : Array.isArray(fieldValue)
                      ? fieldValue.join(', ')
                      : String(fieldValue);
                const enumLabel = display?.config.options?.find(
                  (option) => option.id === label,
                )?.label;
                return {
                  id: item.id,
                  label: enumLabel || label || item.title || `Registro ${item.id}`,
                };
              });
            })()
          : column.type.startsWith('contact_') || column.type.startsWith('product_')
            ? boardsApi
                .entities(
                  column.type.startsWith('contact_') ? 'contacts' : 'products',
                  query,
                  controller.signal,
                )
                .then((results) => results.map((item) => ({ id: item.id, label: item.name })))
            : Promise.resolve([]);
      request.then(setOptions).catch((err: unknown) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : 'No se pudieron cargar las opciones.');
      });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    editing,
    relation,
    query,
    column.type,
    column.config.toBoardId,
    column.config.displayFieldId,
  ]);
  useEffect(() => {
    if (!editing || column.type !== 'files' || !itemId) return;
    const controller = new AbortController();
    boardsApi
      .files(boardId, itemId, column.id, controller.signal)
      .then(setFiles)
      .catch((err: unknown) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : 'No se pudieron cargar los archivos.');
      });
    return () => controller.abort();
  }, [editing, column.id, column.type, boardId, itemId]);
  if (redacted || (column.isConfidential && !isAdmin))
    return <span aria-label="Campo confidencial">••••••••</span>;
  const labels = ids(value).map(
    (id) =>
      column.config.options?.find((option) => option.id === id) ??
      included[column.key]?.find((option) => option.id === id) ?? { id, label: id },
  );
  const text = value == null ? '' : Array.isArray(value) ? value.join(', ') : String(value);
  const number =
    typeof value === 'number'
      ? new Intl.NumberFormat('es-MX', {
          style:
            column.config.format === 'currency' && typeof column.config.currencyCode === 'string'
              ? 'currency'
              : 'decimal',
          currency:
            typeof column.config.currencyCode === 'string' ? column.config.currencyCode : undefined,
          minimumFractionDigits: column.config.decimals,
          maximumFractionDigits: column.config.decimals ?? 6,
          useGrouping: column.config.thousandsSeparator !== false,
        }).format(value) + (column.config.format === 'percent' ? '%' : '')
      : text;
  const display =
    column.type === 'number'
      ? number
      : column.type === 'date' && text
        ? new Date(`${text.slice(0, 10)}T00:00:00`).toLocaleDateString('es-MX')
        : text;
  async function apply(next: Cell) {
    try {
      setError('');
      await onChange(next);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el campo.');
    }
  }
  async function openRelated(id?: string) {
    if (!column.config.toBoardId || depth >= 5) return;
    try {
      const schema = await boardsApi.schema(column.config.toBoardId);
      const item = id ? await boardsApi.record(column.config.toBoardId, id) : undefined;
      setRelated({ columns: schema.columns, item });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo abrir el registro.');
    }
  }
  const select = (id: string) => {
    const selected = ids(value);
    void apply(
      multiple
        ? selected.includes(id)
          ? selected.filter((entry) => entry !== id)
          : [...selected, id]
        : id,
    );
  };
  if (column.type === 'boolean')
    return (
      <div>
        <input
          aria-label={column.name}
          disabled={readOnly}
          type="checkbox"
          checked={optimistic ?? value === true}
          onChange={async (event) => {
            const next = event.target.checked;
            setOptimistic(next);
            setError('');
            try {
              await onChange(next);
            } catch (err) {
              setOptimistic(undefined);
              setError(err instanceof Error ? err.message : 'No se pudo guardar el campo.');
            }
          }}
        />
        {error && <span role="alert">{error}</span>}
      </div>
    );
  if (column.type === 'lookup' || (readOnly && column.type !== 'files'))
    return (
      <span>
        {column.type === 'string' && /^https?:\/\//i.test(text) ? (
          <a href={text} target="_blank" rel="noreferrer" className="text-primary underline">
            {text}
          </a>
        ) : relation || column.type.startsWith('enum') ? (
          labels.map((entry) => entry.label).join(', ') || '—'
        ) : (
          display || '—'
        )}
      </span>
    );
  const inline =
    column.type === 'number' ||
    column.type === 'date' ||
    (column.type === 'string' && text.length <= 150);
  if (inline && editing && active !== false)
    return (
      <div className="flex flex-wrap items-center gap-1">
        <Input
          autoFocus
          aria-label={column.name}
          type={column.type === 'date' ? 'date' : column.type === 'number' ? 'number' : 'text'}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setEditing(false);
            if (event.key === 'Enter') {
              event.preventDefault();
              void apply(
                column.type === 'number' ? (draft === '' ? null : Number(draft)) : draft || null,
              );
            }
          }}
        />
        <Button
          size="sm"
          onClick={() =>
            void apply(
              column.type === 'number' ? (draft === '' ? null : Number(draft)) : draft || null,
            )
          }
        >
          Guardar
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
          Cancelar
        </Button>
        {column.type === 'date' && (
          <Button size="sm" variant="ghost" onClick={() => void apply(null)}>
            Limpiar
          </Button>
        )}
        {error && <span role="alert">{error}</span>}
      </div>
    );
  return (
    <>
      <div className={column.type === 'number' ? 'text-right' : ''}>
        {column.type === 'string' && /^https?:\/\//i.test(text) && (
          <a
            className="mr-2 text-primary underline"
            href={text}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => event.stopPropagation()}
          >
            Abrir enlace
          </a>
        )}
        <button
          type="button"
          className="min-h-9 max-w-full truncate text-left hover:underline focus-visible:outline focus-visible:outline-2"
          aria-label={`Editar ${column.name}`}
          onClick={() => {
            setDraft(text);
            setError('');
            onActivate?.();
            setEditing(true);
          }}
        >
          {relation || column.type.startsWith('enum') ? (
            labels.length ? (
              <span className="flex flex-wrap gap-1">
                {labels.slice(0, 2).map((entry) => (
                  <span
                    key={entry.id}
                    className="rounded-full border px-2 py-0.5 text-xs"
                    style={
                      'color' in entry && typeof entry.color === 'string'
                        ? { borderColor: entry.color, color: entry.color }
                        : undefined
                    }
                  >
                    {entry.label}
                  </span>
                ))}
                {labels.length > 2 && <span>+{labels.length - 2}</span>}
              </span>
            ) : (
              '—'
            )
          ) : column.type === 'files' ? (
            `${ids(value).length} archivos`
          ) : (
            display || '—'
          )}
        </button>
      </div>
      <Dialog open={editing && active !== false} onOpenChange={setEditing}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{column.name}</DialogTitle>
            <DialogDescription>Edita el valor del campo.</DialogDescription>
          </DialogHeader>
          {relation ? (
            <div className="space-y-3">
              <Input
                aria-label="Buscar opciones"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Buscar..."
              />
              <div className="max-h-48 space-y-1 overflow-auto">
                {options.map((option) => (
                  <div key={option.id} className="flex items-center gap-2">
                    <Button
                      variant="ghost"
                      className="flex-1 justify-start"
                      onClick={() => select(option.id)}
                    >
                      {ids(value).includes(option.id) ? '✓ ' : ''}
                      {option.label}
                    </Button>
                    {column.type.startsWith('relation_') && depth < 5 && (
                      <Button variant="outline" onClick={() => void openRelated(option.id)}>
                        Ver
                      </Button>
                    )}
                  </div>
                ))}
              </div>
              {column.type.startsWith('contact_') && query.trim() && (
                <Button
                  variant="outline"
                  onClick={async () => {
                    try {
                      const contact = await boardsApi.createContact(query.trim());
                      select(contact.id);
                    } catch (err) {
                      setError(
                        err instanceof Error ? err.message : 'No se pudo crear el contacto.',
                      );
                    }
                  }}
                >
                  Crear contacto
                </Button>
              )}
              {column.type.startsWith('relation_') && depth < 5 && (
                <Button variant="outline" onClick={() => void openRelated()}>
                  Crear registro relacionado
                </Button>
              )}
              {depth >= 5 && column.type.startsWith('relation_') && (
                <p>Se alcanzó la profundidad máxima de relaciones.</p>
              )}
            </div>
          ) : column.type === 'files' ? (
            <div className="space-y-3">
              {!itemId ? (
                <p>Guarda el registro para añadir archivos.</p>
              ) : (
                <>
                  <Input
                    disabled={readOnly}
                    type="file"
                    aria-label="Subir archivo"
                    accept={column.config.accept?.join(',')}
                    onChange={async (event) => {
                      const file = event.target.files?.[0];
                      if (!file || revision === undefined) return;
                      const max = Math.min(
                        column.config.maxSizeBytes ?? 30 * 1024 * 1024,
                        30 * 1024 * 1024,
                      );
                      const accepted = column.config.accept;
                      if (
                        file.size > max ||
                        (column.config.maxFiles !== undefined &&
                          files.length >= column.config.maxFiles) ||
                        (accepted?.length &&
                          !accepted.some((a) =>
                            a.startsWith('.')
                              ? file.name.toLowerCase().endsWith(a.toLowerCase())
                              : a.endsWith('/*')
                                ? file.type.startsWith(a.slice(0, -1))
                                : file.type === a,
                          ))
                      ) {
                        setError('El archivo no cumple los límites o tipos permitidos.');
                        return;
                      }
                      try {
                        const result = await boardsApi.uploadFile(
                          boardId,
                          itemId,
                          column.id,
                          file,
                          revision,
                        );
                        setFiles((current) => [...current, result.file]);
                        onRevisionChange?.(result.revision);
                      } catch (err) {
                        setError(
                          err instanceof Error ? err.message : 'No se pudo subir el archivo.',
                        );
                      }
                    }}
                  />
                  {files.map((file) => (
                    <div key={file.id} className="flex flex-wrap items-center gap-2">
                      <span className="flex-1 break-all">{file.name}</span>
                      <Button
                        variant="outline"
                        onClick={async () => {
                          try {
                            saveBlob(
                              await boardsApi.downloadFile(boardId, itemId, column.id, file.id),
                              file.name,
                            );
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'No se pudo descargar.');
                          }
                        }}
                      >
                        Descargar
                      </Button>
                      {!readOnly &&
                        (['unlink', 'delete'] as const).map((operation) => (
                          <Button
                            key={operation}
                            variant="ghost"
                            onClick={async () => {
                              if (
                                revision === undefined ||
                                (operation === 'delete' &&
                                  !window.confirm('¿Eliminar el archivo de forma permanente?'))
                              )
                                return;
                              try {
                                const result = await boardsApi.removeFile(
                                  boardId,
                                  itemId,
                                  column.id,
                                  file.id,
                                  revision,
                                  operation,
                                );
                                setFiles((current) =>
                                  current.filter((entry) => entry.id !== file.id),
                                );
                                onRevisionChange?.(result.revision);
                              } catch (err) {
                                setError(
                                  err instanceof Error
                                    ? err.message
                                    : 'No se pudo quitar el archivo.',
                                );
                              }
                            }}
                          >
                            {operation === 'unlink' ? 'Desvincular' : 'Eliminar'}
                          </Button>
                        ))}
                    </div>
                  ))}
                </>
              )}
            </div>
          ) : column.type === 'enum' || column.type === 'enum_multi' ? (
            <div className="space-y-1">
              {column.config.options?.map((option) => (
                <Button
                  className="w-full justify-start"
                  variant="ghost"
                  key={option.id}
                  onClick={() => select(option.id)}
                >
                  {ids(value).includes(option.id) ? '✓ ' : ''}
                  {option.label}
                </Button>
              ))}
              <Button variant="outline" onClick={() => void apply(multiple ? [] : null)}>
                Limpiar
              </Button>
            </div>
          ) : (
            <>
              {column.type === 'string' && text.length > 150 ? (
                <Textarea
                  aria-label={column.name}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                />
              ) : (
                <Input
                  aria-label={column.name}
                  type={
                    column.type === 'date' ? 'date' : column.type === 'number' ? 'number' : 'text'
                  }
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                />
              )}
              <DialogFooter>
                {column.type === 'date' && (
                  <Button variant="outline" onClick={() => void apply(null)}>
                    Limpiar
                  </Button>
                )}
                <Button
                  onClick={() =>
                    void apply(
                      column.type === 'number'
                        ? draft === ''
                          ? null
                          : Number(draft)
                        : draft || null,
                    )
                  }
                >
                  Guardar
                </Button>
              </DialogFooter>
            </>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </DialogContent>
      </Dialog>
      {related && column.config.toBoardId && (
        <RecordDialog
          boardId={column.config.toBoardId}
          columns={related.columns}
          item={related.item}
          included={{}}
          isAdmin={isAdmin}
          open
          onOpenChange={(open) => {
            if (!open) setRelated(undefined);
          }}
          onSaved={(item) => {
            setRelated(undefined);
            select(item.id);
          }}
          depth={depth + 1}
        />
      )}
    </>
  );
}
