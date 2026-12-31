'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
  requiredMissing,
  type Cell,
  type Column,
  type HistoryEntry,
  type Included,
  type Item,
  type ReadCell,
} from '@/lib/boards/api';
import { UnifiedField } from './UnifiedField';

export interface RecordDialogProps {
  boardId: string;
  columns: Column[];
  item?: Item;
  included?: Included;
  isAdmin: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (item: Item) => void;
  depth?: number;
  readOnly?: boolean;
}
export function RecordDialog({
  boardId,
  columns,
  item,
  included = {},
  isAdmin,
  open,
  onOpenChange,
  onSaved,
  depth = 0,
  readOnly = false,
}: RecordDialogProps) {
  const [title, setTitle] = useState(item?.title ?? '');
  const [values, setValues] = useState<Record<string, ReadCell>>(item?.values ?? {});
  const [revision, setRevision] = useState(item?.revision);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open || !showHistory || !item) return;
    const controller = new AbortController();
    boardsApi
      .history(boardId, item.id, controller.signal)
      .then(setHistory)
      .catch((err: unknown) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : 'No se pudo cargar el historial.');
      });
    return () => controller.abort();
  }, [boardId, item, open, showHistory]);
  async function save() {
    const missing = requiredMissing(
      columns.filter((column) => !column.isConfidential || isAdmin),
      values as Record<string, Cell>,
    );
    if (missing.length) {
      setError(`Completa los campos obligatorios: ${missing.join(', ')}.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const writable = Object.fromEntries(
        Object.entries(values).filter(([key]) => {
          const column = columns.find((entry) => entry.key === key);
          return (
            column &&
            column.type !== 'lookup' &&
            column.type !== 'files' &&
            (!column.isConfidential || isAdmin) &&
            !item?.redactedFields?.includes(key)
          );
        }),
      );
      const saved = item
        ? await boardsApi.updateItem(boardId, item.id, {
            title,
            values: writable as Record<string, Cell>,
            expectedRevision: revision ?? item.revision,
          })
        : await boardsApi.createItem(boardId, title, writable as Record<string, Cell>);
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el registro.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {readOnly ? 'Ver registro' : item ? 'Editar registro' : 'Nuevo registro'}
          </DialogTitle>
          <DialogDescription>
            {readOnly ? 'Consulta los campos del registro.' : 'Completa los campos del registro.'}
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Button
            variant={!showHistory ? 'secondary' : 'ghost'}
            onClick={() => setShowHistory(false)}
          >
            Campos
          </Button>
          {item && (
            <Button
              variant={showHistory ? 'secondary' : 'ghost'}
              onClick={() => setShowHistory(true)}
            >
              Historial de cambios
            </Button>
          )}
        </div>
        {showHistory ? (
          <div className="space-y-4">
            {history.length === 0 && <p>No hay cambios registrados.</p>}
            {history.map((entry) => (
              <div key={entry.id} className="rounded-md border p-3 text-sm">
                <p>
                  {entry.actorName ?? entry.actorEmail ?? 'Usuario no disponible'} ·{' '}
                  {new Date(entry.createdAt).toLocaleString('es-MX')}
                </p>
                {entry.changes.map((change, index) => (
                  <p key={`${change.fieldKey}-${index}`}>
                    {columns.find((column) => column.key === change.fieldKey)?.name ??
                      (change.fieldKey === '$title' ? 'Título' : change.fieldKey)}
                    : {JSON.stringify(change.previousValue) ?? '—'} →{' '}
                    {JSON.stringify(change.newValue) ?? '—'}
                  </p>
                ))}
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-4">
            <label className="block space-y-1 text-sm font-medium">
              Título
              <Input
                disabled={readOnly}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            {columns.map((column) => (
              <div
                key={column.id}
                className="grid gap-1 border-b pb-2 sm:grid-cols-[minmax(9rem,1fr)_2fr]"
              >
                <span className="text-sm font-medium">
                  {column.name}
                  {column.isRequired ? ' *' : ''}
                </span>
                <UnifiedField
                  column={column}
                  value={values[column.key]}
                  included={included}
                  boardId={boardId}
                  itemId={item?.id}
                  revision={revision}
                  isAdmin={isAdmin}
                  readOnly={readOnly}
                  redacted={item?.redactedFields?.includes(column.key)}
                  depth={depth}
                  onRevisionChange={setRevision}
                  onChange={(value) =>
                    setValues((current) => ({ ...current, [column.key]: value }))
                  }
                />
              </div>
            ))}
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button disabled={busy || readOnly} onClick={() => void save()}>
            Guardar registro
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
