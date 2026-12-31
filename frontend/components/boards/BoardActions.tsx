'use client';

import { useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { boardsApi, type Board } from '@/lib/boards/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { usePermissions } from '@/hooks/shared/usePermissions';

export function BoardActions({ board, onChanged }: { board: Board; onChanged: () => void }) {
  const { can } = usePermissions();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState(board.name);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function rename(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await boardsApi.update(board.id, { name: name.trim() });
      setEditing(false);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo renombrar el tablero.');
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    setError('');
    try {
      await boardsApi.delete(board.id);
      setDeleting(false);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo eliminar el tablero.');
      setDeleting(false);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {can('tableros.update') && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Renombrar ${board.name}`}
          onClick={() => {
            setName(board.name);
            setError('');
            setEditing(true);
          }}
        >
          <Pencil />
        </Button>
      )}
      {can('tableros.delete') && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Eliminar ${board.name}`}
          onClick={() => {
            setError('');
            setDeleting(true);
          }}
        >
          <Trash2 />
        </Button>
      )}
      {error && !editing && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Renombrar tablero</DialogTitle>
            <DialogDescription>Cambia el nombre de este tablero.</DialogDescription>
          </DialogHeader>
          <form onSubmit={rename} className="space-y-4">
            <Label htmlFor={`rename-${board.id}`}>Nombre</Label>
            <Input
              id={`rename-${board.id}`}
              value={name}
              maxLength={250}
              required
              onChange={(event) => setName(event.target.value)}
            />
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button disabled={busy || !name.trim()}>Guardar cambios</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title="Eliminar tablero"
        description={`Se eliminará el tablero «${board.name}» y sus registros.`}
        confirmText="Eliminar tablero"
        variant="destructive"
        confirming={busy}
        onConfirm={remove}
      />
    </>
  );
}
