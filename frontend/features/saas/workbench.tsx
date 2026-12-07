'use client';

import Image from 'next/image';
import { type FormEvent, useEffect, useState } from 'react';

import { TenantBrandingProvider, useTenantBranding } from './branding-provider';
import {
  type Branding,
  type Contact,
  type Page,
  type Tag,
  type TenantDetails,
  type TenantScope,
  type TenantSummary,
  fetchPublicBranding,
  SaasClient,
  SaasRequestError,
  saasUrl,
} from './client';
import { Campaigns } from './campaigns';
import { ConversationHistory } from './conversation-history';
import { logoutStateChannel, logoutStatePrefix } from './logout-state';
import { WhatsappAdmin } from './whatsapp-admin';

const selectionKey = 'nexo-saas-active-company';
const aborted = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

function feedback(error: unknown) {
  if (error instanceof SaasRequestError) {
    if (error.status === 401) return 'La sesión no es válida. Vuelve a iniciar sesión.';
    if (error.status === 403)
      return 'No tienes permisos para realizar esta operación en la empresa activa.';
    if (error.status === 409) return 'El registro ya existe o la operación supera un límite.';
    if (error.status === 400) return 'Revisa los datos ingresados.';
  }
  return 'No se pudo completar la operación.';
}

function storedCompany() {
  try {
    return window.sessionStorage.getItem(selectionKey) ?? undefined;
  } catch {
    return undefined;
  }
}

function rememberCompany(id?: string) {
  try {
    if (id) window.sessionStorage.setItem(selectionKey, id);
    else window.sessionStorage.removeItem(selectionKey);
  } catch {
    /* The current tab can still select a company without storage. */
  }
}

function PublicLogo({ slug, kind }: { slug?: string; kind: 'logo-light' | 'auth-background' }) {
  const branding = useTenantBranding();
  if (!slug || !branding.assetKinds.includes(kind)) return undefined;
  const src =
    saasUrl('/public/branding/' + encodeURIComponent(slug) + '/assets/' + kind) +
    '?v=' +
    encodeURIComponent(branding.version);
  return kind === 'auth-background' ? (
    <Image className="saas-auth-background" unoptimized src={src} fill sizes="100vw" alt="" />
  ) : (
    <Image className="saas-logo" unoptimized src={src} width={100} height={52} alt="" />
  );
}

function SignIn({
  slug,
  onSubmit,
}: {
  slug?: string;
  onSubmit: (email: string, password: string) => Promise<void>;
}) {
  const [branding, setBranding] = useState<Branding>();
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!slug) return;
    const abort = new AbortController();
    void fetchPublicBranding(slug, abort.signal)
      .then((result) => {
        if (!abort.signal.aborted) setBranding(result);
      })
      .catch(() => undefined);
    return () => abort.abort();
  }, [slug]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setFailure(undefined);
    setBusy(true);
    try {
      await onSubmit(String(data.get('email') ?? ''), String(data.get('password') ?? ''));
    } catch (error) {
      if (!aborted(error))
        setFailure(
          error instanceof SaasRequestError && error.status === 401
            ? 'El correo o la contraseña no son correctos.'
            : feedback(error),
        );
    } finally {
      setBusy(false);
    }
  }

  return (
    <TenantBrandingProvider value={branding}>
      <main className="saas-login">
        <PublicLogo slug={slug} kind="auth-background" />
        <div className="saas-sheet saas-signin">
          <PublicLogo slug={slug} kind="logo-light" />
          <p className="saas-kicker">Espacio empresarial</p>
          <h1>{branding?.appName ?? 'Nexo Comercial'}</h1>
          <p className="saas-muted">
            Inicia sesión para seleccionar la empresa en la que quieres trabajar.
          </p>
          <p className="saas-muted">
            Las invitaciones no crean cuentas. Solo pueden aceptarse con una cuenta existente cuyo
            correo se haya verificado por un medio independiente.
          </p>
          <form
            className="saas-stack"
            onSubmit={(event) => {
              void submit(event);
            }}
          >
            <label>
              Correo electrónico
              <input name="email" type="email" autoComplete="username" required />
            </label>
            <label>
              Contraseña
              <input name="password" type="password" autoComplete="current-password" required />
            </label>
            <button type="submit" disabled={busy}>
              {busy ? 'Ingresando…' : 'Iniciar sesión'}
            </button>
            {failure ? (
              <p role="alert" className="saas-error">
                {failure}
              </p>
            ) : undefined}
          </form>
        </div>
      </main>
    </TenantBrandingProvider>
  );
}

interface WorkspaceData {
  tenant: TenantDetails;
  branding?: Branding;
  contacts: Page<Contact>;
  tags: Page<Tag>;
}
const crmAvailable = (tenant: TenantDetails) =>
  tenant.modules.some((module) => module.slug === 'crm' && module.contracted && module.available);
const can = (tenant: TenantDetails, permission: string) => tenant.permissions.includes(permission);
type ContactFilters = { q?: string; tagId?: string };

function contactPath(filters: ContactFilters, cursor?: string): string {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.tagId) params.set('tagId', filters.tagId);
  if (cursor) params.set('cursor', cursor);
  return params.size ? '/contacts?' + params.toString() : '/contacts';
}

async function loadWorkspace(
  api: SaasClient,
  scope: TenantScope,
  filters: ContactFilters = {},
): Promise<WorkspaceData> {
  const tenant = await api.request<TenantDetails>('/tenant', {}, scope);
  const [branding, contacts, tags] = await Promise.all([
    can(tenant, 'branding.read') ? api.request<Branding>('/tenant/branding', {}, scope) : undefined,
    crmAvailable(tenant) && can(tenant, 'contacts.read')
      ? api.request<Page<Contact>>(contactPath(filters), {}, scope)
      : { items: [] },
    crmAvailable(tenant) && can(tenant, 'tags.read')
      ? api.request<Page<Tag>>('/tags', {}, scope)
      : { items: [] },
  ]);
  return { tenant, branding, contacts, tags };
}

function CompanyLogo({ api, scope }: { api: SaasClient; scope: TenantScope }) {
  const brand = useTenantBranding();
  const [image, setImage] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    let url: string | undefined;
    let iconUrl: string | undefined;
    let link: HTMLLinkElement | undefined;
    const logo =
      brand.defaultTheme === 'dark' && brand.assetKinds.includes('logo-dark')
        ? 'logo-dark'
        : 'logo-light';
    if (brand.assetKinds.includes(logo)) {
      void api
        .asset(logo, scope)
        .then((blob) => {
          if (!cancelled && !scope.signal.aborted) {
            url = URL.createObjectURL(blob);
            setImage(url);
          }
        })
        .catch(() => undefined);
    }
    if (brand.assetKinds.includes('favicon')) {
      void api
        .asset('favicon', scope)
        .then((blob) => {
          if (cancelled || scope.signal.aborted) return;
          iconUrl = URL.createObjectURL(blob);
          link = document.createElement('link');
          link.rel = 'icon';
          link.type = 'image/png';
          link.href = iconUrl;
          document.head.append(link);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
      if (iconUrl) URL.revokeObjectURL(iconUrl);
      link?.remove();
    };
  }, [api, scope, brand.version, brand.assetKinds, brand.defaultTheme]);
  return image ? (
    <Image className="saas-logo" unoptimized src={image} alt="" width={76} height={44} />
  ) : undefined;
}

function Ledger({
  data,
  api,
  scope,
  reload,
  onData,
  filters,
  onFilter,
}: {
  data: WorkspaceData;
  api: SaasClient;
  scope: TenantScope;
  reload: () => Promise<void>;
  onData: (data: WorkspaceData) => void;
  filters: ContactFilters;
  onFilter: (filters: ContactFilters) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [editing, setEditing] = useState<Contact>();
  const [editingTag, setEditingTag] = useState<Tag>();
  const writeContacts = can(data.tenant, 'contacts.write');
  const writeTags = can(data.tenant, 'tags.write');
  const readContacts = can(data.tenant, 'contacts.read');
  const readTags = can(data.tenant, 'tags.read');

  async function run(work: () => Promise<void>, message?: string) {
    setSaving(true);
    setFailure(undefined);
    setNotice(undefined);
    try {
      await work();
      api.gate.assertCurrent(scope);
      setNotice(message);
    } catch (error) {
      if (!aborted(error)) setFailure(feedback(error));
    } finally {
      if (!scope.signal.aborted) setSaving(false);
    }
  }

  function submitContact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const email = String(values.get('email') ?? '').trim();
    void run(async () => {
      await api.request(
        editing ? '/contacts/' + editing.id : '/contacts',
        {
          method: editing ? 'PUT' : 'POST',
          body: JSON.stringify({
            name: values.get('name'),
            phone: values.get('phone'),
            email: email || undefined,
          }),
        },
        scope,
      );
      setEditing(undefined);
      form.reset();
      await reload();
    }, 'Contacto guardado.');
  }

  function submitTag(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    void run(async () => {
      await api.request(
        editingTag ? '/tags/' + editingTag.id : '/tags',
        {
          method: editingTag ? 'PUT' : 'POST',
          body: JSON.stringify({ name: values.get('tag'), color: values.get('color') }),
        },
        scope,
      );
      setEditingTag(undefined);
      form.reset();
      await reload();
    }, 'Etiqueta guardada.');
  }

  function tagContact(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    const tag = String(new FormData(event.currentTarget).get('tagId') ?? '');
    if (!tag) return;
    void run(async () => {
      await api.request('/contacts/' + id + '/tags/' + tag, { method: 'PUT' }, scope);
      await reload();
    }, 'Etiqueta asignada.');
  }

  if (!crmAvailable(data.tenant))
    return <p className="saas-sheet">El módulo CRM no está disponible para esta empresa.</p>;

  return (
    <>
      {notice ? (
        <p role="status" className="saas-notice">
          {notice}
        </p>
      ) : undefined}
      {failure ? (
        <p role="alert" className="saas-error">
          {failure}
        </p>
      ) : undefined}
      <div className="saas-ledger" aria-busy={saving}>
        <section className="saas-sheet" aria-labelledby="saas-contact-list">
          <div className="saas-section-heading">
            <div>
              <p className="saas-kicker">CRM / Directorio</p>
              <h2 id="saas-contact-list">Contactos</h2>
            </div>
            {readContacts ? (
              <span className="saas-count">
                {data.contacts.total ?? data.contacts.items.length}
              </span>
            ) : undefined}
          </div>
          {readContacts ? (
            <form
              className="saas-row-actions"
              role="search"
              onSubmit={(event) => {
                event.preventDefault();
                const values = new FormData(event.currentTarget);
                const q = String(values.get('q') ?? '').trim() || undefined;
                const tagId = String(values.get('filterTag') ?? '') || undefined;
                void run(() => onFilter({ q, tagId }));
              }}
            >
              <label>
                Buscar contactos
                <input name="q" type="search" maxLength={100} disabled={saving} />
              </label>
              {readTags ? (
                <label>
                  Etiqueta
                  <select name="filterTag" disabled={saving}>
                    <option value="">Todas</option>
                    {data.tags.items.map((tag) => (
                      <option key={tag.id} value={tag.id}>
                        {tag.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : undefined}
              <button type="submit" disabled={saving}>
                Filtrar
              </button>
            </form>
          ) : undefined}
          {!readContacts ? (
            <p>No tienes permiso para consultar los contactos de esta empresa.</p>
          ) : undefined}
          {readContacts && data.contacts.items.length === 0 ? (
            <p className="saas-muted">
              {filters.q || filters.tagId
                ? 'No hay contactos que coincidan con el filtro.'
                : 'Todavía no hay contactos.'}
            </p>
          ) : undefined}
          <ul className="saas-records">
            {data.contacts.items.map((contact) => (
              <li key={contact.id} className="saas-record">
                <div>
                  <strong>{contact.name || 'Sin nombre'}</strong>
                  <p className="saas-muted">{contact.phone}</p>
                  {contact.email ? <p className="saas-muted">{contact.email}</p> : undefined}
                </div>
                {readTags ? (
                  <ul className="saas-chips" aria-label="Etiquetas del contacto">
                    {contact.tags.map((tag) => (
                      <li key={tag.id}>
                        <span className="saas-chip">{tag.name}</span>
                        {writeTags ? (
                          <button
                            type="button"
                            className="saas-text-button"
                            disabled={saving}
                            aria-label={
                              'Quitar ' + tag.name + ' de ' + (contact.name || contact.phone)
                            }
                            onClick={() => {
                              void run(async () => {
                                await api.request(
                                  '/contacts/' + contact.id + '/tags/' + tag.id,
                                  { method: 'DELETE' },
                                  scope,
                                );
                                await reload();
                              }, 'Etiqueta quitada.');
                            }}
                          >
                            Quitar
                          </button>
                        ) : undefined}
                      </li>
                    ))}
                  </ul>
                ) : undefined}
                {writeTags && data.tags.items.length > 0 ? (
                  <form
                    className="saas-row-actions"
                    onSubmit={(event) => tagContact(event, contact.id)}
                  >
                    <select
                      name="tagId"
                      aria-label={'Etiqueta para ' + (contact.name || contact.phone)}
                      defaultValue=""
                      required
                      disabled={saving}
                    >
                      <option value="" disabled>
                        Elegir etiqueta
                      </option>
                      {data.tags.items.map((tag) => (
                        <option key={tag.id} value={tag.id}>
                          {tag.name}
                        </option>
                      ))}
                    </select>
                    <button type="submit" className="saas-text-button" disabled={saving}>
                      Asignar
                    </button>
                  </form>
                ) : undefined}
                {writeContacts ? (
                  <div className="saas-row-actions">
                    <button
                      type="button"
                      className="saas-text-button"
                      disabled={saving}
                      onClick={() => setEditing(contact)}
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      className="saas-text-button"
                      disabled={saving}
                      onClick={() => {
                        if (!window.confirm('¿Eliminar este contacto?')) return;
                        void run(async () => {
                          await api.request('/contacts/' + contact.id, { method: 'DELETE' }, scope);
                          await reload();
                        }, 'Contacto eliminado.');
                      }}
                    >
                      Eliminar
                    </button>
                  </div>
                ) : undefined}
              </li>
            ))}
          </ul>
          {data.contacts.nextCursor ? (
            <button
              type="button"
              className="saas-text-button"
              disabled={saving}
              onClick={() => {
                void run(async () => {
                  const page = await api.request<Page<Contact>>(
                    contactPath(filters, data.contacts.nextCursor),
                    {},
                    scope,
                  );
                  onData({
                    ...data,
                    contacts: {
                      items: [...data.contacts.items, ...page.items],
                      nextCursor: page.nextCursor,
                      total: page.total,
                    },
                  });
                });
              }}
            >
              Cargar más contactos
            </button>
          ) : undefined}
        </section>
        <aside className="saas-stack">
          {writeContacts ? (
            <section className="saas-sheet" aria-labelledby="saas-contact-editor">
              <p className="saas-kicker">Registro</p>
              <h2 id="saas-contact-editor">{editing ? 'Editar contacto' : 'Nuevo contacto'}</h2>
              <form key={editing?.id ?? 'new'} className="saas-stack" onSubmit={submitContact}>
                <label>
                  Nombre
                  <input name="name" maxLength={200} defaultValue={editing?.name} />
                </label>
                <label>
                  Teléfono
                  <input
                    name="phone"
                    type="tel"
                    autoComplete="tel"
                    maxLength={44}
                    required
                    defaultValue={editing?.phone}
                  />
                </label>
                <label>
                  Correo electrónico
                  <input name="email" type="email" maxLength={320} defaultValue={editing?.email} />
                </label>
                <button type="submit" disabled={saving}>
                  Guardar contacto
                </button>
                {editing ? (
                  <button
                    type="button"
                    className="saas-text-button"
                    onClick={() => setEditing(undefined)}
                  >
                    Cancelar
                  </button>
                ) : undefined}
              </form>
            </section>
          ) : undefined}
          {readTags ? (
            <section className="saas-sheet" aria-labelledby="saas-tags">
              <p className="saas-kicker">Organización</p>
              <h2 id="saas-tags">Etiquetas</h2>
              {data.tags.items.length === 0 ? (
                <p className="saas-muted">Todavía no hay etiquetas.</p>
              ) : undefined}
              <ul className="saas-chips">
                {data.tags.items.map((tag) => (
                  <li key={tag.id}>
                    <span className="saas-chip">{tag.name}</span>
                    {writeTags ? (
                      <>
                        <button
                          type="button"
                          className="saas-text-button"
                          disabled={saving}
                          aria-label={'Editar ' + tag.name}
                          onClick={() => setEditingTag(tag)}
                        >
                          Editar
                        </button>
                        <button
                          type="button"
                          className="saas-text-button"
                          disabled={saving}
                          aria-label={'Eliminar ' + tag.name}
                          onClick={() => {
                            if (!window.confirm('¿Eliminar esta etiqueta y sus asignaciones?'))
                              return;
                            void run(async () => {
                              await api.request('/tags/' + tag.id, { method: 'DELETE' }, scope);
                              await reload();
                            }, 'Etiqueta eliminada.');
                          }}
                        >
                          Eliminar
                        </button>
                      </>
                    ) : undefined}
                  </li>
                ))}
              </ul>
              {data.tags.nextCursor ? (
                <button
                  type="button"
                  className="saas-text-button"
                  disabled={saving}
                  onClick={() => {
                    void run(async () => {
                      const page = await api.request<Page<Tag>>(
                        '/tags?cursor=' + encodeURIComponent(data.tags.nextCursor ?? ''),
                        {},
                        scope,
                      );
                      onData({
                        ...data,
                        tags: {
                          items: [...data.tags.items, ...page.items],
                          nextCursor: page.nextCursor,
                        },
                      });
                    });
                  }}
                >
                  Cargar más etiquetas
                </button>
              ) : undefined}
              {writeTags ? (
                <form key={editingTag?.id ?? 'new'} className="saas-stack" onSubmit={submitTag}>
                  <label>
                    Nombre de la etiqueta
                    <input name="tag" required maxLength={80} defaultValue={editingTag?.name} />
                  </label>
                  <label>
                    Color
                    <input
                      name="color"
                      type="color"
                      defaultValue={editingTag?.color ?? '#374151'}
                    />
                  </label>
                  <button type="submit" disabled={saving}>
                    {editingTag ? 'Guardar etiqueta' : 'Crear etiqueta'}
                  </button>
                  {editingTag ? (
                    <button
                      type="button"
                      className="saas-text-button"
                      onClick={() => setEditingTag(undefined)}
                    >
                      Cancelar
                    </button>
                  ) : undefined}
                </form>
              ) : undefined}
            </section>
          ) : undefined}
        </aside>
      </div>
    </>
  );
}

function CompanyWorkspace({
  api,
  scope,
  companies,
  onSelect,
  onLogout,
}: {
  api: SaasClient;
  scope?: TenantScope;
  companies: TenantSummary[];
  onSelect: (id: string) => void;
  onLogout: () => void;
}) {
  const [data, setData] = useState<WorkspaceData>();
  const [filters, setFilters] = useState<ContactFilters>({});
  const [failure, setFailure] = useState<string>();
  useEffect(() => {
    if (!scope) return;
    let cancelled = false;
    void loadWorkspace(api, scope)
      .then((result) => {
        if (!cancelled && !scope.signal.aborted) setData(result);
      })
      .catch((error: unknown) => {
        if (!cancelled && !scope.signal.aborted && !aborted(error)) setFailure(feedback(error));
      });
    return () => {
      cancelled = true;
    };
  }, [api, scope]);

  return (
    <TenantBrandingProvider value={data?.branding}>
      <header className="saas-masthead">
        <div className="saas-wrap saas-masthead-content">
          {scope && data?.branding ? <CompanyLogo api={api} scope={scope} /> : undefined}
          <div className="saas-title">
            {data?.branding?.hideNexoBrand ? undefined : (
              <p className="saas-kicker">Nexo Comercial</p>
            )}
            <h1>
              {data?.branding?.appName ??
                companies.find((company) => company.id === scope?.tenantId)?.name ??
                'Espacio empresarial'}
            </h1>
          </div>
          <div className="saas-company-controls">
            <label>
              Empresa activa
              <select
                value={scope?.tenantId ?? ''}
                onChange={(event) => onSelect(event.target.value)}
              >
                <option value="" disabled>
                  Seleccionar empresa
                </option>
                {companies.map((company) => (
                  <option key={company.id} value={company.id}>
                    {company.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="saas-outline" onClick={onLogout}>
              Cerrar sesión
            </button>
          </div>
        </div>
      </header>
      <main className="saas-wrap saas-content">
        {companies.length === 0 ? (
          <p className="saas-sheet">No tienes membresías activas en ninguna empresa.</p>
        ) : undefined}
        {failure ? (
          <p role="alert" className="saas-error">
            {failure}
          </p>
        ) : undefined}
        {scope && !data && !failure ? (
          <p className="saas-sheet" role="status">
            Cargando datos de la empresa…
          </p>
        ) : undefined}
        {scope && data ? (
          <Ledger
            data={data}
            api={api}
            scope={scope}
            onData={setData}
            filters={filters}
            onFilter={async (next) => {
              const contacts = await api.request<Page<Contact>>(contactPath(next), {}, scope);
              api.gate.assertCurrent(scope);
              setFilters(next);
              setData({ ...data, contacts });
            }}
            reload={async () => {
              const result = await loadWorkspace(api, scope, filters);
              api.gate.assertCurrent(scope);
              setData(result);
            }}
          />
        ) : undefined}
        {scope &&
        data &&
        can(data.tenant, 'communications.history.read') &&
        data.tenant.modules.some(({ slug, contracted }) => slug === 'whatsapp' && contracted) &&
        data.tenant.modules.some(
          ({ slug, contracted, available }) =>
            slug === 'communications.history' && contracted && available,
        ) ? (
          <ConversationHistory api={api} scope={scope} />
        ) : undefined}
        {scope && data && can(data.tenant, 'campaigns.read') ? (
          <Campaigns
            key={scope.tenantId}
            api={api}
            scope={scope}
            canManage={can(data.tenant, 'campaigns.manage')}
            contacts={data.contacts.items.map(({ id, name, phone }) => ({
              id,
              name: name || phone,
            }))}
            tags={data.tags.items}
          />
        ) : undefined}
        {scope &&
        data &&
        can(data.tenant, 'whatsapp.read') &&
        data.tenant.modules.some(({ slug, contracted }) => slug === 'whatsapp' && contracted) &&
        data.tenant.modules.some(
          ({ slug, contracted, available }) =>
            slug === 'whatsapp.foundation' && contracted && available,
        ) ? (
          <WhatsappAdmin
            api={api}
            scope={scope}
            canManage={can(data.tenant, 'whatsapp.manage')}
            canRotate={can(data.tenant, 'whatsapp.credentials.rotate')}
          />
        ) : undefined}
      </main>
    </TenantBrandingProvider>
  );
}

export function SaasWorkbench({ slug }: { slug?: string }) {
  const [companies, setCompanies] = useState<TenantSummary[]>();
  const [scope, setScope] = useState<TenantScope>();
  const [loading, setLoading] = useState(true);
  const [logoutError, setLogoutError] = useState<string>();
  const [logoutStatus, setLogoutStatus] = useState<'pending' | 'failed'>();
  const [api] = useState(
    () =>
      new SaasClient((revocationPending) => {
        setCompanies(undefined);
        setScope(undefined);
        rememberCompany();
        if (revocationPending) setLogoutStatus((state) => state ?? 'failed');
        else setLogoutError('La sesión de esta pestaña cambió. Vuelve a iniciar sesión.');
      }),
  );

  function closeSession() {
    setCompanies(undefined);
    setScope(undefined);
    rememberCompany();
    setLogoutError(undefined);
    setLogoutStatus('pending');
    void api.logout().then(
      () => setLogoutStatus(api.observeLogout() ? 'failed' : undefined),
      () => setLogoutStatus('failed'),
    );
  }

  function establish(items: TenantSummary[]) {
    setCompanies(items);
    const saved = storedCompany();
    const selected =
      items.find((item) => item.id === saved) ??
      items.find((item) => item.slug === slug) ??
      items[0];
    setScope(api.gate.select(selected?.id));
  }

  useEffect(() => {
    let cancelled = false;
    const onLogoutStateChanged = () => {
      const waiting = api.observeLogout();
      setLogoutStatus((status) => (status === 'pending' ? status : waiting ? 'failed' : undefined));
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(logoutStatePrefix)) onLogoutStateChanged();
    };
    let channel: BroadcastChannel | undefined;
    try {
      channel = new BroadcastChannel(logoutStateChannel);
      channel.onmessage = onLogoutStateChanged;
    } catch {
      // Requests re-check persistence even if cross-tab broadcasts are unavailable.
    }
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', onLogoutStateChanged);
    void api
      .restore()
      .then((items) => {
        if (!cancelled) establish(items);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) {
          if (api.observeLogout()) setLogoutStatus('failed');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
      channel?.close();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', onLogoutStateChanged);
    };
    // Authentication is restored once for the workbench instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  if (loading)
    return (
      <main className="saas-workspace saas-login" role="status">
        Cargando sesión…
      </main>
    );
  if (logoutStatus)
    return (
      <TenantBrandingProvider>
        <main className="saas-login">
          <section className="saas-sheet saas-signin saas-stack" aria-labelledby="logout-title">
            <h1 id="logout-title">Cierre de sesión</h1>
            {logoutStatus === 'pending' ? (
              <p role="status">Confirmando la revocación. El acceso local está bloqueado.</p>
            ) : (
              <>
                <p role="alert" className="saas-error">
                  No se pudo confirmar el cierre de sesión. El acceso local está bloqueado.
                  Reintenta para completar la revocación.
                </p>
                <button type="button" onClick={closeSession}>
                  Reintentar cierre de sesión
                </button>
              </>
            )}
          </section>
        </main>
      </TenantBrandingProvider>
    );
  if (!companies)
    return (
      <>
        {logoutError ? (
          <p role="alert" className="saas-error">
            {logoutError}
          </p>
        ) : undefined}
        <SignIn
          key={slug}
          slug={slug}
          onSubmit={async (email, password) => {
            establish(await api.login(email, password));
          }}
        />
      </>
    );
  return (
    <CompanyWorkspace
      key={scope?.epoch ?? 'none'}
      api={api}
      scope={scope}
      companies={companies}
      onSelect={(id) => {
        if (!companies.some((company) => company.id === id)) return;
        rememberCompany(id);
        setScope(api.gate.select(id));
      }}
      onLogout={closeSession}
    />
  );
}
