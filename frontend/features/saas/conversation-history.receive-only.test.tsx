import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { SaasWorkbench } from '@/features/saas/workbench';
import { SaasClient } from '@/features/saas/client';

const companies = [{ id: 'company-a', slug: 'a', name: 'Company A' }];
const modules = [
  { slug: 'whatsapp', contracted: true, available: false },
  { slug: 'communications.history', contracted: true, available: true },
];
const session = {
  sessionId: '35000000-0000-4000-8000-000000000001',
  userId: '35000000-0000-4000-8000-000000000002',
  accessToken: 'test-only-token',
};

const summary = {
  id: 'conversation-1',
  contact: { id: 'c1', name: 'Cliente', phone: '529622224466' },
  status: 'open',
  isCanonical: true,
  unreadCount: '1',
  createdAt: '2026-10-12T12:00:00Z',
  updatedAt: '2026-10-12T12:00:00Z',
};

function mockWorkspace(lines: () => unknown) {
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
          ...companies[0],
          permissions: ['communications.history.read'],
          modules,
        });
      if (path === '/communications/lines') {
        calls.push({ path, tenant, method: init?.method ?? 'GET' });
        return Response.json(lines());
      }
      calls.push({ path, tenant, method: init?.method ?? 'GET' });
      if (path.includes('/conversations') && path.endsWith('/messages')) {
        return Response.json({
          total: '1',
          items: [
            {
              id: 'm1',
              body: 'Hola',
              direction: 'inbound',
              type: 'text',
              createdAt: '2026-10-12T12:00:00Z',
              statuses: [],
              attachments: [],
            },
          ],
        });
      }
      if (path.includes('/conversation-')) {
        return Response.json({
          ...summary,
          meta: { flowState: 'BOT_FLOW', version: 0 },
          attendanceMode: 'bot',
          tickets: [],
          assignments: [],
        });
      }
      return Response.json({ total: '1', items: [summary] });
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const selectCompany = async (company: string) =>
  fireEvent.change(await screen.findByLabelText('Empresa activa'), { target: { value: company } });

it('discovers authorized receive-only realtime and marks a conversation read without send controls', async () => {
  const watchLine = vi
    .spyOn(SaasClient.prototype, 'watchSimulatedLine')
    .mockImplementation(() => () => undefined);
  const calls = mockWorkspace(() => ({
    mode: 'receive-only',
    items: [{ id: 'line-a1', name: 'Atención A1', realtime: true }],
  }));
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  await screen.findByRole('button', { name: /Cliente/ });
  expect(watchLine).toHaveBeenCalledWith(
    expect.objectContaining({ tenantId: 'company-a' }),
    'line-a1',
    expect.any(Function),
  );

  fireEvent.click(screen.getByRole('button', { name: /Cliente/ }));
  await screen.findByText('Hola');
  const history = screen.getByRole('region', { name: 'Historial de conversaciones' });
  expect(
    within(history).getByText('Solo recepción', { selector: '.saas-history-badge' }),
  ).toBeDefined();
  expect(within(history).queryByRole('button', { name: /enviar|descargar/i })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Marcar como leída' }));
  await waitFor(() =>
    expect(
      calls.some(({ path, method }) => path.endsWith('/simulation/read') && method === 'POST'),
    ).toBe(true),
  );
  expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
});

it('keeps mark-read available when receive-only realtime is not authorized', async () => {
  const watchLine = vi
    .spyOn(SaasClient.prototype, 'watchSimulatedLine')
    .mockImplementation(() => () => undefined);
  const calls = mockWorkspace(() => ({
    mode: 'receive-only',
    items: [{ id: 'line-a1', name: 'Atención A1' }],
  }));
  render(<SaasWorkbench />);
  await selectCompany('company-a');
  await screen.findByRole('button', { name: /Cliente/ });
  expect(watchLine).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: /Cliente/ }));
  await screen.findByText('Hola');
  fireEvent.click(screen.getByRole('button', { name: 'Marcar como leída' }));
  await waitFor(() =>
    expect(
      calls.some(({ path, method }) => path.endsWith('/simulation/read') && method === 'POST'),
    ).toBe(true),
  );
});
