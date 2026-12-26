'use client';

import { useEffect, useState } from 'react';
import { TicketAiTraceRun } from '@/components/tickets/TicketAiTraceRun';
import { Button } from '@/components/ui/button';
import { getTicketAiTraces, type TicketTracePage } from '@/lib/tickets/ai-traces-api';

export function TicketAiTraces({ ticketId }: { ticketId: string }) {
  const [request, setRequest] = useState<{ cursor?: string }>({});
  const [page, setPage] = useState<TicketTracePage>({ items: [], meta: { hasNextPage: false } });
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await getTicketAiTraces(ticketId, controller.signal, request.cursor);
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setStatus('error');
          return;
        }
        setPage((previous) => ({
          items: request.cursor ? [...previous.items, ...response.data.items] : response.data.items,
          meta: response.data.meta,
        }));
        setStatus('ready');
      } catch {
        if (!controller.signal.aborted) setStatus('error');
      }
    })();
    return () => controller.abort();
  }, [ticketId, request]);

  function load(cursor?: string) {
    setStatus('loading');
    setRequest({ cursor });
  }

  return (
    <section aria-label="Ejecuciones de IA" className="space-y-3 p-1 pb-4">
      <p className="text-sm text-muted-foreground">
        Ejecuciones del agente para este ticket, de la más reciente a la más antigua.
      </p>
      {page.items.map((run) => (
        <TicketAiTraceRun key={run.id} run={run} />
      ))}
      {status === 'loading' && (
        <p role="status" className="text-sm text-muted-foreground">
          Cargando trazas…
        </p>
      )}
      {status === 'error' && (
        <>
          <p role="alert" className="text-sm text-destructive">
            No se pudieron cargar las trazas.
          </p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => load(request.cursor)}
          >
            Reintentar carga
          </Button>
        </>
      )}
      {status === 'ready' && !page.items.length && (
        <p role="status" className="text-sm text-muted-foreground">
          Este ticket no tiene ejecuciones de IA registradas.
        </p>
      )}
      {status === 'ready' && page.meta.hasNextPage && page.meta.nextCursor && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={() => load(page.meta.nextCursor)}
        >
          Cargar más ejecuciones
        </Button>
      )}
    </section>
  );
}
