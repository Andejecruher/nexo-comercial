import { usePermissions } from '@/hooks/shared/usePermissions';
import { TenantProvider, useTenant } from '@/hooks/shared/useTenant';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const user = vi.hoisted(() => ({
  id: 'operator',
  roles: ['COORDINADOR'],
  permissions: ['inventario.view'],
}));

vi.mock('@/hooks/shared/useAuth', () => ({
  useAuth: () => ({ user, status: 'authenticated' }),
}));

vi.mock('@/lib/shared/tenant-api', () => ({
  fetchMyTenants: async () => ({
    ok: true,
    data: [
      {
        tenant: { id: 'tenant-a', status: 'active' },
        isOwner: true,
        permissions: ['inventario.view'],
      },
      {
        tenant: { id: 'tenant-b', status: 'active' },
        isOwner: false,
        permissions: ['tableros.view'],
      },
    ],
  }),
}));

vi.mock('@/lib/shared/realtime/global-manager', () => ({
  globalRealtimeManager: { handleTenantChange: vi.fn() },
}));

it('aplica los permisos del tenant seleccionado al cambiar de empresa', async () => {
  localStorage.clear();
  const { result } = renderHook(() => ({ tenant: useTenant(), access: usePermissions() }), {
    wrapper: TenantProvider,
  });

  await waitFor(() => expect(result.current.tenant.activeTenant?.tenant.id).toBe('tenant-a'));
  expect(result.current.access.can('inventario.view')).toBe(true);

  act(() => result.current.tenant.setActiveTenant('tenant-b'));

  expect(result.current.access.can('inventario.view')).toBe(false);
  expect(result.current.access.can('tableros.view')).toBe(true);
  localStorage.clear();
});
