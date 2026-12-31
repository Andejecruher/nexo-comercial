'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  boardsApi,
  supportsColumnSort,
  type Board,
  type Column,
  type ColumnType,
  type Sort,
  typeLabels,
} from '@/lib/boards/api';
import { useBoardAdmin } from '@/hooks/boards/useBoardAdmin';
import { usePermissions } from '@/hooks/shared/usePermissions';
import { ColumnTypePicker } from '@/components/boards/ColumnTypePicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

const selectClass = 'h-10 w-full rounded-md border bg-background px-3 text-sm';
export function BoardSettings({ boardId }: { boardId: string }) {
  const admin = useBoardAdmin();
  const { can } = usePermissions();
  const [board, setBoard] = useState<Board>();
  const [columns, setColumns] = useState<Column[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Column | 'new'>();
  const [deleting, setDeleting] = useState<Column>();
  const [name, setName] = useState('');
  const [type, setType] = useState<ColumnType>('string');
  const [config, setConfig] = useState<Column['config']>({});
  const [required, setRequired] = useState(false);
  const [confidential, setConfidential] = useState(false);
  const [options, setOptions] = useState('');
  const [sharedUsers, setSharedUsers] = useState('');
  const [sharedRoles, setSharedRoles] = useState('');
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const data = await boardsApi.schema(boardId, signal);
        if (!signal?.aborted) {
          setBoard(data.board);
          setColumns(data.columns);
          setSharedUsers((data.board.sharedUserIds ?? []).join('\n'));
          setSharedRoles((data.board.sharedRoles ?? []).join('\n'));
          setError('');
        }
      } catch (cause) {
        if (!signal?.aborted)
          setError(cause instanceof Error ? cause.message : 'No se pudo cargar la configuración.');
      }
    },
    [boardId],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  function openField(column?: Column) {
    setEditing(column ?? 'new');
    setName(column?.name ?? '');
    setType(column?.type ?? 'string');
    setConfig(column?.config ?? {});
    setOptions(
      (column?.config.options ?? [])
        .map((option) => `${option.id} | ${option.label} | ${option.color ?? '#64748b'}`)
        .join('\n'),
    );
    setRequired(column?.isRequired ?? false);
    setConfidential(column?.isConfidential ?? false);
    setError('');
  }
  async function saveBoard(event: React.FormEvent) {
    event.preventDefault();
    if (!board) return;
    setBusy(true);
    setError('');
    try {
      await boardsApi.update(boardId, {
        name: board.name.trim(),
        description: board.description ?? '',
        defaultSort: board.defaultSort ?? [],
        ...(admin
          ? {
              visibility: board.visibility,
              rowLevelSecurityEnabled: board.rowLevelSecurityEnabled,
              sharedUserIds: sharedUsers
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean),
              sharedRoles: sharedRoles
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean),
            }
          : {}),
      });
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  }
  async function saveField(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const nextConfig =
        type === 'enum' || type === 'enum_multi'
          ? {
              ...config,
              options: options
                .split('\n')
                .filter((line) => line.trim())
                .map((line, order) => {
                  const [id, label, color] = line.split('|').map((s) => s.trim());
                  return { id, label, color: color || '#64748b', order };
                }),
            }
          : type === 'lookup'
            ? { ...config, aggregation: config.aggregation ?? 'allValues' }
            : config;
      const data = {
        name: name.trim(),
        config: nextConfig,
        isRequired: required,
        isConfidential: confidential,
      };
      if (editing === 'new') await boardsApi.column(boardId, { ...data, type });
      else if (editing) await boardsApi.updateColumn(boardId, editing.id, data);
      setEditing(undefined);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar el campo.');
    } finally {
      setBusy(false);
    }
  }
  async function deleteField() {
    if (!deleting) return;
    setBusy(true);
    setError('');
    try {
      await boardsApi.deleteColumn(boardId, deleting.id);
      setDeleting(undefined);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo eliminar el campo.');
      setDeleting(undefined);
    } finally {
      setBusy(false);
    }
  }
  if (!board)
    return (
      <div className="p-6" role={error ? 'alert' : 'status'}>
        {error || 'Cargando configuración…'}
      </div>
    );
  const editable = can('tableros.update');
  const setBoardValue = (value: Partial<Board>) => setBoard({ ...board, ...value });
  const setConfigValue = (key: string, value: unknown) =>
    setConfig((current) => ({ ...current, [key]: value }));
  const configText = (key: string) => (typeof config[key] === 'string' ? String(config[key]) : '');
  return (
    <div className="h-full space-y-6 overflow-y-auto p-4 md:p-6">
      <Button variant="link" asChild className="px-0">
        <Link href={`/boards/${boardId}`}>Volver al tablero</Link>
      </Button>
      <h1 className="text-2xl font-semibold">Configuración del tablero</h1>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <form onSubmit={saveBoard} className="max-w-3xl space-y-4 rounded-xl border bg-card p-5">
        <h2 className="text-lg font-semibold">Información general</h2>
        <div className="space-y-2">
          <Label htmlFor="settings-name">Nombre</Label>
          <Input
            id="settings-name"
            required
            value={board.name}
            disabled={!editable}
            onChange={(e) => setBoardValue({ name: e.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="settings-description">Descripción</Label>
          <Textarea
            id="settings-description"
            value={board.description ?? ''}
            disabled={!editable}
            onChange={(e) => setBoardValue({ description: e.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="settings-visibility">Visibilidad</Label>
          <select
            id="settings-visibility"
            className={selectClass}
            disabled={!editable || !admin}
            value={board.visibility ?? 'public'}
            onChange={(e) => setBoardValue({ visibility: e.target.value as Board['visibility'] })}
          >
            <option value="public">Público</option>
            <option value="private">Privado</option>
            <option value="shared">Compartido</option>
          </select>
        </div>
        {board.visibility === 'shared' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="shared-users">IDs de usuarios compartidos</Label>
              <Textarea
                id="shared-users"
                disabled={!editable || !admin}
                value={sharedUsers}
                onChange={(e) => setSharedUsers(e.target.value)}
                placeholder="Un ID por línea"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="shared-roles">Roles compartidos</Label>
              <Textarea
                id="shared-roles"
                disabled={!editable || !admin}
                value={sharedRoles}
                onChange={(e) => setSharedRoles(e.target.value)}
                placeholder="Un rol por línea"
              />
            </div>
          </div>
        )}
        <div className="flex items-center gap-2">
          <Checkbox
            id="rls"
            disabled={!editable || !admin}
            checked={board.rowLevelSecurityEnabled ?? false}
            onCheckedChange={(checked) =>
              setBoardValue({ rowLevelSecurityEnabled: checked === true })
            }
          />
          <Label htmlFor="rls">Activar seguridad por fila</Label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="sort-field">Orden predeterminado</Label>
            <select
              id="sort-field"
              className={selectClass}
              disabled={!editable}
              value={board.defaultSort?.[0]?.fieldId ?? ''}
              onChange={(e) =>
                setBoardValue({
                  defaultSort: e.target.value
                    ? [{ fieldId: e.target.value, direction: 'asc' }]
                    : [],
                })
              }
            >
              <option value="">Posición del registro</option>
              <option value="created_at">Fecha de creación</option>
              <option value="updated_at">Última actualización</option>
              {columns
                .filter((c) => supportsColumnSort(c.type) && (admin || !c.isConfidential))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </div>
          {board.defaultSort?.length ? (
            <div className="space-y-2">
              <Label htmlFor="sort-direction">Dirección</Label>
              <select
                id="sort-direction"
                className={selectClass}
                disabled={!editable}
                value={board.defaultSort[0].direction}
                onChange={(e) =>
                  setBoardValue({
                    defaultSort: [
                      { ...board.defaultSort![0], direction: e.target.value as Sort['direction'] },
                    ],
                  })
                }
              >
                <option value="asc">Ascendente</option>
                <option value="desc">Descendente</option>
              </select>
            </div>
          ) : null}
        </div>
        {editable && <Button disabled={busy}>Guardar cambios</Button>}
      </form>
      <section className="max-w-3xl space-y-4 rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Campos del tablero</h2>
          {admin && editable && <Button onClick={() => openField()}>Agregar campo</Button>}
        </div>
        {columns.length ? (
          <ul className="divide-y">
            {columns.map((column) => (
              <li
                key={column.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3"
              >
                <div>
                  <p className="font-medium">{column.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {typeLabels[column.type]} · {column.key}
                    {column.isConfidential ? ' · Confidencial' : ''}
                  </p>
                </div>
                {admin && editable && (
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => openField(column)}>
                      Editar
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setDeleting(column)}>
                      Eliminar
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">Aún no hay campos.</p>
        )}
      </section>
      <Dialog
        open={!!editing}
        onOpenChange={(open) => {
          if (!open) setEditing(undefined);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing === 'new' ? 'Agregar campo' : 'Editar campo'}</DialogTitle>
            <DialogDescription>Define los valores que guardará el campo.</DialogDescription>
          </DialogHeader>
          <form onSubmit={saveField} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="field-name">Nombre</Label>
              <Input
                id="field-name"
                required
                maxLength={250}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <ColumnTypePicker
              value={type}
              disabled={editing !== 'new'}
              onValueChange={(value) => {
                setType(value);
                setConfig({});
                if (value === 'lookup' || value === 'files') setRequired(false);
              }}
            />
            {(type === 'enum' || type === 'enum_multi') && (
              <div className="space-y-2">
                <Label htmlFor="field-options">Opciones</Label>
                <Textarea
                  id="field-options"
                  required
                  value={options}
                  onChange={(e) => setOptions(e.target.value)}
                  placeholder={'pendiente | Pendiente | #64748b\ncompleto | Completo | #16803c'}
                />
                <p className="text-xs text-muted-foreground">
                  Una por línea: clave | etiqueta | color hexadecimal.
                </p>
              </div>
            )}
            {type === 'number' && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="number-format">Formato</Label>
                  <select
                    id="number-format"
                    className={selectClass}
                    value={configText('format') || 'plain'}
                    onChange={(e) => setConfigValue('format', e.target.value)}
                  >
                    <option value="plain">Número</option>
                    <option value="currency">Moneda</option>
                    <option value="percent">Porcentaje</option>
                  </select>
                </div>
                {config.format === 'currency' && (
                  <div className="space-y-2">
                    <Label htmlFor="currency">Código de moneda</Label>
                    <Input
                      id="currency"
                      required
                      maxLength={3}
                      value={configText('currencyCode')}
                      onChange={(e) => setConfigValue('currencyCode', e.target.value.toUpperCase())}
                      placeholder="MXN"
                    />
                  </div>
                )}
                <div className="space-y-2">
                  <Label htmlFor="decimals">Decimales (0 a 6)</Label>
                  <Input
                    id="decimals"
                    type="number"
                    min={0}
                    max={6}
                    value={typeof config.decimals === 'number' ? config.decimals : ''}
                    onChange={(e) =>
                      setConfigValue(
                        'decimals',
                        e.target.value === '' ? undefined : Number(e.target.value),
                      )
                    }
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="thousands"
                    checked={config.thousandsSeparator ?? false}
                    onCheckedChange={(v) => setConfigValue('thousandsSeparator', v === true)}
                  />
                  <Label htmlFor="thousands">Separador de miles</Label>
                </div>
              </>
            )}
            {(type.startsWith('relation_') || type === 'lookup') &&
              (type === 'lookup'
                ? ['relationFieldId', 'targetFieldId']
                : ['toBoardId', 'displayFieldId']
              ).map((key) => (
                <div className="space-y-2" key={key}>
                  <Label htmlFor={key}>
                    {
                      (
                        {
                          toBoardId: 'ID del tablero de destino',
                          displayFieldId: 'ID del campo de etiqueta',
                          relationFieldId: 'ID del campo de relación',
                          targetFieldId: 'ID del campo de destino',
                        } as Record<string, string>
                      )[key]
                    }
                  </Label>
                  <Input
                    id={key}
                    required
                    value={configText(key)}
                    disabled={key === 'toBoardId' && editing !== 'new'}
                    onChange={(e) => setConfigValue(key, e.target.value)}
                  />
                </div>
              ))}
            {type === 'lookup' && (
              <div className="space-y-2">
                <Label htmlFor="aggregation">Resultado</Label>
                <select
                  id="aggregation"
                  className={selectClass}
                  value={configText('aggregation') || 'allValues'}
                  onChange={(e) => setConfigValue('aggregation', e.target.value)}
                >
                  <option value="allValues">Todos los valores</option>
                  <option value="uniqueValues">Valores únicos</option>
                  <option value="firstValue">Primer valor</option>
                  <option value="lastValue">Último valor</option>
                </select>
              </div>
            )}
            {type === 'files' && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="max-size">Tamaño máximo por archivo (bytes)</Label>
                  <Input
                    id="max-size"
                    type="number"
                    min={1}
                    max={31457280}
                    value={config.maxSizeBytes ?? ''}
                    onChange={(e) =>
                      setConfigValue(
                        'maxSizeBytes',
                        e.target.value ? Number(e.target.value) : undefined,
                      )
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="max-files">Cantidad máxima de archivos</Label>
                  <Input
                    id="max-files"
                    type="number"
                    min={1}
                    max={1000}
                    value={config.maxFiles ?? ''}
                    onChange={(e) =>
                      setConfigValue(
                        'maxFiles',
                        e.target.value ? Number(e.target.value) : undefined,
                      )
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="accept">Tipos permitidos</Label>
                  <Input
                    id="accept"
                    value={(config.accept ?? []).join(', ')}
                    onChange={(e) =>
                      setConfigValue(
                        'accept',
                        e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      )
                    }
                    placeholder=".pdf, image/*"
                  />
                </div>
              </>
            )}
            <div className="flex items-center gap-2">
              <Checkbox
                id="field-required"
                disabled={type === 'lookup' || (type === 'files' && editing === 'new')}
                checked={required}
                onCheckedChange={(v) => setRequired(v === true)}
              />
              <Label htmlFor="field-required">Obligatorio</Label>
            </div>
            {type === 'files' && (
              <p className="text-xs text-muted-foreground">
                Los archivos deben ser opcionales al crear un campo: se adjuntan después de crear el
                registro.
              </p>
            )}
            <div className="flex items-center gap-2">
              <Checkbox
                id="field-confidential"
                checked={confidential}
                onCheckedChange={(v) => setConfidential(v === true)}
              />
              <Label htmlFor="field-confidential">Confidencial</Label>
            </div>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button disabled={busy || !name.trim()}>Guardar campo</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(undefined);
        }}
        title="Eliminar campo"
        description={`Se eliminará «${deleting?.name ?? ''}» y sus valores.`}
        confirmText="Eliminar campo"
        variant="destructive"
        confirming={busy}
        onConfirm={deleteField}
      />
    </div>
  );
}
