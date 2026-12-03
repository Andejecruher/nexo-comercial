import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { SaasWorkbench } from '@/features/saas/workbench';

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

function mockWorkspace(history: (path: string, tenant: string) => Response | Promise<Response>) {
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
      if (path === '/communications/lines')
        return Response.json({
          operational: false,
          items:
            tenant === 'company-a'
              ? [
                  { id: 'line-a1', name: 'Atención A1' },
                  { id: 'line-a2', name: 'Atención A2' },
                ]
              : [{ id: 'line-b1', name: 'Atención B1' }],
        });
      calls.push({ path, tenant, method: init?.method ?? 'GET' });
      return history(path, tenant);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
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
