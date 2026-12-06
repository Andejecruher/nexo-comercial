import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { SaasWorkbench } from '@/features/saas/workbench';

const tenants = [
  { id: 'company-a', slug: 'a', name: 'Company A' },
  { id: 'company-b', slug: 'b', name: 'Company B' },
];
const modules = [
  { slug: 'whatsapp', contracted: true, available: false },
  { slug: 'whatsapp.foundation', contracted: true, available: true },
];
const permissions = ['whatsapp.read', 'whatsapp.manage', 'whatsapp.credentials.rotate'];
const session = {
  sessionId: '25000000-0000-4000-8000-000000000001',
  userId: '25000000-0000-4000-8000-000000000002',
  accessToken: 'fixture-token',
};

function foundation(label: string) {
  return {
    operational: false,
    quota: { active: '1', limit: '5' },
    integrations: [
      {
        id: 'int-' + label,
        metaAppId: '101',
        name: label + ' Meta',
        enabled: true,
        credentialsConfigured: true,
        providerValidation: 'not_verified',
      },
    ],
    accounts: [{ id: 'waba-' + label, integrationId: 'int-' + label, wabaId: '102' }],
    lines: [
      {
        id: 'line-' + label,
        accountId: 'waba-' + label,
        phoneNumberId: '103',
        name: label + ' line',
        enabled: true,
        isDefault: true,
      },
    ],
  };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it('clears the pending previous tenant, shows administrative-only state and keeps credentials write-only', async () => {
  let completePrevious: (value: Response) => void = () => {};
  const previous = new Promise<Response>((resolve) => {
    completePrevious = resolve;
  });
  const writes: { tenant?: string; data: unknown }[] = [];
  const reads: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const tenant = new Headers(init?.headers).get('X-Tenant-Id') ?? undefined;
      if (url.endsWith('/auth/refresh')) return Response.json(session);
      if (url.endsWith('/tenants')) return Response.json(tenants);
      if (url.endsWith('/tenant'))
        return Response.json({
          ...tenants.find(({ id }) => id === tenant),
          permissions,
          modules,
        });
      if (url.endsWith('/whatsapp')) {
        reads.push(tenant ?? 'missing');
        return tenant === 'company-a' ? previous : Response.json(foundation('Current'));
      }
      if (
        url.endsWith('/whatsapp/integrations/int-Current/credentials') &&
        init?.method === 'PUT'
      ) {
        writes.push({ tenant, data: JSON.parse(String(init.body)) });
        return new Response(undefined, { status: 204 });
      }
      throw new Error('Unexpected local fixture request');
    }),
  );

  render(<SaasWorkbench />);
  fireEvent.change(await screen.findByLabelText('Empresa activa'), {
    target: { value: 'company-a' },
  });
  await waitFor(() => expect(reads).toContain('company-a'));
  fireEvent.change(screen.getByLabelText('Empresa activa'), { target: { value: 'company-b' } });
  await screen.findByText('Current line');
  await act(async () => {
    completePrevious(Response.json(foundation('Previous')));
  });
  expect(screen.queryByText('Previous line')).toBeNull();

  const panel = screen.getByRole('region', { name: 'WhatsApp empresarial' });
  expect(within(panel).getByText('Mensajería no disponible')).toBeDefined();
  expect(within(panel).getByText('Sin verificar por Meta')).toBeDefined();
  expect(within(panel).getByText('1 de 5 líneas activas')).toBeDefined();

  fireEvent.click(within(panel).getByText('Rotar credenciales'));
  const appSecret = within(panel).getByLabelText('Secreto de la aplicación');
  expect(appSecret).toHaveProperty('value', '');
  fireEvent.change(appSecret, { target: { value: 'fixture-rotation' } });
  fireEvent.click(within(panel).getByRole('button', { name: 'Guardar credenciales' }));
  expect(appSecret).toHaveProperty('value', '');
  await waitFor(() =>
    expect(writes).toEqual([{ tenant: 'company-b', data: { appSecret: 'fixture-rotation' } }]),
  );
  expect(panel.textContent).not.toContain('fixture-rotation');
});

it('does not request or render WhatsApp when the active membership lacks permission', async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith('/auth/refresh')) return Response.json(session);
      if (url.endsWith('/tenants')) return Response.json([tenants[0]]);
      if (url.endsWith('/tenant'))
        return Response.json({ ...tenants[0], permissions: [], modules });
      throw new Error('Unexpected local fixture request');
    }),
  );
  render(<SaasWorkbench />);
  await screen.findByRole('heading', { name: 'Company A' });
  await waitFor(() => expect(calls.some((url) => url.endsWith('/tenant'))).toBe(true));
  expect(screen.queryByRole('region', { name: 'WhatsApp empresarial' })).toBeNull();
  expect(calls.some((url) => url.endsWith('/whatsapp'))).toBe(false);
});
