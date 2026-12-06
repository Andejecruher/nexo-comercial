import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { SaasWorkbench } from '@/features/saas/workbench';
import { SaasClient } from '@/features/saas/client';

const companies = [
  { id: 'company-a', slug: 'a', name: 'Company A' },
  { id: 'company-b', slug: 'b', name: 'Company B' },
];
const modules = [
  { slug: 'whatsapp', contracted: true, available: false },
  { slug: 'communications.history', contracted: true, available: true },
];
const session = {
  sessionId: '35000000-0000-4000-8000-000000000001',
  userId: '35000000-0000-4000-8000-000000000002',
  accessToken: 'test-only-token',
};

function deferred() {
  let finish: (value: Response) => void = () => {};
  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  return { finish: (value: unknown) => finish(Response.json(value)), response };
}

const contact = (name: string) => ({ id: name, name, phone: '529622224466' });
const summary = (label: string) => ({
  id: 'conversation-' + label,
  contact: contact(label),
  status: 'open',
  isCanonical: true,
  unreadCount: '2',
  createdAt: '2026-10-12T12:00:00Z',
  updatedAt: '2026-10-12T12:00:00Z',
});
const page = (label: string) => ({ total: '1', items: [summary(label)] });
const messages = (label: string) => ({
  total: '1',
  items: [
    {
      id: 'message-' + label,
      body: label,
      direction: 'inbound',
      type: 'text',
      createdAt: '2026-10-12T12:00:00Z',
      statuses: [],
      attachments: [
        { id: 'fixture', fileName: 'Seguro.pdf', mimeType: 'application/pdf', sizeBytes: '12' },
      ],
    },
  ],
});

function mockWorkspace(
  history: (path: string, tenant: string) => Response | Promise<Response>,
  simulation = false,
  lines?: (tenant: string) => { id: string; name: string; realtime?: boolean }[] | Response,
) {
  const calls: { path: string; tenant: string; method: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.split('/api/saas')[1];
      const tenant = new Headers(init?.headers).get('X-Tenant-Id') ?? '';
      if (path === '/auth/refresh') return Response.json(session);
      if (path === '/tenants') return Response.json(companies);
      if (path === '/tenant')
        return Response.json({
          ...companies.find(({ id }) => id === tenant),
          permissions: ['communications.history.read'],
          modules,
        });
      if (path === '/communications/lines') {
        calls.push({ path, tenant, method: init?.method ?? 'GET' });
        const selected = lines?.(tenant);
        if (selected instanceof Response) return selected;
        return Response.json({
          operational: false,
          ...(simulation ? { mode: 'simulation' } : {}),
          items:
            selected ??
            (tenant === 'company-a'
              ? [
                  { id: 'line-a1', name: 'Atención A1' },
                  { id: 'line-a2', name: 'Atención A2' },
                ]
              : [{ id: 'line-b1', name: 'Atención B1' }]),
        });
      }
      calls.push({ path, tenant, method: init?.method ?? 'GET' });
      return history(path, tenant);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const selectCompany = async (company: string) =>
  fireEvent.change(await screen.findByLabelText('Empresa activa'), { target: { value: company } });

it('clears the old line immediately and never paints a late line response', async () => {
  const previous = deferred();
  const calls = mockWorkspace((path) => {
    if (path.includes('/line-a1/')) return previous.response;
    if (path.includes('/line-a2/')) return Response.json(page('Cliente de línea A2'));
    throw new Error('Unexpected history fixture path');
  });
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  const lineSelector = await screen.findByLabelText('Línea de consulta');
  await waitFor(() => expect(calls.some(({ path }) => path.includes('/line-a1/'))).toBe(true));
  fireEvent.change(lineSelector, { target: { value: 'line-a2' } });
  expect(screen.queryByText('Cliente de línea A1')).toBeNull();
  await screen.findByText('Cliente de línea A2');
  await act(async () => previous.finish(page('Cliente de línea A1')));
  expect(screen.queryByText('Cliente de línea A1')).toBeNull();
  expect(calls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        tenant: 'company-a',
        path: expect.stringContaining('/line-a2/'),
        method: 'GET',
      }),
    ]),
  );
});

it('clears the old tenant thread, rejects late results and exposes no send or download control', async () => {
  const previous = deferred();
  const calls = mockWorkspace((path, tenant) => {
    const label = tenant === 'company-a' ? 'Primera' : 'Segunda';
    if (path.endsWith('/messages')) {
      return tenant === 'company-a'
        ? previous.response
        : Response.json(messages('Historia actual'));
    }
    if (path.includes('/conversation-'))
      return Response.json({
        ...summary(label),
        meta: { flowState: 'BOT_FLOW', version: 0 },
        attendanceMode: 'bot',
        tickets: [{ id: 'ticket', status: 'OPEN', priority: 'MEDIUM' }],
        assignments: [],
      });
    return Response.json(page(label));
  });
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  fireEvent.click(await screen.findByText('Primera'));
  await waitFor(() =>
    expect(
      calls.some(({ path, tenant }) => path.endsWith('/messages') && tenant === 'company-a'),
    ).toBe(true),
  );
  await selectCompany('company-b');
  expect(screen.queryByText('Primera')).toBeNull();
  fireEvent.click(await screen.findByText('Segunda'));
  await screen.findByText('Historia actual');
  await act(async () => previous.finish(messages('Historia anterior')));
  expect(screen.queryByText('Historia anterior')).toBeNull();
  const inbox = screen.getByRole('region', { name: 'Historial de conversaciones' });
  expect(within(inbox).getByText('Seguro.pdf')).toBeDefined();
  expect(within(inbox).getByText('Mensajería no disponible')).toBeDefined();
  expect(within(inbox).queryByRole('button', { name: /enviar|descargar/i })).toBeNull();
  expect(calls.every(({ method }) => method === 'GET')).toBe(true);
});

it('does not restore a successful simulated send after moving to an unavailable line', async () => {
  const sent = deferred();
  const calls = mockWorkspace((path) => {
    const first = path.includes('line-a1');
    const label = first ? 'Primera' : 'Segunda';
    if (path.endsWith('/simulation/messages')) return sent.response;
    if (path.endsWith('/simulation')) {
      return Response.json({
        mode: 'simulation',
        send: first,
        assign: false,
        realtime: false,
        media: false,
        read: false,
        assignees: [],
        sends: [],
      });
    }
    if (/\/messages(\?|$)/.test(path)) return Response.json(messages(label));
    if (path.includes('/conversation-'))
      return Response.json({
        ...summary(label),
        attendanceMode: 'human',
        meta: { flowState: 'HUMAN_FLOW', version: 1 },
        tickets: [],
        assignments: [],
      });
    return Response.json(page(label));
  }, true);
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  fireEvent.click(await screen.findByRole('button', { name: /Primera/ }));
  const body = await screen.findByLabelText('Mensaje simulado');
  fireEvent.change(body, { target: { value: 'No se envía a Meta' } });
  fireEvent.click(screen.getByRole('button', { name: 'Encolar simulación' }));
  await waitFor(() =>
    expect(
      calls.some(
        ({ path, method }) =>
          path.includes('line-a1') && path.endsWith('/simulation/messages') && method === 'POST',
      ),
    ).toBe(true),
  );

  fireEvent.change(screen.getByLabelText('Línea de consulta'), { target: { value: 'line-a2' } });
  fireEvent.click(await screen.findByRole('button', { name: /Segunda/ }));
  await screen.findByText('El envío simulado no está disponible para esta conversación.');
  await act(async () => sent.finish({ mode: 'simulation', state: 'queued_or_existing' }));
  expect(screen.queryByText('Mensaje encolado en simulación.')).toBeNull();
  expect(screen.queryByLabelText('Mensaje simulado')).toBeNull();
  expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
});

it('refreshes an empty live inbox and hides its old rows until authorization is read again', async () => {
  let update: ((revoked: boolean) => void) | undefined;
  const stop = vi.fn();
  const watch = vi
    .spyOn(SaasClient.prototype, 'watchSimulatedLine')
    .mockImplementation((_scope, _line, callback) => {
      update = callback;
      return stop;
    });
  let rows = { total: '0', items: [] as ReturnType<typeof summary>[] };
  let granted = true;
  const stale = deferred();
  let hold = false;
  mockWorkspace(
    () => (hold ? stale.response : Response.json(rows)),
    true,
    () => (granted ? [{ id: 'line-a1', name: 'Atención A1', realtime: true }] : []),
  );
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  await screen.findByText('No hay conversaciones para los filtros activos.');
  expect(watch).toHaveBeenCalledWith(
    expect.objectContaining({ tenantId: 'company-a' }),
    'line-a1',
    expect.any(Function),
  );
  rows = page('Nueva conversación');
  await act(async () => update?.(false));
  await screen.findByRole('button', { name: /Nueva conversación.*2 sin leer/ });
  hold = true;
  await act(async () => update?.(false));
  granted = false;
  await act(async () => update?.(true));
  expect(screen.queryByText('Nueva conversación')).toBeNull();
  expect(screen.queryByText('Atención A1')).toBeNull();
  await screen.findByText('No tienes acceso a ninguna línea activa para consulta.');
  await act(async () => stale.finish(page('Respuesta anterior')));
  expect(screen.queryByText('Respuesta anterior')).toBeNull();
  expect(stop).toHaveBeenCalled();
});

it('shows a terminal dispatch status on an older message page, without reading the latest-send summary', async () => {
  mockWorkspace((path) => {
    if (path.endsWith('/messages?cursor=anchor')) {
      const older = messages('Mensaje anterior');
      return Response.json({
        ...older,
        items: older.items.map((message) => ({
          ...message,
          direction: 'outbound',
          dispatchState: 'retry_exhausted',
        })),
      });
    }
    if (path.endsWith('/messages'))
      return Response.json({ ...messages('Mensaje reciente'), nextCursor: 'anchor' });
    if (path.endsWith('/simulation'))
      return Response.json({
        mode: 'simulation',
        send: false,
        assign: false,
        read: false,
        realtime: false,
        media: false,
        assignees: [],
        sends: [],
      });
    if (path.includes('/conversation-'))
      return Response.json({
        ...summary('Soporte'),
        meta: { flowState: 'HUMAN_FLOW', version: 1 },
        tickets: [],
        assignments: [],
      });
    return Response.json(page('Soporte'));
  }, true);
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  fireEvent.click(await screen.findByRole('button', { name: /Soporte/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Mensajes anteriores' }));
  await screen.findByText(/Reintentos agotados/);
  expect(screen.queryByText('Mensaje reciente')).toBeNull();
});

it('revalidates a pending visible dispatch until it resolves without a websocket hint', async () => {
  let state = 'queued';
  const calls = mockWorkspace((path) => {
    if (path.endsWith('/messages')) {
      const history = messages('Mensaje simulado');
      return Response.json({
        ...history,
        items: history.items.map((message) => ({
          ...message,
          direction: 'outbound',
          dispatchState: state,
        })),
      });
    }
    if (path.endsWith('/simulation'))
      return Response.json({
        mode: 'simulation',
        send: false,
        assign: false,
        read: false,
        realtime: false,
        media: false,
        assignees: [],
      });
    if (path.includes('/conversation-'))
      return Response.json({
        ...summary('Soporte'),
        meta: { flowState: 'HUMAN_FLOW', version: 1 },
        tickets: [],
        assignments: [],
      });
    return Response.json(page('Soporte'));
  }, true);
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  fireEvent.click(await screen.findByRole('button', { name: /Soporte/ }));
  await screen.findByText(/En cola/);
  state = 'unknown';
  await screen.findByText(/Resultado desconocido/, undefined, { timeout: 4000 });
  expect(calls.filter(({ path }) => path.endsWith('/messages'))).toHaveLength(2);
});

it('recovers AV-01 after a transient lines GET without exposing the old list', async () => {
  let watcher: ((revoked: boolean) => void) | undefined;
  vi.spyOn(SaasClient.prototype, 'watchSimulatedLine').mockImplementation(
    (_scope, _line, callback) => {
      watcher = callback;
      return () => undefined;
    },
  );
  let listed = 'Resumen anterior';
  let failure = false;
  const calls = mockWorkspace(
    () => Response.json(page(listed)),
    true,
    () => {
      if (failure) {
        failure = false;
        return Response.json({ error: 'unavailable' }, { status: 503 });
      }
      return [{ id: 'line-a1', name: 'Atención A1', realtime: true }];
    },
  );
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  await screen.findByRole('button', { name: /Resumen anterior/ });
  expect(watcher).toBeDefined();
  listed = 'Resumen recuperado';
  failure = true;
  await act(async () => watcher?.(true));
  expect(screen.queryByText('Resumen anterior')).toBeNull();
  await screen.findByRole('alert');
  await screen.findByRole('button', { name: /Resumen recuperado/ });
  expect(calls.filter(({ path }) => path === '/communications/lines')).toHaveLength(3);
});

it('does not treat authorization failure after AV-01 as a transient error', async () => {
  let watcher: ((revoked: boolean) => void) | undefined;
  vi.spyOn(SaasClient.prototype, 'watchSimulatedLine').mockImplementation(
    (_scope, _line, callback) => {
      watcher = callback;
      return () => undefined;
    },
  );
  let denied = false;
  const calls = mockWorkspace(
    () => Response.json(page('Resumen privado')),
    true,
    () =>
      denied
        ? Response.json({ error: 'forbidden' }, { status: 403 })
        : [{ id: 'line-a1', name: 'Atención A1', realtime: true }],
  );
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  await screen.findByRole('button', { name: /Resumen privado/ });
  denied = true;
  await act(async () => watcher?.(true));
  await screen.findByRole('alert');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 650)));
  expect(screen.queryByText('Resumen privado')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Volver a consultar' })).toBeNull();
  expect(calls.filter(({ path }) => path === '/communications/lines')).toHaveLength(2);
});

it('stops AV-01 retries and requires a fresh read when the operator asks to recover', async () => {
  let watcher: ((revoked: boolean) => void) | undefined;
  vi.spyOn(SaasClient.prototype, 'watchSimulatedLine').mockImplementation(
    (_scope, _line, callback) => {
      watcher = callback;
      return () => undefined;
    },
  );
  let down = false;
  let label = 'Resumen previo';
  const calls = mockWorkspace(
    () => Response.json(page(label)),
    true,
    () =>
      down
        ? Response.json({ error: 'unavailable' }, { status: 503 })
        : [{ id: 'line-a1', name: 'Atención A1', realtime: true }],
  );
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  await screen.findByRole('button', { name: /Resumen previo/ });
  const reads = () => calls.filter(({ path }) => path === '/communications/lines').length;
  vi.useFakeTimers();
  down = true;
  label = 'Resumen autorizado';
  await act(async () => watcher?.(true));
  for (const delay of [500, 1500, 3500, 30_000])
    await act(async () => vi.advanceTimersByTimeAsync(delay));
  expect(reads()).toBe(5); // original load plus four attempts, then no more
  expect(screen.queryByText('Resumen previo')).toBeNull();
  down = false;
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'Volver a consultar' })),
  );
  expect(reads()).toBe(6);
  expect(screen.getByRole('button', { name: /Resumen autorizado/ })).toBeDefined();
});

it('recovers AV-02 from a transient messages GET and cannot send while status is unavailable or unknown', async () => {
  let reads = 0;
  const calls = mockWorkspace((path) => {
    if (path.endsWith('/messages')) {
      reads++;
      if (reads === 2) return Response.json({ error: 'unavailable' }, { status: 503 });
      const history = messages('Despacho a conciliar');
      return Response.json({
        ...history,
        items: history.items.map((message) => ({
          ...message,
          direction: 'outbound',
          dispatchState: reads === 1 ? 'queued' : 'unknown',
        })),
      });
    }
    if (path.endsWith('/simulation'))
      return Response.json({
        mode: 'simulation',
        send: true,
        assign: false,
        read: false,
        realtime: false,
        media: false,
        assignees: [],
      });
    if (path.includes('/conversation-'))
      return Response.json({
        ...summary('Soporte'),
        meta: { flowState: 'HUMAN_FLOW', version: 1 },
        tickets: [],
        assignments: [],
      });
    return Response.json(page('Soporte'));
  }, true);
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  fireEvent.click(await screen.findByRole('button', { name: /Soporte/ }));
  await screen.findByText(/En cola/);
  await screen.findByRole('alert', undefined, { timeout: 4000 });
  expect(screen.queryByText(/En cola/)).toBeNull();
  const button = screen.getByRole('button', { name: 'Encolar simulación' });
  const form = button.closest('form')!;
  const directSubmit = () => {
    // Supply a payload despite the disabled textarea to exercise the handler guard.
    const input = document.createElement('input');
    input.name = 'body';
    input.value = 'No reenviar';
    form.appendChild(input);
    fireEvent.submit(form);
    input.remove();
  };
  expect(button).toHaveProperty('disabled', true);
  directSubmit();
  await screen.findByText(/Resultado desconocido/, undefined, { timeout: 3000 });
  expect(button).toHaveProperty('disabled', true);
  directSubmit();
  expect(reads).toBe(3);
  expect(calls.every(({ method }) => method === 'GET')).toBe(true);
});
