'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  getTicketAiTraces,
  type TicketTracePage,
  type TicketTraceRun,
  type TicketTraceStep,
} from '@/lib/tickets/ai-traces-api';

const dateFormat = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
const numberFormat = new Intl.NumberFormat('es-MX');
const stepTypeLabel: Record<string, string> = {
  routing: 'Selección de tema',
  llm_call: 'Llamada al modelo',
  tool_call: 'Ejecución de herramienta',
  tool_rejected: 'Herramienta rechazada',
  state_transition: 'Cambio de estado',
  guardrail: 'Control de seguridad',
  outbound: 'Respuesta encolada',
};
const statusLabel: Record<string, string> = {
  running: 'En curso',
  completed: 'Completada',
  failed: 'Fallida',
  skipped: 'Omitida',
  ok: 'Correcto',
  error: 'Error',
  blocked: 'Bloqueado',
};
const terminationLabel: Record<string, string> = {
  completed: 'Finalización normal',
  max_steps: 'Límite de pasos',
  blocked_state: 'Estado bloqueado',
  handoff: 'Transferencia',
  guardrail: 'Control de seguridad',
  aborted: 'Interrumpida',
  error: 'Error',
};
const metadataLabel: Record<string, string> = {
  topicSlug: 'Tema',
  routingReason: 'Selección',
  promptSource: 'Origen de instrucciones',
  promptVersion: 'Versión',
  provider: 'Proveedor',
  requestedModel: 'Modelo solicitado',
  reportedModel: 'Modelo reportado',
  inputTokens: 'Tokens de entrada',
  outputTokens: 'Tokens de salida',
  totalTokens: 'Tokens totales',
  finishReason: 'Motivo de finalización',
  toolCallsRequestedCount: 'Herramientas solicitadas',
  toolKind: 'Tipo de herramienta',
  internalKey: 'Herramienta interna',
  httpMethod: 'Método HTTP',
  httpStatus: 'Estado HTTP',
  errorCategory: 'Categoría de error',
  rejectionReason: 'Motivo del rechazo',
  toolName: 'Herramienta',
  confirmed: 'Confirmado',
  source: 'Origen',
  before: 'Antes',
  after: 'Después',
  reason: 'Motivo',
  action: 'Acción',
  flowState: 'Flujo',
  attendanceMode: 'Modo de atención',
  botEnabled: 'Bot activo',
  departmentSlug: 'Departamento',
};

function label(labels: Record<string, string>, key: string, fallback: string): string {
  return Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : fallback;
}

function formatValue(value: string | number | boolean): string {
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  return typeof value === 'number' ? numberFormat.format(value) : value;
}

function Metadata({ metadata }: { metadata: TicketTraceStep['metadata'] }) {
  const entries = Object.entries(metadata);
  if (!entries.length) return null;
  return (
    <dl className="mt-1 grid grid-cols-[fit-content(45%)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
      {entries.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="text-muted-foreground">{label(metadataLabel, key, key)}</dt>
          <dd className="[overflow-wrap:anywhere]">
            {typeof value === 'object'
              ? Object.entries(value)
                  .map(
                    ([field, detail]) =>
                      `${label(metadataLabel, field, field)}: ${formatValue(detail)}`,
                  )
                  .join(' · ')
              : formatValue(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function TraceRun({ run }: { run: TicketTraceRun }) {
  const metrics = [
    {
      name: 'Duración',
      value:
        run.totalDurationMs == null ? undefined : `${numberFormat.format(run.totalDurationMs)} ms`,
    },
    {
      name: 'Tokens',
      value: run.totalTokens == null ? undefined : numberFormat.format(run.totalTokens),
    },
    {
      name: 'Entrada',
      value: run.totalInputTokens == null ? undefined : numberFormat.format(run.totalInputTokens),
    },
    {
      name: 'Salida',
      value: run.totalOutputTokens == null ? undefined : numberFormat.format(run.totalOutputTokens),
    },
  ].filter(({ value }) => value !== undefined);

  return (
    <details className="rounded-lg border bg-card px-3 sm:px-4">
      <summary className="min-h-11 cursor-pointer py-3 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring [overflow-wrap:anywhere]">
        <time dateTime={run.createdAt} className="text-sm font-semibold">
          {dateFormat.format(new Date(run.createdAt))}
        </time>
        <span className="ml-2 text-sm text-muted-foreground">
          {label(statusLabel, run.status, 'Estado desconocido')}
        </span>
        <span className="ml-2 text-sm text-muted-foreground">{run.model ?? run.provider}</span>
        {run.terminationCode && (
          <span className="ml-2 text-xs text-muted-foreground">
            {label(terminationLabel, run.terminationCode, 'Motivo no disponible')}
          </span>
        )}
        {metrics.length > 0 && (
          <span className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
            {metrics.map(({ name, value }) => (
              <span key={name}>
                <span className="text-muted-foreground">{name}: </span>
                <span>{value}</span>
              </span>
            ))}
          </span>
        )}
      </summary>
      {run.steps.length ? (
        <ol className="mb-3 space-y-3 border-s ps-3">
          {run.steps.map((step) => (
            <li key={step.id} className="space-y-1 [overflow-wrap:anywhere]">
              <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <span className="text-xs tabular-nums text-muted-foreground">
                  {step.sequenceOrder}.
                </span>
                <span className="font-medium">
                  {label(stepTypeLabel, step.stepType, 'Paso registrado')}
                </span>
                {step.name && <span>{step.name}</span>}
                <span className="text-xs text-muted-foreground">
                  {label(statusLabel, step.status, 'Estado desconocido')}
                </span>
                {step.durationMs != null && (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {numberFormat.format(step.durationMs)} ms
                  </span>
                )}
              </p>
              <Metadata metadata={step.metadata} />
            </li>
          ))}
        </ol>
      ) : (
        <p className="pb-3 text-sm text-muted-foreground">
          No se registraron pasos para esta ejecución.
        </p>
      )}
      {run.stepsTruncated && (
        <p className="pb-3 text-xs text-muted-foreground">Se muestran los primeros 100 pasos.</p>
      )}
    </details>
  );
}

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
        <TraceRun key={run.id} run={run} />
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
