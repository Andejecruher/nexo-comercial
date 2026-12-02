import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { SaasWorkbench } from '@/features/saas/workbench';

const sessionId = '20000000-0000-4000-8000-000000000004';

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it('the pending panel remains actionable after reopening without restoring business access', async () => {
  let attempts = 0;
  let restoreRequests = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/auth/refresh')) {
        restoreRequests++;
        return Response.json({
          sessionId,
          userId: '10000000-0000-4000-8000-000000000004',
          accessToken: 'fixture-only',
        });
      }
      if (url.endsWith('/tenants')) return Response.json([]);
      if (url.endsWith('/auth/logout/' + sessionId)) {
        attempts++;
        return new Response(undefined, { status: attempts === 1 ? 500 : 204 });
      }
      throw new Error('Unexpected local fixture request');
    }),
  );

  const first = render(<SaasWorkbench />);
  fireEvent.click(await screen.findByRole('button', { name: 'Cerrar sesión' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('El acceso local está bloqueado.');
  expect(screen.queryByRole('button', { name: 'Iniciar sesión' })).toBeNull();
  first.unmount();

  render(<SaasWorkbench />);
  fireEvent.click(await screen.findByRole('button', { name: 'Reintentar cierre de sesión' }));
  await screen.findByRole('button', { name: 'Iniciar sesión' });
  expect(restoreRequests).toBe(1);
  expect(attempts).toBe(2);
});
