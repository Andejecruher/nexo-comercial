'use client';

import { type FormEvent, useEffect, useId, useState } from 'react';

import type { SaasClient, TenantScope } from './client';

type RequestContext = { api: SaasClient; scope: TenantScope };
type Line = { id: string; name: string };
type Contact = { id: string; name: string; phone: string };
type Status = 'open' | 'in_progress' | 'resolved' | 'closed';
type Summary = {
  id: string;
  contact: Contact;
  status: Status;
  isCanonical: boolean;
  unreadCount: string;
};
type Detail = Summary & {
  attendanceMode: 'bot' | 'human';
  meta: { flowState: string; version: number };
  tickets: { id: string; status: string; priority: string; title?: string }[];
  assignments: { id: string; membershipId: string; endedAt?: string }[];
};
type Message = {
  id: string;
  body: string;
  type: string;
  direction: 'inbound' | 'outbound';
  createdAt: string;
  statuses: { id: string; status: string }[];
  attachments: { id: string; fileName: string; mimeType: string; sizeBytes: string }[];
};
type Page<T> = { items: T[]; total: string; nextCursor?: string };
type Filters = { q?: string; status?: Status; scope?: 'canonical' | 'historical' };
type Reply<T> = {
  scope: TenantScope;
  path: string;
  value?: T;
  failed?: boolean;
};

const linesPath = '/communications/lines';
const statusLabels: Record<Status, string> = {
  open: 'Abierta',
  in_progress: 'En curso',
  resolved: 'Resuelta',
  closed: 'Cerrada',
};
const timeFormat = new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' });

function useReply<T>({ api, scope }: RequestContext, path: string) {
  const [reply, setReply] = useState<Reply<T>>();

  useEffect(() => {
    let discarded = false;
    void api.request<T>(path, {}, scope).then(
      (value) => {
        if (!discarded && !scope.signal.aborted) setReply({ scope, path, value });
      },
      () => {
        if (!discarded && !scope.signal.aborted) setReply({ scope, path, failed: true });
      },
    );
    return () => {
      discarded = true;
    };
  }, [api, scope, path]);

  return reply?.path === path && reply.scope === scope && !scope.signal.aborted ? reply : undefined;
}

function withQuery(path: string, entries: Readonly<Record<string, string | undefined>>) {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(entries)) if (value) query.set(name, value);
  const search = query.toString();
  return search ? path + '?' + search : path;
}

function useCursor() {
  const [history, setHistory] = useState<string[]>([]);
  return {
    value: history.at(-1),
    next: (cursor: string) => setHistory((previous) => [...previous, cursor]),
    canGoBack: history.length > 0,
    back: () => setHistory((previous) => previous.slice(0, -1)),
  };
}

function Loading({ failure, label }: { failure?: boolean; label: string }) {
  return failure ? (
    <p className="saas-error" role="alert">
      No se pudieron consultar los datos. Verifica que aún tengas acceso a la línea.
    </p>
  ) : (
    <p className="saas-muted" role="status">
      {label}
    </p>
  );
}

function Thread({ context, path }: { context: RequestContext; path: string }) {
  const cursor = useCursor();
  const detail = useReply<Detail>(context, path);
  const messages = useReply<Page<Message>>(
    context,
    withQuery(path + '/messages', { cursor: cursor.value }),
  );
  if (!detail?.value) return <Loading failure={detail?.failed} label="Cargando conversación…" />;

  const data = detail.value;
  return (
    <article className="saas-history-thread" aria-label="Conversación seleccionada">
      <div>
        <h3>{data.contact.name || data.contact.phone}</h3>
        <p className="saas-muted">
          {data.contact.phone} · {statusLabels[data.status]} · {data.unreadCount} sin leer
        </p>
        <p className="saas-muted">
          Atención {data.attendanceMode === 'human' ? 'humana' : 'por bot'} · {data.meta.flowState}
        </p>
      </div>
      {data.tickets.length || data.assignments.length ? (
        <details>
          <summary>Tickets y asignaciones</summary>
          <ul className="saas-history-rows">
            {data.tickets.map((ticket) => (
              <li key={ticket.id}>
                {ticket.title || ticket.id} · {ticket.status} · {ticket.priority}
              </li>
            ))}
            {data.assignments.map((assignment) => (
              <li key={assignment.id}>
                {assignment.endedAt ? 'Asignación anterior' : 'Asignación registrada'}:{' '}
                {assignment.membershipId}
              </li>
            ))}
          </ul>
        </details>
      ) : undefined}
      {messages?.value ? (
        <>
          <p className="saas-muted">{messages.value.total} mensajes</p>
          <ol className="saas-history-rows" aria-label="Mensajes, más recientes primero">
            {messages.value.items.map((message) => (
              <li
                key={message.id}
                className="saas-history-message"
                data-direction={message.direction}
              >
                <p className="saas-muted">
                  {message.direction === 'inbound' ? 'Recibido' : 'Saliente'} ·{' '}
                  <time dateTime={message.createdAt}>
                    {timeFormat.format(new Date(message.createdAt))}
                  </time>
                  {message.statuses[0] ? ' · ' + message.statuses[0].status : undefined}
                </p>
                <p className="saas-history-body">{message.body || message.type}</p>
                {message.attachments.length ? (
                  <ul className="saas-history-files" aria-label="Adjuntos sin descarga">
                    {message.attachments.map((file) => (
                      <li key={file.id}>
                        <strong>{file.fileName}</strong> · {file.sizeBytes} bytes
                      </li>
                    ))}
                  </ul>
                ) : undefined}
              </li>
            ))}
          </ol>
          <div className="saas-history-pager">
            {cursor.canGoBack ? (
              <button type="button" onClick={cursor.back}>
                Mensajes más recientes
              </button>
            ) : undefined}
            {messages.value.nextCursor ? (
              <button type="button" onClick={() => cursor.next(messages.value?.nextCursor ?? '')}>
                Mensajes anteriores
              </button>
            ) : undefined}
          </div>
        </>
      ) : (
        <Loading failure={messages?.failed} label="Cargando mensajes…" />
      )}
    </article>
  );
}

function Results({
  context,
  base,
  filters,
}: {
  context: RequestContext;
  base: string;
  filters: Filters;
}) {
  const [selected, setSelected] = useState<string>();
  const cursor = useCursor();
  const page = useReply<Page<Summary>>(
    context,
    withQuery(base, { ...filters, cursor: cursor.value }),
  );
  const picked = page?.value?.items.find(({ id }) => id === selected);
  if (!page?.value) return <Loading failure={page?.failed} label="Cargando conversaciones…" />;

  return (
    <div className="saas-history-grid">
      <div className="saas-history-list">
        <p className="saas-muted">{page.value.total} conversaciones</p>
        {page.value.items.length ? (
          <ul className="saas-history-rows" aria-label="Conversaciones de la línea">
            {page.value.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={selected === item.id}
                  onClick={() => setSelected(item.id)}
                >
                  <strong>{item.contact.name || item.contact.phone}</strong>
                  <span>
                    {statusLabels[item.status]} · {item.unreadCount} sin leer
                  </span>
                  {item.isCanonical ? undefined : <span>Histórica</span>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p>No hay conversaciones para los filtros activos.</p>
        )}
        <div className="saas-history-pager">
          {cursor.canGoBack ? (
            <button
              type="button"
              onClick={() => {
                setSelected(undefined);
                cursor.back();
              }}
            >
              Página anterior
            </button>
          ) : undefined}
          {page.value.nextCursor ? (
            <button
              type="button"
              onClick={() => {
                setSelected(undefined);
                cursor.next(page.value?.nextCursor ?? '');
              }}
            >
              Más conversaciones
            </button>
          ) : undefined}
        </div>
      </div>
      {picked ? (
        <Thread
          key={picked.id}
          context={context}
          path={base + '/' + encodeURIComponent(picked.id)}
        />
      ) : (
        <p className="saas-muted">Selecciona una conversación para consultar sus mensajes.</p>
      )}
    </div>
  );
}

function LineHistory({ context, lineId }: { context: RequestContext; lineId: string }) {
  const [filters, setFilters] = useState<Filters>({});
  const base = linesPath + '/' + encodeURIComponent(lineId) + '/conversations';

  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const status = String(values.get('status') ?? '');
    const scope = String(values.get('scope') ?? '');
    const raw = String(values.get('q') ?? '').trim();
    setFilters({
      q: raw || undefined,
      status: Object.hasOwn(statusLabels, status) ? (status as Status) : undefined,
      scope: scope === 'canonical' || scope === 'historical' ? scope : undefined,
    });
  }

  return (
    <>
      <form className="saas-history-filters" onSubmit={filter}>
        <label>
          Buscar por contacto, teléfono o mensaje
          <input type="search" name="q" maxLength={120} />
        </label>
        <label>
          Estado
          <select name="status">
            <option value="">Todos</option>
            {Object.entries(statusLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Tipo de conversación
          <select name="scope">
            <option value="">Todas</option>
            <option value="canonical">Canónicas</option>
            <option value="historical">Históricas</option>
          </select>
        </label>
        <button type="submit">Aplicar filtros</button>
      </form>
      <Results key={withQuery(base, filters)} context={context} base={base} filters={filters} />
    </>
  );
}

export function ConversationHistory({ api, scope }: RequestContext) {
  const title = useId();
  const [selected, setSelected] = useState<string>();
  const context = { api, scope };
  const lines = useReply<{ items: Line[] }>(context, linesPath);
  const active = lines?.value?.items.find(({ id }) => id === selected) ?? lines?.value?.items[0];

  return (
    <section className="saas-sheet saas-history" aria-labelledby={title}>
      <div className="saas-history-heading">
        <div>
          <p className="saas-kicker">Consulta por línea</p>
          <h2 id={title}>Historial de conversaciones</h2>
        </div>
        <span className="saas-history-badge">Mensajería no disponible</span>
      </div>
      <p className="saas-muted">
        Solo consulta. No se pueden enviar mensajes ni descargar adjuntos.
      </p>
      {!lines?.value ? (
        <Loading failure={lines?.failed} label="Cargando líneas autorizadas…" />
      ) : undefined}
      {lines?.value && !active ? (
        <p>No tienes acceso a ninguna línea activa para consulta.</p>
      ) : undefined}
      {active ? (
        <>
          <label className="saas-history-line">
            Línea de consulta
            <select value={active.id} onChange={(event) => setSelected(event.target.value)}>
              {lines?.value?.items.map((line) => (
                <option key={line.id} value={line.id}>
                  {line.name}
                </option>
              ))}
            </select>
          </label>
          <LineHistory key={scope.epoch + ':' + active.id} context={context} lineId={active.id} />
        </>
      ) : undefined}
    </section>
  );
}
