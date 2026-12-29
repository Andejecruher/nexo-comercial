'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { boardsApi, type Board } from '@/lib/boards/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';

export function BoardsList() {
  const [boards, setBoards] = useState<Board[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hasNext, setHasNext] = useState(false);
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const current = ++requestId.current;
    setLoading(true);
    try {
      const result = await boardsApi.list(offset);
      if (current !== requestId.current) return;
      setBoards(result.slice(0, 50));
      setHasNext(result.length > 50);
      setError('');
    } catch (e) {
      if (current === requestId.current)
        setError(e instanceof Error ? e.message : 'No se pudieron cargar los tableros.');
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, [offset]);
  useEffect(() => {
    const pending = requestId;
    void load();
    return () => {
      pending.current++;
    };
  }, [load]);
  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError('Ingresa un nombre para el tablero.');
      return;
    }
    setBusy(true);
    try {
      await boardsApi.create(name.trim(), description.trim());
      setOpen(false);
      setName('');
      setDescription('');
      if (offset === 0) await load();
      else setOffset(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo crear el tablero.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="h-full space-y-6 overflow-y-auto p-4 md:p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold">Tableros</h2>
          <p className="text-muted-foreground">Organiza la información de tu equipo.</p>
        </div>
        <Button
          className="cursor-pointer"
          onClick={() => {
            setError('');
            setOpen(true);
          }}
        >
          Crear tablero
        </Button>
      </div>
      {error && (
        <div role="alert" className="text-destructive">
          {error}{' '}
          <Button variant="link" onClick={() => void load()}>
            Reintentar
          </Button>
        </div>
      )}
      {loading ? (
        <div role="status" aria-label="Cargando tableros" className="space-y-3">
          <Skeleton className="h-16 bg-muted" />
          <Skeleton className="h-16 bg-muted" />
        </div>
      ) : boards.length ? (
        <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
          <ul>
            {boards.map((board) => (
              <li key={board.id} className="border-b last:border-0">
                <Link
                  className="block p-4 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
                  href={`/boards/${board.id}`}
                >
                  <span className="font-medium">{board.name}</span>
                  {board.description && (
                    <p className="text-sm text-muted-foreground">{board.description}</p>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Aún no hay tableros</EmptyTitle>
            <EmptyDescription>
              Crea un tablero para empezar a organizar tus registros.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {!loading && (offset > 0 || hasNext) && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-muted-foreground">Página {offset / 50 + 1}</span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - 50))}
            >
              Anterior
            </Button>
            <Button variant="outline" disabled={!hasNext} onClick={() => setOffset(offset + 50)}>
              Siguiente
            </Button>
          </div>
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Crear tablero</DialogTitle>
            <DialogDescription>Asigna un nombre y una descripción opcional.</DialogDescription>
          </DialogHeader>
          <form onSubmit={create} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="board-name">Nombre</Label>
              <Input
                id="board-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={250}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="board-description">Descripción</Label>
              <Textarea
                id="board-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={5000}
              />
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="submit" disabled={busy}>
                {busy ? 'Creando…' : 'Crear tablero'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
