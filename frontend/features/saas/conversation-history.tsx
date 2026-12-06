'use client';

import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';

import { SaasRequestError, type SaasClient, type TenantScope } from './client';

type RequestContext = {
  api: SaasClient;
  scope: TenantScope;
  simulation?: boolean;
  receiveOnly?: boolean;
};
type Simulation = {
  mode: 'simulation';
  send: boolean;
  assign: boolean;
  read: boolean;
  realtime: boolean;
  media: boolean;
  assignees: { id: string; label: string }[];
};
const dispatchLabels: Record<string, string> = {
  queued: 'En cola',
  leased: 'En cola',
  sending: 'Procesando',
  retryable: 'Reintento pendiente',
  accepted: 'Aceptado en simulación',
  rejected: 'Rechazado',
  retry_exhausted: 'Reintentos agotados',
  unknown: 'Resultado desconocido',
  cancelled: 'Cancelado',
};
const activeDispatchStates = new Set(['queued', 'leased', 'sending', 'retryable']);
const receiptRank: Record<string, number> = { sent: 1, failed: 2, delivered: 3, read: 4 };
const receiptLabels: Record<string, string> = {
  sent: 'Enviado en simulación',
  failed: 'Falló',
  delivered: 'Entregado en simulación',
  read: 'Leído en simulación',
};
type Line = { id: string; name: string; realtime?: boolean };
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
  dispatchState?: string;
  statuses: { id: string; status: string }[];
  attachments: {
    id: string;
    fileName: string;
    mimeType: string;
    sizeBytes: string;
    downloadAvailable?: boolean;
  }[];
};
type Page<T> = { items: T[]; total: string; nextCursor?: string };
type Filters = { q?: string; status?: Status; scope?: 'canonical' | 'historical' };
type Reply<T> = {
  scope: TenantScope;
  path: string;
  value?: T;
  failed?: boolean;
  securityRevision?: number;
  revision: number;
  reload: number;
  retrying?: boolean;
  canRetry?: boolean;
};

const linesPath = '/communications/lines';
const readRetryDelaysMs = [500, 1_500, 3_500];
const readDeadlineMs = 8_000;
const statusLabels: Record<Status, string> = {
  open: 'Abierta',
  in_progress: 'En curso',
  resolved: 'Resuelta',
  closed: 'Cerrada',
};
const timeFormat = new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' });

function isTransientReadFailure(error: unknown) {
  if (error instanceof SaasRequestError) return [408, 500, 502, 503, 504].includes(error.status);
  return (
    error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError')
  );
}

function useReply<T>(
  { api, scope }: RequestContext,
  path: string,
  revision = 0,
  enabled = true,
  securityRevision = 0,
  recover = false,
) {
  const [reply, setReply] = useState<Reply<T>>();
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const local = new AbortController();
    const token = { scope, path, revision, securityRevision, reload };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const current = () => !local.signal.aborted && !scope.signal.aborted;
    const read = (attempt: number) => {
      if (!current()) return;
      const signal = recover
        ? AbortSignal.any([local.signal, AbortSignal.timeout(readDeadlineMs)])
        : local.signal;
      let settled = false;
      // A read can also be waiting on the client's shared session refresh rather
      // than fetch itself. The timeout retires that read's authority either way.
      const onAbort = () => fail(signal.reason);
      const settle = () => {
        if (settled) return false;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        return current();
      };
      function fail(error: unknown) {
        if (!settle()) return;
        const transient = recover && isTransientReadFailure(error);
        const delay = transient ? readRetryDelaysMs[attempt] : undefined;
        const retrying = delay !== undefined;
        setReply({ ...token, failed: true, retrying, canRetry: transient && !retrying });
        if (retrying) timer = setTimeout(() => read(attempt + 1), delay);
      }
      if (recover) signal.addEventListener('abort', onAbort, { once: true });
      void api.request<T>(path, { signal }, scope).then((value) => {
        if (signal.aborted) fail(signal.reason);
        else if (settle()) setReply({ ...token, value });
      }, fail);
    };
    read(0);
    return () => {
      local.abort();
      clearTimeout(timer);
    };
  }, [api, scope, path, revision, enabled, securityRevision, recover, reload]);

  return enabled &&
    reply?.path === path &&
    reply.scope === scope &&
    !scope.signal.aborted &&
    reply.securityRevision === securityRevision &&
    (!recover || (reply.revision === revision && reply.reload === reload))
    ? {
        ...reply,
        retry: reply.canRetry ? () => setReload((previous) => previous + 1) : undefined,
      }
    : undefined;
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

function Loading({
  failure,
  retrying,
  retry,
  label,
}: {
  failure?: boolean;
  retrying?: boolean;
  retry?: () => void;
  label: string;
}) {
  return failure ? (
    <div>
      <p className="saas-error" role="alert">
        {retrying
          ? 'Consulta interrumpida. Se volverá a verificar el acceso y el estado.'
          : 'No se pudieron consultar los datos. Verifica que aún tengas acceso a la línea.'}
      </p>
      {retry ? (
        <button type="button" onClick={retry}>
          Volver a consultar
        </button>
      ) : undefined}
    </div>
  ) : (
    <p className="saas-muted" role="status">
      {label}
    </p>
  );
}

function Thread({
  context,
  path,
  lineRevision,
  onChanged,
}: {
  context: RequestContext;
  path: string;
  lineRevision: number;
  onChanged: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [dispatchRevision, setDispatchRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | undefined>(undefined);
  const mutating = useRef(false);
  const pending = useRef<{ body: string; key: string } | undefined>(undefined);
  const cursor = useCursor();
  const totalRevision = revision + lineRevision;
  const detail = useReply<Detail>(context, path, totalRevision);
  const messages = useReply<Page<Message>>(
    context,
    withQuery(path + '/messages', { cursor: cursor.value }),
    totalRevision + dispatchRevision,
    true,
    0,
    context.simulation === true,
  );
  const simulation = useReply<Simulation>(
    context,
    path + '/simulation',
    totalRevision,
    context.simulation === true,
  );
  const capabilities = simulation?.value;
  const dispatchPending = messages?.value?.items.some(({ dispatchState }) =>
    activeDispatchStates.has(dispatchState ?? ''),
  );
  const dispatchUnknown = messages?.value?.items.some(
    ({ dispatchState }) => dispatchState === 'unknown',
  );
  // Do not decide that a resend is safe from stale history, an older page or a receipt hint.
  const sendPaused =
    !messages?.value || cursor.value !== undefined || dispatchPending || dispatchUnknown;
  const { api, scope } = context;

  useEffect(() => {
    const controller = new AbortController();
    current.current = controller;
    return () => controller.abort();
  }, [path, scope]);

  useEffect(() => {
    if (!dispatchPending) return;
    // Reaping or cancelling a dispatch can avoid a conversation write. Follow
    // the authoritative visible page until its pending jobs reach a terminal state.
    const timer = setTimeout(() => setDispatchRevision((previous) => previous + 1), 2500);
    return () => clearTimeout(timer);
  }, [dispatchPending, messages?.value]);

  const changed = useCallback(() => {
    setRevision((previous) => previous + 1);
    onChanged();
  }, [onChanged]);

  async function mutate(
    action: string,
    method: string,
    message: string,
    content?: object,
    key?: string,
    onSuccess?: () => void,
  ) {
    const controller = current.current;
    if (!controller || controller.signal.aborted || scope.signal.aborted || mutating.current)
      return;
    mutating.current = true;
    setFailure('');
    setNotice('');
    setBusy(true);
    try {
      await api.request(
        path + '/simulation/' + action,
        {
          method,
          signal: controller.signal,
          headers: key ? { 'Idempotency-Key': key } : undefined,
          body: content ? JSON.stringify(content) : undefined,
        },
        scope,
      );
      if (!controller.signal.aborted && !scope.signal.aborted) {
        onSuccess?.();
        setNotice(message);
        changed();
      }
    } catch {
      if (!controller.signal.aborted && !scope.signal.aborted)
        setFailure('No se pudo completar la operación simulada.');
    } finally {
      if (!controller.signal.aborted && !scope.signal.aborted) {
        mutating.current = false;
        setBusy(false);
      }
    }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = String(new FormData(form).get('body') ?? '').trim();
    if (!capabilities?.send || !body || sendPaused || mutating.current) return;
    const saved =
      pending.current?.body === body ? pending.current : { body, key: crypto.randomUUID() };
    pending.current = saved;
    void mutate('messages', 'POST', 'Mensaje encolado en simulación.', { body }, saved.key, () => {
      pending.current = undefined;
      form.reset();
    });
  }

  async function download(messageId: string, fileId: string, fileName: string) {
    const controller = current.current;
    if (!controller || !capabilities?.media) return;
    setFailure('');
    try {
      const file = await api.simulatedAttachment(
        path +
          '/simulation/messages/' +
          encodeURIComponent(messageId) +
          '/attachments/' +
          encodeURIComponent(fileId),
        scope,
        controller.signal,
      );
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (!controller.signal.aborted && !scope.signal.aborted)
        setFailure('No se pudo descargar el adjunto de simulación.');
    }
  }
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
            {messages.value.items.map((message) => {
              const state = message.dispatchState;
              const receipt = message.statuses.reduce<string | undefined>(
                (best, item) =>
                  (receiptRank[item.status] ?? 0) > (receiptRank[best ?? ''] ?? 0)
                    ? item.status
                    : best,
                undefined,
              );
              return (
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
                    {state
                      ? ' · ' +
                        (state !== 'unknown' && receipt && receiptLabels[receipt]
                          ? receiptLabels[receipt]
                          : (dispatchLabels[state] ?? state))
                      : message.statuses[0]
                        ? ' · ' + message.statuses[0].status
                        : undefined}
                  </p>
                  <p className="saas-history-body">{message.body || message.type}</p>
                  {message.attachments.length ? (
                    <ul
                      className="saas-history-files"
                      aria-label={capabilities?.media ? 'Adjuntos' : 'Adjuntos sin descarga'}
                    >
                      {message.attachments.map((file) => (
                        <li key={file.id}>
                          <strong>{file.fileName}</strong> · {file.sizeBytes} bytes
                          {capabilities?.media && file.downloadAvailable ? (
                            <button
                              type="button"
                              onClick={() => void download(message.id, file.id, file.fileName)}
                            >
                              Descargar adjunto
                            </button>
                          ) : undefined}
                        </li>
                      ))}
                    </ul>
                  ) : undefined}
                </li>
              );
            })}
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
        <Loading
          failure={messages?.failed}
          retrying={messages?.retrying}
          retry={messages?.retry}
          label="Cargando mensajes…"
        />
      )}
      {context.simulation ? (
        <section className="saas-history-actions" aria-label="Atención humana en simulación">
          <h4>Atención humana · Simulación</h4>
          <p className="saas-muted">Ninguna acción envía mensajes reales a Meta.</p>
          {capabilities?.send ? (
            <form onSubmit={send}>
              <label>
                Mensaje simulado
                <textarea
                  name="body"
                  rows={3}
                  maxLength={4096}
                  required
                  disabled={busy || sendPaused}
                />
              </label>
              <button type="submit" disabled={busy || sendPaused}>
                Encolar simulación
              </button>
              {sendPaused ? (
                <p className="saas-muted" role="status">
                  Envío pausado. Consulta los mensajes recientes y verifica el estado del despacho.
                </p>
              ) : undefined}
            </form>
          ) : (
            <p className="saas-muted">
              El envío simulado no está disponible para esta conversación.
            </p>
          )}
          {capabilities?.assign && capabilities.assignees.length ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const membershipId = String(new FormData(event.currentTarget).get('member') ?? '');
                if (membershipId)
                  void mutate('assignment', 'PUT', 'Asignación registrada.', { membershipId });
              }}
            >
              <label>
                Persona asignada
                <select name="member" required disabled={busy}>
                  <option value="">Seleccionar persona</option>
                  {capabilities.assignees.map(({ id, label }) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" disabled={busy}>
                Asignar conversación
              </button>
            </form>
          ) : undefined}
          {capabilities?.read ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void mutate('read', 'POST', 'Conversación marcada como leída.')}
            >
              Marcar como leída
            </button>
          ) : undefined}
          {notice ? <p role="status">{notice}</p> : undefined}
          {failure ? (
            <p className="saas-error" role="alert">
              {failure}
            </p>
          ) : undefined}
        </section>
      ) : context.receiveOnly ? (
        <section className="saas-history-actions" aria-label="Recepción de mensajes">
          <h4>Solo recepción</h4>
          <p className="saas-muted">Ninguna acción envía mensajes reales a Meta.</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void mutate('read', 'POST', 'Conversación marcada como leída.')}
          >
            Marcar como leída
          </button>
          {notice ? <p role="status">{notice}</p> : undefined}
          {failure ? (
            <p className="saas-error" role="alert">
              {failure}
            </p>
          ) : undefined}
        </section>
      ) : undefined}
    </article>
  );
}

function Results({
  context,
  base,
  filters,
  lineRevision,
}: {
  context: RequestContext;
  base: string;
  filters: Filters;
  lineRevision: number;
}) {
  const [selected, setSelected] = useState<string>();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((current) => current + 1), []);
  const cursor = useCursor();
  const page = useReply<Page<Summary>>(
    context,
    withQuery(base, { ...filters, cursor: cursor.value }),
    revision + lineRevision,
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
          lineRevision={lineRevision}
          onChanged={refresh}
          path={base + '/' + encodeURIComponent(picked.id)}
        />
      ) : (
        <p className="saas-muted">Selecciona una conversación para consultar sus mensajes.</p>
      )}
    </div>
  );
}

function LineHistory({
  context,
  lineId,
  lineRevision,
}: {
  context: RequestContext;
  lineId: string;
  lineRevision: number;
}) {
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
      <Results
        key={withQuery(base, filters)}
        context={context}
        base={base}
        filters={filters}
        lineRevision={lineRevision}
      />
    </>
  );
}

export function ConversationHistory({ api, scope }: RequestContext) {
  const title = useId();
  const [selected, setSelected] = useState<string>();
  const [securityRevision, setSecurityRevision] = useState(0);
  const [lineRevision, setLineRevision] = useState(0);
  const retry = useRef<{ scope: TenantScope; lineId: string; delay: number } | undefined>(
    undefined,
  );
  const context = { api, scope };
  const lines = useReply<{ items: Line[]; mode?: 'simulation' | 'receive-only' }>(
    context,
    linesPath,
    0,
    true,
    securityRevision,
    true,
  );
  const simulation = lines?.value?.mode === 'simulation';
  const receiveOnly = lines?.value?.mode === 'receive-only';
  const active = lines?.value?.items.find(({ id }) => id === selected) ?? lines?.value?.items[0];
  const activeLineId = active?.id;
  const realtime = active?.realtime === true && (simulation || receiveOnly);

  useEffect(() => {
    if (!activeLineId || !realtime) return;
    let current = true;
    let stop: (() => void) | undefined;
    const previous = retry.current;
    const delay =
      previous?.scope === scope && previous.lineId === activeLineId ? previous.delay : 0;
    const start = () => {
      stop = api.watchSimulatedLine(scope, activeLineId, (revoked) => {
        if (!current || scope.signal.aborted) return;
        if (!revoked) {
          retry.current = undefined;
          setLineRevision((revision) => revision + 1);
          return;
        }
        retry.current = {
          scope,
          lineId: activeLineId,
          delay: Math.min(Math.max(delay * 2, 1000), 30_000),
        };
        // This removes both the old lines and their descendant history while
        // HTTP checks the grant again. Any stale reply belongs to an old revision.
        setSecurityRevision((revision) => revision + 1);
      });
    };
    const timer = delay ? setTimeout(start, delay) : undefined;
    if (timer === undefined) start();
    return () => {
      current = false;
      clearTimeout(timer);
      stop?.();
    };
  }, [activeLineId, realtime, api, scope, securityRevision]);

  return (
    <section className="saas-sheet saas-history" aria-labelledby={title}>
      <div className="saas-history-heading">
        <div>
          <p className="saas-kicker">Consulta por línea</p>
          <h2 id={title}>Historial de conversaciones</h2>
        </div>
        <span className="saas-history-badge">
          {simulation ? 'Simulación' : receiveOnly ? 'Solo recepción' : 'Mensajería no disponible'}
        </span>
      </div>
      <p className="saas-muted">
        {simulation
          ? 'Las operaciones simuladas dependen de la autorización y la disponibilidad de la línea.'
          : receiveOnly
            ? 'Solo recepción. No se pueden enviar mensajes ni descargar adjuntos.'
            : 'Solo consulta. No se pueden enviar mensajes ni descargar adjuntos.'}
      </p>
      {!lines?.value ? (
        <Loading
          failure={lines?.failed}
          retrying={lines?.retrying}
          retry={lines?.retry}
          label="Cargando líneas autorizadas…"
        />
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
          <LineHistory
            key={scope.epoch + ':' + active.id}
            context={{ ...context, simulation, receiveOnly }}
            lineId={active.id}
            lineRevision={lineRevision}
          />
        </>
      ) : undefined}
    </section>
  );
}
