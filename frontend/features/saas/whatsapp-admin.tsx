'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { SaasRequestError, type SaasClient, type TenantScope } from './client';

type Integration = {
  id: string;
  metaAppId: string;
  name: string;
  enabled: boolean;
  credentialsConfigured: boolean;
  providerValidation: 'not_verified';
};
type Account = { id: string; integrationId: string; wabaId: string };
type Line = {
  id: string;
  accountId: string;
  phoneNumberId: string;
  name: string;
  displayPhone?: string;
  enabled: boolean;
  isDefault: boolean;
};
type Foundation = {
  operational: false;
  quota: { active: string; limit: string };
  integrations: Integration[];
  accounts: Account[];
  lines: Line[];
};

const path = '/whatsapp';
const value = (fields: FormData, name: string) => String(fields.get(name) ?? '');
const optional = (fields: FormData, name: string) => value(fields, name) || undefined;

function message(error: unknown) {
  if (error instanceof SaasRequestError) {
    if (error.status === 400) return 'Revisa los campos del formulario.';
    if (error.status === 403) return 'No tienes permiso para cambiar esta configuración.';
    if (error.status === 404) return 'El recurso no está disponible en esta empresa.';
    if (error.status === 409) return 'El registro ya existe o la operación supera el límite.';
    if (error.status === 503) return 'La gestión de credenciales no está disponible.';
  }
  return 'No se pudo actualizar la configuración.';
}

export function WhatsappAdmin({
  api,
  scope,
  canManage,
  canRotate,
}: {
  api: SaasClient;
  scope: TenantScope;
  canManage: boolean;
  canRotate: boolean;
}) {
  const [data, setData] = useState<Foundation>();
  const [notice, setNotice] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const mutating = useRef(false);

  useEffect(() => {
    let current = true;
    void api.request<Foundation>(path, {}, scope).then(
      (result) => {
        if (current && !scope.signal.aborted) setData(result);
      },
      (error: unknown) => {
        if (current && !scope.signal.aborted) setFailure(message(error));
      },
    );
    return () => {
      current = false;
    };
  }, [api, scope]);

  async function mutate(resource: string, method: string, body: object, form?: HTMLFormElement) {
    if (mutating.current || scope.signal.aborted) return;
    mutating.current = true;
    setBusy(true);
    setNotice(undefined);
    setFailure(undefined);
    try {
      await api.request(resource, { method, body: JSON.stringify(body) }, scope);
      api.gate.assertCurrent(scope);
      form?.reset();
      setNotice('Configuración guardada.');
      try {
        const result = await api.request<Foundation>(path, {}, scope);
        api.gate.assertCurrent(scope);
        setData(result);
      } catch {
        if (!scope.signal.aborted)
          setFailure('El cambio se guardó, pero no se pudo actualizar la vista.');
      }
    } catch (error) {
      if (!scope.signal.aborted) setFailure(message(error));
    } finally {
      mutating.current = false;
      if (!scope.signal.aborted) setBusy(false);
    }
  }

  function submit(
    event: FormEvent<HTMLFormElement>,
    resource: string,
    method: string,
    fields: (data: FormData) => object,
    clear: 'on-submit' | 'on-success' | 'none' = 'none',
  ) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = fields(new FormData(form));
    if (clear === 'on-submit') form.reset();
    if (Object.values(body).every((entry) => entry === undefined)) {
      setNotice(undefined);
      setFailure('Completa al menos un campo.');
      return;
    }
    void mutate(resource, method, body, clear === 'on-success' ? form : undefined);
  }

  return (
    <section className="saas-sheet saas-whatsapp" aria-labelledby="saas-whatsapp-heading">
      <div className="saas-whatsapp-header">
        <div>
          <p className="saas-kicker">Canales de atención</p>
          <h2 id="saas-whatsapp-heading">WhatsApp empresarial</h2>
        </div>
        <span className="saas-chip">Mensajería no disponible</span>
      </div>
      <p className="saas-muted">
        Administra la configuración de tu empresa. Activar una línea no habilita el envío ni la
        recepción de mensajes.
      </p>
      {failure ? (
        <p className="saas-error" role="alert">
          {failure}
        </p>
      ) : undefined}
      {notice ? (
        <p className="saas-notice" role="status">
          {notice}
        </p>
      ) : undefined}
      {!data && !failure ? <p role="status">Cargando configuración…</p> : undefined}
      {data ? (
        <fieldset className="saas-whatsapp-controls" disabled={busy}>
          <legend className="saas-whatsapp-legend">Configuración y capacidad</legend>
          <p className="saas-muted">
            {data.quota.active} de {data.quota.limit} líneas activas
          </p>
          {canManage ? (
            <details className="saas-whatsapp-box">
              <summary>Registrar recursos preasignados</summary>
              <p className="saas-muted">
                Usa únicamente los identificadores autorizados para esta empresa.
              </p>
              <div className="saas-whatsapp-forms">
                <form
                  className="saas-stack"
                  onSubmit={(event) =>
                    submit(
                      event,
                      path + '/integrations',
                      'POST',
                      (form) => ({
                        name: value(form, 'name'),
                        metaAppId: value(form, 'metaAppId'),
                      }),
                      'on-success',
                    )
                  }
                >
                  <h3>Integración</h3>
                  <label>
                    Nombre de la integración
                    <input name="name" maxLength={120} required />
                  </label>
                  <label>
                    ID de la aplicación Meta
                    <input
                      name="metaAppId"
                      inputMode="numeric"
                      pattern="[1-9][0-9]{0,31}"
                      required
                    />
                  </label>
                  <button type="submit">Registrar integración</button>
                </form>
                <form
                  className="saas-stack"
                  onSubmit={(event) =>
                    submit(
                      event,
                      path + '/accounts',
                      'POST',
                      (form) => ({
                        integrationId: value(form, 'integrationId'),
                        wabaId: value(form, 'wabaId'),
                      }),
                      'on-success',
                    )
                  }
                >
                  <h3>Cuenta WABA</h3>
                  <label>
                    Integración
                    <select name="integrationId" required defaultValue="">
                      <option value="" disabled>
                        Seleccionar integración
                      </option>
                      {data.integrations.map((integration) => (
                        <option key={integration.id} value={integration.id}>
                          {integration.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    ID de la cuenta WABA
                    <input name="wabaId" inputMode="numeric" pattern="[1-9][0-9]{0,31}" required />
                  </label>
                  <button type="submit" disabled={data.integrations.length === 0}>
                    Registrar cuenta WABA
                  </button>
                </form>
                <form
                  className="saas-stack"
                  onSubmit={(event) =>
                    submit(
                      event,
                      path + '/lines',
                      'POST',
                      (form) => ({
                        accountId: value(form, 'accountId'),
                        name: value(form, 'name'),
                        phoneNumberId: value(form, 'phoneNumberId'),
                        displayPhone: optional(form, 'displayPhone'),
                      }),
                      'on-success',
                    )
                  }
                >
                  <h3>Línea</h3>
                  <label>
                    Cuenta WABA
                    <select name="accountId" required defaultValue="">
                      <option value="" disabled>
                        Seleccionar cuenta WABA
                      </option>
                      {data.accounts.map((account) => (
                        <option key={account.id} value={account.id}>
                          {account.wabaId}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Nombre de la línea
                    <input name="name" maxLength={120} required />
                  </label>
                  <label>
                    ID del número en Meta
                    <input
                      name="phoneNumberId"
                      inputMode="numeric"
                      pattern="[1-9][0-9]{0,31}"
                      required
                    />
                  </label>
                  <label>
                    Número visible (opcional)
                    <input name="displayPhone" type="tel" maxLength={32} />
                  </label>
                  <button type="submit" disabled={data.accounts.length === 0}>
                    Registrar línea
                  </button>
                </form>
              </div>
            </details>
          ) : undefined}
          <div className="saas-whatsapp-forms">
            <div className="saas-stack">
              <h3>Integraciones</h3>
              <ul className="saas-whatsapp-list">
                {data.integrations.map((item) => (
                  <li key={item.id} className="saas-record">
                    <strong>{item.name}</strong>
                    <p className="saas-muted">Aplicación Meta {item.metaAppId}</p>
                    <p>{item.enabled ? 'Configuración activa' : 'Configuración desactivada'}</p>
                    <p>
                      {item.credentialsConfigured
                        ? 'Credenciales configuradas'
                        : 'Credenciales pendientes'}{' '}
                      · <span>Sin verificar por Meta</span>
                    </p>
                    <p className="saas-muted">
                      WABA:{' '}
                      {data.accounts
                        .filter(({ integrationId }) => integrationId === item.id)
                        .map(({ wabaId }) => wabaId)
                        .join(', ') || 'Sin cuentas'}
                    </p>
                    {canManage ? (
                      <details>
                        <summary>Editar integración</summary>
                        <form
                          className="saas-stack"
                          onSubmit={(event) =>
                            submit(event, path + '/integrations/' + item.id, 'PATCH', (form) => ({
                              name: value(form, 'name'),
                              enabled: value(form, 'enabled') === 'true',
                            }))
                          }
                        >
                          <label>
                            Nombre de la integración
                            <input name="name" defaultValue={item.name} maxLength={120} required />
                          </label>
                          <label>
                            Estado de la integración
                            <select name="enabled" defaultValue={String(item.enabled)}>
                              <option value="true">Activa</option>
                              <option value="false">Desactivada</option>
                            </select>
                          </label>
                          <button type="submit">Guardar integración</button>
                        </form>
                      </details>
                    ) : undefined}
                    {canRotate ? (
                      <details>
                        <summary>Rotar credenciales</summary>
                        <form
                          className="saas-stack"
                          autoComplete="off"
                          onSubmit={(event) =>
                            submit(
                              event,
                              path + '/integrations/' + item.id + '/credentials',
                              'PUT',
                              (form) => ({
                                appSecret: optional(form, 'appSecret'),
                                accessToken: optional(form, 'accessToken'),
                                verifyToken: optional(form, 'verifyToken'),
                              }),
                              'on-submit',
                            )
                          }
                        >
                          <p className="saas-muted">
                            Completa sólo los valores que deseas reemplazar.
                          </p>
                          <label>
                            Secreto de la aplicación
                            <input
                              name="appSecret"
                              type="password"
                              autoComplete="new-password"
                              maxLength={4096}
                            />
                          </label>
                          <label>
                            Token de acceso
                            <input
                              name="accessToken"
                              type="password"
                              autoComplete="new-password"
                              maxLength={4096}
                            />
                          </label>
                          <label>
                            Token de verificación
                            <input
                              name="verifyToken"
                              type="password"
                              autoComplete="new-password"
                              maxLength={4096}
                            />
                          </label>
                          <button type="submit">Guardar credenciales</button>
                        </form>
                      </details>
                    ) : undefined}
                  </li>
                ))}
              </ul>
              {data.integrations.length === 0 ? (
                <p className="saas-muted">No hay integraciones registradas.</p>
              ) : undefined}
            </div>
            <div className="saas-stack">
              <h3>Líneas</h3>
              <ul className="saas-whatsapp-list">
                {data.lines.map((item) => (
                  <li key={item.id} className="saas-record">
                    <strong>{item.name}</strong>
                    <p className="saas-muted">
                      ID {item.phoneNumberId}
                      {item.displayPhone ? ' · ' + item.displayPhone : ''}
                    </p>
                    <p>
                      {item.enabled ? 'Línea activa' : 'Línea desactivada'}
                      {item.isDefault ? ' · Predeterminada' : ''}
                    </p>
                    {canManage ? (
                      <details>
                        <summary>Editar línea</summary>
                        <form
                          className="saas-stack"
                          onSubmit={(event) =>
                            submit(event, path + '/lines/' + item.id, 'PATCH', (form) => ({
                              name: value(form, 'name'),
                              displayPhone: value(form, 'displayPhone'),
                              enabled: value(form, 'enabled') === 'true',
                            }))
                          }
                        >
                          <label>
                            Nombre de la línea
                            <input name="name" defaultValue={item.name} maxLength={120} required />
                          </label>
                          <label>
                            Número visible
                            <input
                              name="displayPhone"
                              type="tel"
                              defaultValue={item.displayPhone ?? ''}
                              maxLength={32}
                            />
                          </label>
                          <label>
                            Estado de la línea
                            <select name="enabled" defaultValue={String(item.enabled)}>
                              <option value="true">Activa</option>
                              <option value="false">Desactivada</option>
                            </select>
                          </label>
                          <button type="submit">Guardar línea</button>
                        </form>
                      </details>
                    ) : undefined}
                    {canManage && item.enabled && !item.isDefault ? (
                      <button
                        className="saas-text-button"
                        type="button"
                        onClick={() =>
                          void mutate(path + '/lines/' + item.id, 'PATCH', { isDefault: true })
                        }
                      >
                        Hacer predeterminada
                      </button>
                    ) : undefined}
                  </li>
                ))}
              </ul>
              {data.lines.length === 0 ? (
                <p className="saas-muted">No hay líneas registradas.</p>
              ) : undefined}
            </div>
          </div>
        </fieldset>
      ) : undefined}
    </section>
  );
}
