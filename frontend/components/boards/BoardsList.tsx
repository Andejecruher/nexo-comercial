'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import { boardsApi, type Board } from '@/lib/boards/api';
import { useOptionalTenant } from '@/hooks/shared/useTenant';
import { usePermissions } from '@/hooks/shared/usePermissions';
import { BoardActions } from '@/components/boards/BoardActions';
import { CreateBoardDialog } from '@/components/boards/CreateBoardDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

export function BoardsList() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const tenantId = useOptionalTenant()?.activeTenant?.tenant.id;
  const { can } = usePermissions();
  const router = useRouter();
  const { data, error, isLoading, mutate } = useSWR<Board[]>(
    tenantId ? ['commerce-boards', tenantId, offset, query] : null,
    () => boardsApi.list(offset, query),
    { revalidateOnFocus: false },
  );
  const boards = (data ?? []).slice(0, 50);
  return (
    <div className="h-full space-y-6 overflow-y-auto p-4 md:p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Tableros</h1>
          <p className="text-muted-foreground">Organiza la información de tu equipo.</p>
        </div>
        {can('tableros.create') && <Button onClick={() => setOpen(true)}>Nuevo tablero</Button>}
      </div>
      <Input
        aria-label="Buscar tableros"
        placeholder="Buscar tableros..."
        value={query}
        onChange={(event) => {
          setOffset(0);
          setQuery(event.target.value);
        }}
        className="max-w-md"
      />
      {error && (
        <p role="alert" className="text-destructive">
          No se pudieron cargar los tableros.{' '}
          <Button variant="link" onClick={() => void mutate()}>
            Reintentar
          </Button>
        </p>
      )}
      {isLoading ? (
        <div
          role="status"
          aria-label="Cargando tableros"
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
        >
          <Skeleton className="h-36" />
          <Skeleton className="h-36" />
        </div>
      ) : boards.length ? (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {boards.map((board) => (
            <li key={board.id} className="flex min-w-0 flex-col rounded-xl border bg-card p-4">
              <Link href={`/boards/${board.id}`} className="font-medium hover:underline">
                {board.name}
              </Link>
              <p className="mt-1 flex-1 text-sm text-muted-foreground">
                {board.description || 'Sin descripción'}
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-1">
                <Button asChild variant="outline" size="sm">
                  <Link href={`/boards/${board.id}/settings`}>Configurar</Link>
                </Button>
                <BoardActions board={board} onChanged={() => void mutate()} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-xl border p-6 text-muted-foreground">
          {query ? 'No se encontraron tableros.' : 'Aún no hay tableros. Crea uno para empezar.'}
        </p>
      )}
      {(offset > 0 || (data?.length ?? 0) > 50) && (
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            disabled={!offset}
            onClick={() => setOffset(Math.max(0, offset - 50))}
          >
            Anterior
          </Button>
          <Button
            variant="outline"
            disabled={(data?.length ?? 0) <= 50}
            onClick={() => setOffset(offset + 50)}
          >
            Siguiente
          </Button>
        </div>
      )}
      <CreateBoardDialog
        open={open}
        onOpenChange={setOpen}
        onCreated={(board) => router.push(`/boards/${board.id}`)}
      />
    </div>
  );
}
