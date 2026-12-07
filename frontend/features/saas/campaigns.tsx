'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';

import { MAX_CSV_BYTES, parseCampaignCsv } from '@/lib/shared/campaign-csv';

import { SaasRequestError, type SaasClient, type TenantScope } from './client';

type Option = { id: string; name: string };
type Template = Option & { body: string; language: string; status: string };
type Summary = Option & {
  purpose: string;
  state: string;
  lineId: string;
  templateId: string;
  scheduledAt?: string;
};
type Page<T> = { items: T[]; nextCursor?: string };
type Detail = Summary &
  Page<{ id: string; phone: string; status: string; receipt?: string }> & {
    metrics: { status: string; total: number }[];
    media?: { name: string; mime: string; bytes: number };
  };
type Action = 'schedule' | 'pause' | 'resume' | 'cancel';

const base = '/whatsapp/campaigns';
const messages: Record<string, string> = {
  conflict: 'La operación entra en conflicto con el estado actual o con la cuota diaria.',
  forbidden: 'La línea o el permiso requerido ya no está disponible.',
  audience_not_found: 'Algún destinatario o etiqueta no pertenece a la empresa activa.',
  invalid_template_parameters: 'Completa los valores de la plantilla.',
  template_not_found: 'Selecciona una plantilla aprobada para esta línea.',
};
const states: Record<string, string> = {
  draft: 'Borrador',
  approved: 'Aprobada',
  disabled: 'Deshabilitada',
  scheduled: 'Programada',
  paused: 'En pausa',
  cancelled: 'Cancelada',
  completed: 'Completada',
  pending: 'Pendiente',
  queued: 'En cola',
  leased: 'En cola',
  sending: 'Enviando',
  retryable: 'Reintento pendiente',
  accepted: 'Aceptado',
  rejected: 'Rechazado',
  unknown: 'Resultado incierto',
  retry_exhausted: 'Reintentos agotados',
  sent: 'Enviado',
  delivered: 'Entregado',
  read: 'Leído',
  failed: 'Fallido',
};

export function Campaigns({
  api,
  scope,
  canManage,
  contacts,
  tags,
}: {
  api: SaasClient;
  scope: TenantScope;
  canManage: boolean;
  contacts: Option[];
  tags: Option[];
}) {
  const [lines, setLines] = useState<Option[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [lineId, setLineId] = useState('');
  const [listed, setListed] = useState<Page<Summary>>({ items: [] });
  const [detail, setDetail] = useState<Detail>();
  const [editing, setEditing] = useState<Summary>();
  const [editingTemplate, setEditingTemplate] = useState<Template>();
  const [templateId, setTemplateId] = useState('');
  const [audience, setAudience] = useState<'contacts' | 'tags' | 'csv'>('contacts');
  const [csv, setCsv] = useState<ReturnType<typeof parseCampaignCsv>>();
  const [templateEditor, setTemplateEditor] = useState(false);
  const [schedule, setSchedule] = useState('');
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  function showError(cause: unknown) {
    if (scope.signal.aborted) return;
    setError(
      cause instanceof SaasRequestError
        ? (messages[cause.code] ?? 'No se pudo completar la operación.')
        : cause instanceof Error
          ? cause.message
          : 'No se pudo completar la operación.',
    );
  }

  const load = useCallback(async () => {
    const [available, campaigns] = await Promise.all([
      api.request<Option[]>(base + '/lines', {}, scope),
      api.request<Page<Summary>>(base, {}, scope),
    ]);
    api.gate.assertCurrent(scope);
    setLines(available);
    setLineId((selected) => selected || available[0]?.id || '');
    setListed(campaigns);
  }, [api, scope]);

  const loadTemplates = useCallback(
    async (line: string, signal?: AbortSignal) => {
      const data = await api.request<Template[]>(
        '/whatsapp/templates?lineId=' + encodeURIComponent(line),
        { signal },
        scope,
      );
      api.gate.assertCurrent(scope);
      if (signal?.aborted) return;
      setTemplates(data);
    },
    [api, scope],
  );

  useEffect(() => {
    void load().catch(() => {
      if (!scope.signal.aborted) setError('No se pudieron cargar las campañas.');
    });
  }, [load, scope]);

  useEffect(() => {
    if (!lineId) return;
    const controller = new AbortController();
    void loadTemplates(lineId, controller.signal).catch(() => {
      if (!controller.signal.aborted && !scope.signal.aborted)
        setError('No se pudieron cargar las plantillas.');
    });
    return () => controller.abort();
  }, [lineId, loadTemplates, scope]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (cause) {
      showError(cause);
    } finally {
      if (!scope.signal.aborted) setBusy(false);
    }
  }

  async function view(id: string, after?: string) {
    const result = await api.request<Detail>(
      base + '/' + id + (after ? '?after=' + after : ''),
      {},
      scope,
    );
    api.gate.assertCurrent(scope);
    setDetail(result);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    await run(async () => {
      const mappings = Object.fromEntries(
        variables.map((name) => [
          name,
          {
            mode: String(data.get('mode.' + name)),
            [data.get('mode.' + name) === 'dynamic' ? 'field' : 'value']: data.get('param.' + name),
          },
        ]),
      );
      const selected =
        audience === 'csv'
          ? { source: audience, phoneColumn: data.get('phoneColumn'), rows: csv?.rows }
          : { source: audience, ids: data.getAll('recipients') };
      const result = await api.request<{ id: string }>(
        editing ? base + '/' + editing.id : base,
        {
          method: editing ? 'PUT' : 'POST',
          headers: { 'Idempotency-Key': key },
          body: JSON.stringify({
            lineId,
            templateId,
            name: data.get('name'),
            purpose: data.get('purpose'),
            mappings,
            audience: selected,
            consentConfirmed: data.has('consent'),
          }),
        },
        scope,
      );
      api.gate.assertCurrent(scope);
      setEditing(undefined);
      setKey(crypto.randomUUID());
      await load();
      await view(result.id);
    });
  }

  function transition(action: Action, id: string) {
    return run(async () => {
      await api.request(
        base + '/' + id + '/transition',
        {
          method: 'POST',
          body: JSON.stringify({
            action,
            scheduledAt:
              schedule && (action === 'schedule' || action === 'resume')
                ? new Date(schedule).toISOString()
                : undefined,
          }),
        },
        scope,
      );
      await load();
      await view(id);
    });
  }

  const variables = [
    ...new Set(
      Array.from(
        (templates.find(({ id }) => id === templateId)?.body ?? '').matchAll(
          /\{\{([a-zA-Z0-9_]+)\}\}/g,
        ),
        ([, name]) => name,
      ),
    ),
  ];

  return (
    <section className="saas-sheet saas-stack" aria-labelledby="saas-campaigns">
      <h2 id="saas-campaigns">Campañas de WhatsApp</h2>
      <p>Simulación local</p>
      {error ? (
        <p role="alert" className="saas-error">
          {error}
        </p>
      ) : undefined}
      <button
        type="button"
        className="saas-outline"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await load();
            if (detail) await view(detail.id);
          })
        }
      >
        Actualizar campañas
      </button>
      {listed.items.length ? (
        <ul className="saas-stack">
          {listed.items.map(({ id, name, state }) => (
            <li key={id}>
              <button
                type="button"
                className="saas-text-button"
                disabled={busy}
                onClick={() => void run(() => view(id))}
              >
                {name}
              </button>{' '}
              · {states[state] ?? state}
            </li>
          ))}
        </ul>
      ) : (
        <p>No hay campañas disponibles.</p>
      )}
      {listed.nextCursor ? (
        <button
          type="button"
          className="saas-outline"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              setListed(
                await api.request<Page<Summary>>(base + '?after=' + listed.nextCursor, {}, scope),
              );
            })
          }
        >
          Siguiente página de campañas
        </button>
      ) : undefined}
      {detail ? (
        <div className="saas-stack">
          <h3>
            {detail.name} · {states[detail.state] ?? detail.state}
          </h3>
          <p>{detail.purpose}</p>
          {detail.media ? <p>Adjunto {detail.media.name}</p> : undefined}
          {canManage && detail.state === 'draft' ? (
            <div className="saas-actions">
              <label>
                Adjunto de campaña
                <input
                  type="file"
                  accept="image/png,image/jpeg,video/mp4,application/pdf"
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    const name = file.name.replace(/[^a-zA-Z0-9. _-]/g, '_').slice(0, 255);
                    void run(async () => {
                      if (file.size > 1024 * 1024) throw new Error('El adjunto supera 1 MB.');
                      await api.request(
                        base + '/' + detail.id + '/media',
                        {
                          method: 'PUT',
                          body: file,
                          headers: { 'Content-Type': file.type, 'X-File-Name': name },
                        },
                        scope,
                      );
                      await view(detail.id);
                    });
                  }}
                />
              </label>
              {detail.media ? (
                <button
                  type="button"
                  className="saas-outline"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api.request(
                        base + '/' + detail.id + '/media',
                        { method: 'DELETE' },
                        scope,
                      );
                      await view(detail.id);
                    })
                  }
                >
                  Quitar adjunto
                </button>
              ) : undefined}
            </div>
          ) : undefined}
          {detail.scheduledAt ? (
            <p>{new Date(detail.scheduledAt).toLocaleString('es-MX')}</p>
          ) : undefined}
          <ul aria-label="Resultados totales">
            {detail.metrics.map(({ status, total }) => (
              <li key={status}>
                {states[status] ?? status} · {total}
              </li>
            ))}
          </ul>
          <ul>
            {detail.items.map(({ id, phone, status, receipt }) => (
              <li key={id}>
                {phone} · {states[status] ?? status}
                {receipt ? ' · ' + (states[receipt] ?? receipt) : ''}
              </li>
            ))}
          </ul>
          {detail.nextCursor ? (
            <button
              type="button"
              className="saas-outline"
              disabled={busy}
              onClick={() => void run(() => view(detail.id, detail.nextCursor))}
            >
              Siguientes destinatarios
            </button>
          ) : undefined}
          {canManage && ['draft', 'scheduled', 'paused'].includes(detail.state) ? (
            <div className="saas-actions">
              {detail.state === 'draft' ? (
                <button
                  type="button"
                  disabled={busy}
                  className="saas-outline"
                  onClick={() => {
                    setEditing(detail);
                    setLineId(detail.lineId);
                    setTemplateId(detail.templateId);
                  }}
                >
                  Editar borrador
                </button>
              ) : undefined}
              {detail.state === 'scheduled' ? (
                <button
                  type="button"
                  disabled={busy}
                  className="saas-outline"
                  onClick={() => void transition('pause', detail.id)}
                >
                  Pausar
                </button>
              ) : (
                <>
                  <label>
                    Fecha y hora de envío
                    <input
                      type="datetime-local"
                      value={schedule}
                      onChange={(event) => setSchedule(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    className="saas-outline"
                    onClick={() =>
                      void transition(detail.state === 'draft' ? 'schedule' : 'resume', detail.id)
                    }
                  >
                    {detail.state === 'draft' ? 'Programar despacho' : 'Reanudar'}
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={busy}
                className="saas-outline"
                onClick={() => void transition('cancel', detail.id)}
              >
                Cancelar campaña
              </button>
            </div>
          ) : undefined}
        </div>
      ) : undefined}
      {canManage && lines.length ? (
        <>
          <label>
            Línea de WhatsApp
            <select
              value={lineId}
              disabled={Boolean(editing) || busy}
              onChange={(event) => {
                setTemplates([]);
                setEditingTemplate(undefined);
                setLineId(event.target.value);
                setTemplateId('');
              }}
            >
              {lines.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="saas-outline"
            disabled={busy}
            onClick={() => {
              setEditingTemplate(undefined);
              setTemplateEditor((shown) => !shown);
            }}
          >
            {templateEditor ? 'Cerrar editor de plantillas' : 'Crear plantilla'}
          </button>
          {templateEditor && lineId ? (
            <form
              className="saas-stack"
              key={editingTemplate?.id ?? 'new-template'}
              onSubmit={(event) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                void run(async () => {
                  await api.request(
                    '/whatsapp/templates' + (editingTemplate ? '/' + editingTemplate.id : ''),
                    {
                      method: editingTemplate ? 'PUT' : 'POST',
                      body: JSON.stringify({
                        lineId,
                        name: data.get('name'),
                        language: data.get('language'),
                        body: data.get('body'),
                        status: data.get('status'),
                      }),
                    },
                    scope,
                  );
                  setTemplateEditor(false);
                  await loadTemplates(lineId);
                });
              }}
            >
              <label>
                Nombre de plantilla
                <input name="name" maxLength={120} required defaultValue={editingTemplate?.name} />
              </label>
              <label>
                Idioma
                <input
                  name="language"
                  maxLength={16}
                  required
                  defaultValue={editingTemplate?.language ?? 'es_MX'}
                />
              </label>
              <label>
                Texto de plantilla
                <textarea
                  name="body"
                  maxLength={1024}
                  required
                  defaultValue={editingTemplate?.body}
                />
              </label>
              <label>
                Estado de plantilla
                <select name="status" defaultValue={editingTemplate?.status ?? 'draft'}>
                  <option value="draft">Borrador</option>
                  <option value="approved">Aprobada</option>
                  <option value="disabled">Deshabilitada</option>
                </select>
              </label>
              <button className="saas-outline" disabled={busy}>
                Guardar plantilla
              </button>
            </form>
          ) : undefined}
          {templates.length ? (
            <ul>
              {templates.map((template) => (
                <li key={template.id}>
                  <button
                    type="button"
                    className="saas-text-button"
                    disabled={busy}
                    onClick={() => {
                      setEditingTemplate(template);
                      setTemplateEditor(true);
                    }}
                  >
                    {template.name} · {states[template.status] ?? template.status}
                  </button>
                </li>
              ))}
            </ul>
          ) : undefined}
          <form
            className="saas-stack"
            onSubmit={(event) => void save(event)}
            key={editing?.id ?? key}
          >
            <h3>{editing ? 'Editar campaña' : 'Nueva campaña'}</h3>
            <label>
              Nombre de campaña
              <input name="name" maxLength={160} required defaultValue={editing?.name} />
            </label>
            <label>
              Propósito
              <textarea name="purpose" maxLength={1000} required defaultValue={editing?.purpose} />
            </label>
            <label>
              Plantilla aprobada
              <select
                value={templateId}
                required
                onChange={(event) => setTemplateId(event.target.value)}
              >
                <option value="">Selecciona una plantilla</option>
                {templates
                  .filter(({ status }) => status === 'approved')
                  .map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Tipo de audiencia
              <select
                value={audience}
                onChange={(event) => {
                  const selected = event.target.value;
                  if (selected === 'contacts' || selected === 'tags' || selected === 'csv')
                    setAudience(selected);
                }}
              >
                <option value="contacts">Contactos</option>
                <option value="tags">Etiquetas</option>
                <option value="csv">Archivo CSV</option>
              </select>
            </label>
            {audience === 'csv' ? (
              <>
                <label>
                  Archivo CSV
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    required
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      setCsv(undefined);
                      if (!file) return;
                      void run(async () => {
                        if (file.size > MAX_CSV_BYTES) throw new Error('El archivo supera 2 MB.');
                        setCsv(parseCampaignCsv(await file.text()));
                      });
                    }}
                  />
                </label>
                <label>
                  Columna de teléfono
                  <select name="phoneColumn" required>
                    {csv?.headers.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <label>
                {audience === 'contacts' ? 'Contactos' : 'Etiquetas'}
                <select key={audience} name="recipients" required multiple>
                  {(audience === 'contacts' ? contacts : tags).map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {variables.map((name) => (
              <fieldset key={name}>
                <legend>Variable {name}</legend>
                <label>
                  Origen
                  <select name={'mode.' + name}>
                    <option value="static">Valor fijo</option>
                    <option value="dynamic">Campo de audiencia</option>
                  </select>
                </label>
                <label>
                  Valor o nombre del campo
                  <input name={'param.' + name} maxLength={200} required />
                </label>
              </fieldset>
            ))}
            <label>
              <input type="checkbox" name="consent" required /> Confirmo el consentimiento de la
              audiencia
            </label>
            <button className="saas-primary" disabled={busy}>
              Guardar borrador
            </button>
            {editing ? (
              <button
                type="button"
                className="saas-outline"
                disabled={busy}
                onClick={() => setEditing(undefined)}
              >
                Cerrar edición
              </button>
            ) : undefined}
          </form>
        </>
      ) : undefined}
    </section>
  );
}
