'use client';

import { useState } from 'react';
import {
  BriefcaseBusiness,
  CalendarDays,
  ChartNoAxesCombined,
  ClipboardList,
  Layers3,
  ListTodo,
  Package,
  PanelsTopLeft,
  Target,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel, FieldSet, FieldLegend } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { boardsApi, type Board } from '@/lib/boards/api';

type BoardIconName =
  | 'briefcase'
  | 'calendar'
  | 'chart'
  | 'clipboard'
  | 'layers'
  | 'list'
  | 'package'
  | 'target'
  | 'users';

const BOARD_ICON_OPTIONS: { value: BoardIconName; label: string; icon: LucideIcon }[] = [
  { value: 'briefcase', label: 'Ventas', icon: BriefcaseBusiness },
  { value: 'calendar', label: 'Agenda', icon: CalendarDays },
  { value: 'chart', label: 'Métricas', icon: ChartNoAxesCombined },
  { value: 'clipboard', label: 'Seguimiento', icon: ClipboardList },
  { value: 'layers', label: 'Proyectos', icon: Layers3 },
  { value: 'list', label: 'Tareas', icon: ListTodo },
  { value: 'package', label: 'Productos', icon: Package },
  { value: 'target', label: 'Campañas', icon: Target },
  { value: 'users', label: 'Contactos', icon: UsersRound },
];

export function getBoardIcon(name?: string | null): LucideIcon {
  return BOARD_ICON_OPTIONS.find((option) => option.value === name)?.icon ?? PanelsTopLeft;
}

export function CreateBoardDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (board: Board) => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState<BoardIconName>('briefcase');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function close(nextOpen: boolean) {
    onOpenChange(nextOpen);
    if (!nextOpen) {
      setName('');
      setDescription('');
      setIcon('briefcase');
      setError('');
    }
  }

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) {
      setError('Escribe un nombre para el tablero.');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const board = await boardsApi.create(name.trim(), description.trim(), icon);
      close(false);
      onCreated(board);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo crear el tablero.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Nuevo tablero</DialogTitle>
          <DialogDescription>
            Crea un espacio de trabajo para organizar registros de este tenant.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={create} className="flex flex-col gap-5">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="new-board-name">Nombre</FieldLabel>
              <Input
                id="new-board-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={250}
                autoFocus
                required
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="new-board-description">Descripción</FieldLabel>
              <Textarea
                id="new-board-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={5000}
                rows={3}
              />
            </Field>
          </FieldGroup>
          <FieldSet className="gap-3">
            <FieldLegend variant="label">Icono</FieldLegend>
            <RadioGroup
              value={icon}
              onValueChange={(value) => setIcon(value as BoardIconName)}
              aria-label="Icono del tablero"
              className="grid grid-cols-2 gap-2 sm:grid-cols-3"
            >
              {BOARD_ICON_OPTIONS.map((option) => {
                const Icon = option.icon;
                return (
                  <Label
                    key={option.value}
                    htmlFor={`board-icon-${option.value}`}
                    onClick={() => setIcon(option.value)}
                    className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors ${icon === option.value ? 'border-primary bg-primary/5 text-primary' : 'border-border hover:bg-muted/60'}`}
                  >
                    <RadioGroupItem
                      id={`board-icon-${option.value}`}
                      value={option.value}
                      aria-label={option.label}
                    />
                    <Icon aria-hidden="true" className="size-4 shrink-0" />
                    <span>{option.label}</span>
                  </Label>
                );
              })}
            </RadioGroup>
          </FieldSet>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => close(false)}>
              Cerrar
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy ? 'Creando…' : 'Crear tablero'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
